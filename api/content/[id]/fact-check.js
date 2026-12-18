// POST /api/content/:id/fact-check
//
// Runs the fact-check gate (the text checks and the hero image check) on one stored article, with
// its stored source packet, and saves the joined report as `item.factCheck`. It answers with the
// full report. For a signed-in admin or content user only.
//
// It NEVER changes status, title, body or hero, and it never calls the corrector. It writes
// `factCheck` and nothing else.
//
// Cost control: when the item already has a report that is for the item as it is now (same body,
// title and hero image address) and the report is not "not_checked", the stored report comes back
// with `cached: true` and no model is called. `{ "force": true }` in the JSON body runs it again.
//
// FAIL CLOSED. If a check fails to run, or the report cannot be confirmed in storage, a "blocked"
// report with reason "not_checked" is saved. A failed run never leaves a "pass".
// An error response holds a fixed code and never holds source text, model output or a stack trace.

import { kv } from '../../../lib/kv.js';
import { getCurrentUser, requireRole } from '../../../lib/auth.js';
import { withErrorBoundary } from '../../../lib/api.js';
import { readEnforceMode, reportMatchesItem } from '../../../lib/factcheck/enforce.js';
import { loadSourcePacket } from '../../../lib/factcheck/source.js';
import { runShadowFactCheck, runShadowHeroCheck } from '../../../lib/factcheck/shadow.js';
import { runFactCheck, sha256, categoryOf } from '../../../lib/factcheck/gate.js';
import { checkHero, applyHeroToReport, heroNotApplicable } from '../../../lib/factcheck/hero.js';
import { makeEntry, recordHistory } from '../../../lib/factcheck/history.js';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const WHY_UNCONFIRMED = 'the check did not finish or could not be saved';

/** Is this stored report from this run (not an older one that happens to match)? */
function reportIsFresh(item, startedAt) {
  const fc = item?.factCheck;
  const at = Date.parse(fc?.checkedAt);
  const heroAt = Date.parse(fc?.hero?.checkedAt);
  return Number.isFinite(at) && Number.isFinite(heroAt) && at >= startedAt && heroAt >= startedAt;
}

/**
 * A "blocked / not_checked" report for the item as it is now, saved on the item. No model call.
 * @returns {Promise<object|null>} the report, or null when it could not be saved
 */
async function saveBlockedReport({ store, id, packet, mode }) {
  try {
    const live = await store.get(`content:${id}`);
    if (!live) return null;
    const report = await runFactCheck({ item: live, packet, verify: null, skipVerifierReason: WHY_UNCONFIRMED, mode });
    const image = live.heroImageUrl || null;
    const hero = image
      ? await checkHero({ image, category: live.category, verifier: null, skipReason: WHY_UNCONFIRMED })
      : heroNotApplicable('no hero image');
    applyHeroToReport(report, hero, {
      model: null, source: live.heroImageType || null, srcHash: typeof image === 'string' ? sha256(image) : null,
      category: categoryOf(live.category),
    });
    await store.set(`content:${id}`, { ...live, factCheck: report });
    return report;
  } catch {
    return null;
  }
}

// The second argument is for tests only: Vercel calls handler(req, res).
export async function handler(req, res, { store = kv, currentUser = getCurrentUser, fetchFn = fetch, verify, visionVerify, resolveHost } = {}) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const me = await currentUser(req).catch(() => null);
  const guard = requireRole(me, 'admin', 'content');
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });

  const id = req.query?.id;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return res.status(400).json({ error: 'Invalid id' });

  const item = await store.get(`content:${id}`);
  if (!item) return res.status(404).json({ error: 'Not found' });

  const { mode } = await readEnforceMode(store);
  if (mode === 'off') return res.status(409).json({ error: 'fact_check_off' });

  const force = req.body?.force === true;
  const current = reportMatchesItem(item);
  if (!force && current.ok && item.factCheck.reason !== 'not_checked') {
    return res.status(200).json({ cached: true, report: item.factCheck });
  }

  const startedAt = Date.now();
  let packet = null;
  let packetReadFailed = false;
  try {
    packet = await loadSourcePacket(id, store);
  } catch {
    // The read failed, so the source may exist. A standard or light item must not pass as "no source":
    // skip the run and fall through to the blocked report below.
    packet = null;
    packetReadFailed = true;
  }

  let ran = false;
  if (!packetReadFailed) {
    try {
      await runShadowFactCheck({ content: item, packet, generatorModel: item.model, runStartedAt: startedAt, fetchFn, kvClient: store, verify });
      await runShadowHeroCheck({ content: item, runStartedAt: startedAt, fetchFn, kvClient: store, verify: visionVerify, resolveHost });
      ran = true;
    } catch {
      ran = false; // both functions catch their own errors, so this is a backstop
    }
  }

  // Confirm what is in storage. The report must be from this run and for the item as it is now.
  let live = null;
  try {
    live = await store.get(`content:${id}`);
  } catch {
    live = null;
  }
  if (!live) return res.status(404).json({ error: 'Not found' });
  const actor = me.name || me.email || me.id;
  if (ran && reportMatchesItem(live).ok && reportIsFresh(live, startedAt)) {
    await recordHistory(store, id, [makeEntry('check', { actor, report: live.factCheck })]);
    return res.status(200).json({ cached: false, report: live.factCheck });
  }

  // Not confirmed: replace whatever is stored with a blocked report. Never leave an older report.
  const blocked = await saveBlockedReport({ store, id, packet, mode });
  if (!blocked) return res.status(503).json({ error: 'fact_check_not_saved' });
  await recordHistory(store, id, [makeEntry('check', { actor, report: blocked })]);
  return res.status(200).json({ cached: false, report: blocked });
}

export default withErrorBoundary((req, res) => handler(req, res));
