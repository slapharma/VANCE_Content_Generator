// lib/factcheck/slim.js
//
// The small form of a fact-check report. The full report holds verbatim source quotes and the
// per-check list, so the content routes (which have no sign-in on a read) give only this form to
// a caller who is not signed in. A signed-in user gets the full report.

/** verdict, reason, mode, checkedAt and counts only: no `checks`, no hashes, no source detail. */
export function slimFactCheck(fc) {
  if (!fc || typeof fc !== 'object') return undefined;
  return {
    verdict: fc.verdict ?? null,
    reason: fc.reason ?? null,
    mode: fc.mode ?? null,
    checkedAt: fc.checkedAt ?? null,
    counts: fc.counts ?? null,
  };
}
