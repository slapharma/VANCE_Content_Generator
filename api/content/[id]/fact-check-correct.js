// POST /api/content/:id/fact-check-correct
//
// The fix step of the fact-check loop: the model PROPOSES, a person APPROVES, the code APPLIES.
// Body { "action": "propose" | "apply" | "reject" }. For a signed-in admin or content user only.
//
//   propose  Runs the corrector (lib/factcheck/correct.js) on the stored failed report. It saves a
//            proposal under its own KV key for 24 hours and answers with the edits. It does NOT
//            change the article. When the corrector cannot propose, nothing is saved and the
//            answer says why: a person must edit the article.
//   apply    { "action": "apply", "confirm": true, "confirmRemovals": true|absent }. Writes the
//            proposal with applyCorrection. A proposal is used once. It is refused when the text
//            changed after the check (`text_changed`), when it has expired, and, when the proposal
//            removes a sentence, unless `confirmRemovals` is true (the second click).
//   reject   Drops the proposal.
//   view     Reads a waiting proposal again, so the page can show it after a reload. Changes nothing.
//
// It NEVER changes the status. Moving an article forward still goes through assertFactChecked.
// There is no auto-apply, at any check level.
//
// Every step adds an entry to `item.factCheckHistory` (lib/factcheck/history.js): found, fixed, rechecked.
// An error response holds a fixed code and never holds source text, model output or a stack trace.

import { kv } from '../../../lib/kv.js';
import { getCurrentUser, requireRole } from '../../../lib/auth.js';
import { withErrorBoundary } from '../../../lib/api.js';
import { logEvent, snapshotBody } from '../../../lib/article-history.js';
import { readEnforceMode, reportMatchesItem } from '../../../lib/factcheck/enforce.js';
import { loadSourcePacket } from '../../../lib/factcheck/source.js';
import { runFactCheck, sha256 } from '../../../lib/factcheck/gate.js';
import { correctArticle, applyCorrection } from '../../../lib/factcheck/correct.js';
import { makeCorrector, pickCorrectorModel } from '../../../lib/factcheck/corrector.js';
import { makeVerifier, pickVerifierModel, timeoutForSentences } from '../../../lib/factcheck/verifier.js';
import { checkableSentences } from '../../../lib/factcheck/sentences.js';
import { makeEntry, appendHistory, recordHistory, loopStatus, PROPOSAL_TTL_MS } from '../../../lib/factcheck/history.js';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
// Longer than maxDuration (300 s, vercel.json), so a lock never ends while its run is still going.
const LOCK_SECONDS = 330;

export const PROPOSAL_KEY = id => `factcheck-proposal:${id}`;
export const LOCK_KEY = id => `factcheck-proposal-lock:${id}`;

/** An edit that removes a sentence (a citation edit replaces a line and is not a removal). */
const isRemoval = e => e && e.area !== 'citation' && e.after === '';

/**
 * Would the item, with the proposed title, body and report, pass reportMatchesItem? That covers the
 * text hashes (the text must not have changed since the check) AND the check level, excerpt and hero
 * (a PUT between propose and apply can change those, and the report was made for the old values).
 */
function proposalProblem(item, result) {
  if (!item || !result?.report) return 'proposal_stale';
  if (sha256(item.body) !== result.checkedBodyHash || sha256(item.title) !== result.checkedTitleHash) return 'text_changed';
  const candidate = { ...item, title: result.title, body: result.body, factCheck: result.report };
  return reportMatchesItem(candidate).ok ? null : 'proposal_stale';
}

const countRemovals = edits => (Array.isArray(edits) ? edits.filter(isRemoval).length : 0);

// The second argument is for tests only: Vercel calls handler(req, res).
export async function handler(req, res, { store = kv, currentUser = getCurrentUser, fetchFn = fetch, verify, corrector, now = () => Date.now(), env = process.env } = {}) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const me = await currentUser(req).catch(() => null);
  const guard = requireRole(me, 'admin', 'content');
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });
  const actor = me.name || me.email || me.id;

  const id = req.query?.id;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return res.status(400).json({ error: 'Invalid id' });

  const action = req.body?.action;
  if (!['propose', 'apply', 'reject', 'view'].includes(action)) return res.status(400).json({ error: 'Invalid action' });

  const item = await store.get(`content:${id}`);
  if (!item) return res.status(404).json({ error: 'Not found' });

  const { mode } = await readEnforceMode(store);
  if (mode === 'off') return res.status(409).json({ error: 'fact_check_off' });

  if (action === 'view') return view({ res, store, id, now });
  if (action === 'reject') return reject({ res, store, id, actor, now });
  if (action === 'apply') return apply({ req, res, store, id, item, actor, now });
  return propose({ res, store, id, item, actor, fetchFn, verify, corrector, now, env, mode });
}

async function propose({ res, store, id, item, actor, fetchFn, verify, corrector, now, env, mode }) {
  // The proposal is for the failed report that is stored NOW, on the text as it is now.
  const fc = item.factCheck;
  const current = reportMatchesItem(item);
  if (!current.ok) return res.status(409).json({ error: 'no_current_report', reason: current.reason });
  if (fc.verdict !== 'blocked') return res.status(409).json({ error: 'nothing_to_fix' });

  // One proposal at a time per item: it costs up to two full checks.
  const locked = await store.set(LOCK_KEY(id), String(now()), { nx: true, ex: LOCK_SECONDS }).catch(() => null);
  if (!locked) return res.status(409).json({ error: 'proposal_in_progress' });

  try {
    let packet = null;
    try {
      packet = await loadSourcePacket(id, store);
    } catch {
      return res.status(503).json({ error: 'source_unreadable' });
    }

    let sentenceCount = 0;
    try { sentenceCount = checkableSentences(item.body || '').sentences.length; } catch { /* keep the default wait */ }
    const timeoutMs = timeoutForSentences(sentenceCount, env);
    const picked = pickVerifierModel({ generatorModel: String(item.model || '').split(' (')[0] });
    const verifier = verify || makeVerifier({ model: picked.model, fetchFn, timeoutMs });
    const fixer = corrector || makeCorrector({ model: pickCorrectorModel(env), fetchFn, timeoutMs });

    // The re-check reads the WHOLE item with the edited title and body, so the check level
    // (category, wpCategorySlug, subCategory) and the excerpt are the ones the gate will compare later.
    const result = await correctArticle({
      item, source: packet, report: fc, corrector: fixer,
      runCheck: ({ item: edited, packet: p }) => runFactCheck({ item: { ...item, title: edited.title, body: edited.body }, packet: p, verify: verifier, model: picked.model, mode }),
    });

    if (result.verdict !== 'corrected') {
      const reason = result.verdict === 'pass' ? 'nothing_to_fix' : result.reason || 'the correction did not finish';
      const open = Array.isArray(result.open) ? result.open : [];
      await recordHistory(store, id, [makeEntry('fix_blocked', { actor: 'Fact check', reason, open })]);
      return res.status(200).json({ proposal: null, blocked: true, reason, edits: result.edits || [], open });
    }

    const createdAt = new Date(now()).toISOString();
    const expiresAt = new Date(now() + PROPOSAL_TTL_MS).toISOString();
    const proposal = { id, by: actor, createdAt, expiresAt, result };
    await store.set(PROPOSAL_KEY(id), proposal, { ex: Math.floor(PROPOSAL_TTL_MS / 1000) });
    const removals = countRemovals(result.edits);
    await recordHistory(store, id, [makeEntry('fix_proposed', { actor, edits: result.edits.length, removals, proposalExpiresAt: expiresAt })]);
    return res.status(200).json({ proposal: { createdAt, expiresAt, edits: result.edits, removals, rounds: result.rounds } });
  } catch {
    return res.status(500).json({ error: 'proposal_failed' });
  } finally {
    await store.del(LOCK_KEY(id)).catch(() => {});
  }
}

async function apply({ req, res, store, id, item, actor, now }) {
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'confirmation_required' });

  const proposal = await store.get(PROPOSAL_KEY(id));
  if (!proposal || proposal.id !== id || !proposal.result) return res.status(404).json({ error: 'no_proposal' });
  const expires = Date.parse(proposal.expiresAt);
  if (!Number.isFinite(expires) || expires <= now()) {
    await store.del(PROPOSAL_KEY(id)).catch(() => {});
    return res.status(410).json({ error: 'proposal_expired' });
  }
  const removals = countRemovals(proposal.result.edits);
  if (removals > 0 && req.body?.confirmRemovals !== true) return res.status(400).json({ error: 'removals_need_confirmation', removals });

  // A proposal is used once. Deleting it is the claim: when nothing was deleted, another request
  // took it first. If the write fails after this, the person proposes again.
  const claimed = await store.del(PROPOSAL_KEY(id)).catch(() => 0);
  if (claimed === 0) return res.status(404).json({ error: 'no_proposal' });
  // The report was made at propose time. It must still be a report for the item as it is now
  // (check level, excerpt, hero), or the text would be written with a report the gate refuses.
  const current = await store.get(`content:${id}`);
  if (!current) return res.status(404).json({ error: 'Not found' });
  const problem = proposalProblem(current, proposal.result);
  if (problem) return res.status(409).json({ error: problem });
  const out = await applyCorrection({ id, result: proposal.result, kv: store, snapshotBody, logEvent, now: new Date(now()) });
  // applyCorrection gives a fixed word, or "error: <message>" for a storage failure. Send only the word.
  if (!out.applied) return res.status(409).json({ error: /^[a-z_]+$/.test(out.reason || '') ? out.reason : 'not_applied' });

  const live = await store.get(`content:${id}`);
  if (!live) return res.status(404).json({ error: 'Not found' });
  // The saved report must be a report for the text that was just written, or the gate would refuse it.
  if (!reportMatchesItem(live).ok) return res.status(500).json({ error: 'applied_report_stale' });

  const at = new Date(now()).toISOString();
  const next = { ...live };
  logEvent(next, { type: 'fact-check-fix-approved', actor, at, detail: { edits: proposal.result.edits.length, removals } });
  appendHistory(next, makeEntry('fix_applied', { at, actor, edits: proposal.result.edits.length, removals, bodyHashBefore: proposal.result.checkedBodyHash, bodyHashAfter: sha256(live.body) }));
  appendHistory(next, makeEntry('check', { at, actor: 'Fact check', report: live.factCheck }));
  // The text is already saved. A failure here loses only the record, so the answer says so.
  let recorded = true;
  try { await store.set(`content:${id}`, next); } catch { recorded = false; }
  return res.status(200).json({ applied: true, recorded, report: live.factCheck, history: recorded ? next.factCheckHistory : live.factCheckHistory ?? [], loop: loopStatus(recorded ? next.factCheckHistory : live.factCheckHistory, now()) });
}

// Read a waiting proposal again (the page was closed after "propose"). It changes nothing.
async function view({ res, store, id, now }) {
  const proposal = await store.get(PROPOSAL_KEY(id));
  if (!proposal || proposal.id !== id || !proposal.result) return res.status(404).json({ error: 'no_proposal' });
  const expires = Date.parse(proposal.expiresAt);
  if (!Number.isFinite(expires) || expires <= now()) return res.status(410).json({ error: 'proposal_expired' });
  // A proposal that can no longer be applied is not offered.
  const item = await store.get(`content:${id}`);
  if (!item || proposalProblem(item, proposal.result)) return res.status(410).json({ error: 'proposal_stale' });
  const edits = Array.isArray(proposal.result.edits) ? proposal.result.edits : [];
  return res.status(200).json({ proposal: { createdAt: proposal.createdAt, expiresAt: proposal.expiresAt, edits, removals: countRemovals(edits), rounds: proposal.result.rounds } });
}

async function reject({ res, store, id, actor, now }) {
  const proposal = await store.get(PROPOSAL_KEY(id));
  if (!proposal || proposal.id !== id) return res.status(404).json({ error: 'no_proposal' });
  await store.del(PROPOSAL_KEY(id)).catch(() => {});
  await recordHistory(store, id, [makeEntry('fix_rejected', { at: new Date(now()).toISOString(), actor })]);
  return res.status(200).json({ rejected: true });
}

export default withErrorBoundary((req, res) => handler(req, res));
