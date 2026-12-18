// lib/factcheck/slim.js
//
// The small form of a fact-check report. The full report holds verbatim source quotes and the
// per-check list, so the content routes (which have no sign-in on a read) give only this form to
// a caller who is not signed in. A signed-in user gets the full report.

import { evaluateFactCheck } from './enforce.js';

/**
 * verdict, reason, mode, checkedAt, counts and profile only: no `checks`, no hashes, no source detail.
 * When the item is given, `stale` tells the page that a passing report no longer fits the item
 * (the gate would refuse it). The page cannot know this itself, because the hashes are not sent.
 * `stale` is true only for a pass or corrected verdict; a blocked report is shown as blocked.
 */
export function slimFactCheck(fc, item) {
  if (!fc || typeof fc !== 'object') return undefined;
  const slim = {
    verdict: fc.verdict ?? null,
    reason: fc.reason ?? null,
    mode: fc.mode ?? null,
    checkedAt: fc.checkedAt ?? null,
    counts: fc.counts ?? null,
    ...(typeof fc.profile === 'string' ? { profile: fc.profile } : {}),
  };
  if (item && (fc.verdict === 'pass' || fc.verdict === 'corrected')) {
    slim.stale = !evaluateFactCheck({ ...item, factCheck: fc }, { target: 'in_review' }).ok;
  }
  return slim;
}
