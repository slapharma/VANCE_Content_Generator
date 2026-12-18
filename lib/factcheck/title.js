// lib/factcheck/title.js
//
// Title check: does the title belong to the source paper (defect 1), and does it say more than
// the source supports (overstatement, reported as defect 2)? Answered by the same verifier
// request as the claims (see prompt.js). This module builds the title part of the prompt,
// validates the answer and maps it to check results.

import { clip } from './text.js';

export const TITLE_VERDICTS = ['ok', 'wrong_paper', 'overstated'];

const MAX_QUOTE = 800;
const MAX_DETAIL = 400;
const OUT_MAX = 220;

/** The part of the prompt that explains the title task and the answer format for `title`. */
export function titlePromptSection() {
  return `TASK 2: TITLE
Judge the ARTICLE TITLE (the line "ARTICLE TITLE:" in the article block). Give:
- "v": "ok", "wrong_paper" (the title is about a different paper or study than the source), or "overstated" (the title claims more than the source supports, for example a cure or a proven effect where the source reports a pilot or a non-significant result),
- "q": for "wrong_paper" or "overstated", an EXACT quote of at most 200 characters from the SOURCE that shows the problem, otherwise an empty string,
- "detail": one short sentence.`;
}

/**
 * Validate the `title` value of the verifier's answer: { v, q, detail }.
 * Returns { ok, title: { verdict, quote, detail } } or { ok: false, reason }.
 */
export function validateTitle(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'title is not an object' };
  if (typeof raw.v !== 'string' || !TITLE_VERDICTS.includes(raw.v)) return { ok: false, reason: 'title has an unknown verdict' };
  if (raw.q != null && typeof raw.q !== 'string') return { ok: false, reason: 'the title quote is not text' };
  if (raw.detail != null && typeof raw.detail !== 'string') return { ok: false, reason: 'the title detail is not text' };
  return {
    ok: true,
    title: {
      verdict: raw.v,
      quote: (raw.q || '').trim().slice(0, MAX_QUOTE),
      detail: (raw.detail || '').trim().slice(0, MAX_DETAIL),
    },
  };
}

/** Map a controlled title verdict to check results: wrong_paper -> fail 1, overstated -> fail 2. */
export function titleToChecks(title, articleTitle) {
  const mk = (result, defect, detail) => ({
    id: 'title.verifier', area: 'title', result, defect,
    detail: clip(detail, OUT_MAX), quote: title.quote ? clip(title.quote, OUT_MAX) : null,
    excerpt: articleTitle ? clip(articleTitle, OUT_MAX) : null,
  });
  if (title.verdict === 'wrong_paper') {
    return [mk('fail', 1, title.detail || 'The title is about a different paper than the source.')];
  }
  if (title.verdict === 'overstated') {
    return [mk('fail', 2, title.detail || 'The title says more than the source supports.')];
  }
  return [mk('pass', null, 'The title fits the source.')];
}
