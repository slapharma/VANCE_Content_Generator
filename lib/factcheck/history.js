// lib/factcheck/history.js
//
// The fact-check history of one article: what was FOUND, what was FIXED, and what the re-check SAID.
// It is kept on the item as `item.factCheckHistory`, newest last, capped at HISTORY_MAX entries.
//
// Only the server writes it. `PUT /api/content/:id` deletes a client copy (as it does for
// `factCheck`), because a history that a client can forge cannot prove "found, fixed, rechecked".
// (`auditLog` cannot hold it: the PUT route lets a client overwrite that.)
//
// An entry never holds article text, a source quote or a model answer. It holds ids, counts,
// hashes, names and times only. The text of an edit stays in `factCheck.edits`.
//
// Entry types:
//   check          a full check ran. verdict, profile, bodyHash, the failed checks as { id, area, defect }.
//   fix_proposed   the corrector made a proposal that a person can review.
//   fix_blocked    the corrector could not make a proposal. `reason` says why. A person must act.
//   fix_applied    a person approved a proposal and it was written. Holds the hashes before and after.
//   fix_rejected   a person rejected a proposal, or the proposal expired and was dropped.

export const HISTORY_MAX = 20;
export const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;

const MAX_FAILED = 30;
const MAX_REASON = 200;
const MAX_ACTOR = 120;
const TYPES = new Set(['check', 'fix_proposed', 'fix_blocked', 'fix_applied', 'fix_rejected']);

const clip = (v, n) => String(v ?? '').slice(0, n);

/** The failed checks of a report as { id, area, defect }. No excerpt, quote or message text. */
export function failedChecks(report) {
  const checks = Array.isArray(report?.checks) ? report.checks : [];
  return checks
    .filter(c => c && c.result === 'fail')
    .slice(0, MAX_FAILED)
    .map(c => ({ id: clip(c.id, 80), area: clip(c.area, 40), defect: Number.isInteger(c.defect) ? c.defect : null }));
}

/**
 * Build one entry. Returns null for an unknown type.
 * @param {string} type
 * @param {object} fields  type-specific fields (see below); anything not listed is dropped
 */
export function makeEntry(type, { at, actor, report, reason, open, edits, removals, bodyHashBefore, bodyHashAfter, proposalExpiresAt } = {}) {
  if (!TYPES.has(type)) return null;
  const e = { type, at: at || new Date().toISOString(), actor: actor == null ? null : clip(actor, MAX_ACTOR) };
  if (type === 'check') {
    e.verdict = report?.verdict === 'pass' ? 'pass' : 'blocked';
    e.profile = typeof report?.profile === 'string' ? clip(report.profile, 20) : null;
    e.bodyHash = typeof report?.bodyHash === 'string' ? clip(report.bodyHash, 80) : null;
    e.reason = report?.reason ? clip(report.reason, 60) : null;
    e.failed = failedChecks(report);
  } else if (type === 'fix_proposed') {
    e.edits = Number.isInteger(edits) ? edits : 0;
    e.removals = Number.isInteger(removals) ? removals : 0;
    e.expiresAt = proposalExpiresAt || null;
  } else if (type === 'fix_blocked') {
    e.reason = clip(reason, MAX_REASON);
    // The checks that were still open at the stop: labels only, the same shape as a check entry's `failed`.
    e.open = Array.isArray(open)
      ? open.filter(c => c && typeof c === 'object').slice(0, MAX_FAILED)
          .map(c => ({ id: clip(c.id, 80), area: clip(c.area, 40), defect: Number.isInteger(c.defect) ? c.defect : null }))
      : [];
  } else if (type === 'fix_applied') {
    e.edits = Number.isInteger(edits) ? edits : 0;
    e.removals = Number.isInteger(removals) ? removals : 0;
    e.bodyHashBefore = bodyHashBefore || null;
    e.bodyHashAfter = bodyHashAfter || null;
  } else if (type === 'fix_rejected') {
    e.reason = reason ? clip(reason, MAX_REASON) : null;
  }
  return e;
}

/** Add an entry to `item.factCheckHistory`. Mutates and returns `item`. Keeps the newest HISTORY_MAX. */
export function appendHistory(item, entry) {
  if (!item || !entry) return item;
  const list = Array.isArray(item.factCheckHistory) ? item.factCheckHistory : [];
  item.factCheckHistory = [...list, entry].slice(-HISTORY_MAX);
  return item;
}

/**
 * Read the item again, add the entries, write it back. Best effort: the history is a record, so a
 * failure here must never undo the check or the fix it describes. It never throws.
 * The read and the write are two calls: a save that lands between them can be overwritten, as in shadow.js.
 * @returns {Promise<boolean>} true when the entries were saved
 */
export async function recordHistory(store, id, entries) {
  try {
    const live = await store.get(`content:${id}`);
    if (!live) return false;
    const next = { ...live };
    for (const e of entries) if (e) appendHistory(next, e);
    await store.set(`content:${id}`, next);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the last check failed ONLY on the hero image, and an earlier check on a DIFFERENT text
 * had a failed check outside the hero: the text was fixed and the image is what is left.
 */
function imageOnlyAfterTextFix(checks, lastCheck) {
  const failed = Array.isArray(lastCheck.failed) ? lastCheck.failed : [];
  if (failed.length === 0 || !failed.every(f => f && f.area === 'hero')) return false;
  return checks.slice(0, -1).some(c => c.verdict === 'blocked' && c.bodyHash && c.bodyHash !== lastCheck.bodyHash
    && Array.isArray(c.failed) && c.failed.some(f => f && f.area !== 'hero'));
}

/**
 * Where the article stands in the found, fixed, rechecked loop. Worked out from the history only.
 *   text_fixed_image_open  the last check failed only on the hero image, after a text fix
 *   not_checked      no check in the history
 *   passed_first     the first check passed and nothing failed since
 *   problems_found   the last check failed (and no live proposal)
 *   fix_proposed     the last event is a proposal that has not expired
 *   fixed_and_passed an earlier check failed, then a fix was applied, then the last check passed
 *                    on a different body hash than the failed one
 * `now` is a Date or ms. Pure: no store, no clock unless `now` is missing.
 */
export function loopStatus(history, now = Date.now()) {
  const list = Array.isArray(history) ? history.filter(e => e && TYPES.has(e.type)) : [];
  const checks = list.filter(e => e.type === 'check');
  if (checks.length === 0) return 'not_checked';
  const last = list[list.length - 1];
  const lastCheck = checks[checks.length - 1];
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (last.type === 'fix_proposed') {
    const exp = Date.parse(last.expiresAt);
    if (Number.isFinite(exp) && exp > nowMs && lastCheck.verdict === 'blocked') return 'fix_proposed';
  }
  if (lastCheck.verdict === 'blocked') return imageOnlyAfterTextFix(checks, lastCheck) ? 'text_fixed_image_open' : 'problems_found';
  // The last check passed. An earlier check failed on a DIFFERENT text: the text was changed (by an
  // applied fix or by a person's own edit) and the new text passed. A pass on the same text that
  // failed cannot happen, so it is never counted as a fix.
  const failedBefore = checks.slice(0, -1).some(c => c.verdict === 'blocked' && c.bodyHash && c.bodyHash !== lastCheck.bodyHash);
  return failedBefore ? 'fixed_and_passed' : 'passed_first';
}
