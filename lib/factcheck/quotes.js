// lib/factcheck/quotes.js
//
// The control on the verifier model. A model can invent a quote as easily as a claim, so every
// quote it returns must be a real piece of the source (a plain substring search after one
// minimal normalisation applied to both sides, see normaliseQuoteText in text.js, with a
// word-boundary rule), and a quote that supports a sentence must also be ABOUT that sentence.
// Deterministic. No fuzzy matching.

import { normaliseQuoteText, fold } from './text.js';
import { sentenceNumberKeys } from './numbers.js';

export { normaliseQuoteText };

// A quote shorter than this is not evidence ("the", "patients"): it would be in any source.
export const MIN_QUOTE_CHARS = 12;

const MAX_HAYSTACK = 700000;

const isAlnum = ch => !!ch && /[\p{L}\p{N}]/u.test(ch);

/**
 * Make a function that tests whether a string is a piece of `text`. The text is normalised once.
 * Word-boundary rule: when the quote starts with a letter or a digit, the character before the
 * match in the source must not be a letter or a digit; the same at the end. So "5.2% in the
 * group" does not match inside "15.2% in the group".
 */
export function makeContains(text) {
  const hay = normaliseQuoteText(String(text ?? '').slice(0, MAX_HAYSTACK));
  return (needle, min = 1) => {
    const n = normaliseQuoteText(needle);
    if (n.length < min || n.length === 0) return false;
    const startsAlnum = isAlnum(n[0]);
    const endsAlnum = isAlnum(n[n.length - 1]);
    let from = 0;
    for (;;) {
      const at = hay.indexOf(n, from);
      if (at < 0) return false;
      const afterAt = at + n.length;
      const beforeOk = !startsAlnum || at === 0 || !isAlnum(hay[at - 1]);
      const afterOk = !endsAlnum || afterAt >= hay.length || !isAlnum(hay[afterAt]);
      if (beforeOk && afterOk) return true;
      from = at + 1;
    }
  };
}

// Words that carry no meaning of their own. Only words of 4 letters or more matter here:
// shorter words are dropped before this list is used.
const STOP_WORDS = new Set([
  'that', 'this', 'these', 'those', 'with', 'from', 'were', 'been', 'have', 'which', 'their', 'there',
  'than', 'then', 'also', 'into', 'over', 'such', 'when', 'while', 'where', 'both', 'each', 'other',
  'more', 'most', 'some', 'only', 'about', 'after', 'before', 'between', 'during', 'among', 'above',
  'below', 'under', 'would', 'could', 'should', 'will', 'does', 'what', 'whom', 'whose', 'they', 'them',
  'being', 'having', 'very', 'much', 'many', 'however', 'although', 'because', 'since', 'through',
  'within', 'without', 'across', 'around', 'against', 'whether', 'either', 'neither', 'once', 'just',
  'like', 'same', 'less', 'least', 'often', 'still', 'even', 'well', 'made', 'make', 'used', 'using',
]);

// The first 5 letters are a crude stem: "reduced", "reduction" and "reduce" all give "reduc".
function contentStems(text) {
  const stems = new Set();
  for (const w of fold(text).split(/[^a-z0-9]+/)) {
    if (w.length < 4 || STOP_WORDS.has(w) || /^\d+$/.test(w)) continue;
    stems.add(w.slice(0, 5));
  }
  return stems;
}

/**
 * Is a real quote ABOUT the sentence it is meant to support?
 *  - the sentence has a numeric token (numbers.js tokeniser; a year, an identifier or a bare
 *    integer below 10 is not one): at least one of its numbers must occur in the quote;
 *    (this is the only hard rule: a failure makes the verdict "unsupported");
 *  - otherwise the result is ok, with `weak: true` when the quote shares fewer than 40% of the
 *    sentence's content words. Weak is a hint for the reviewer, not a failure. The word rule:
 *    content words are compared as follows (accent-folded, lower case, stop
 *    words and words under 4 letters removed, compared on their first 5 letters) must occur in
 *    the quote, with a minimum of 2 shared words (1 when the sentence has only 1 or 2 content
 *    words). A sentence with no content word and no number cannot be related to anything.
 * @returns {{ ok: boolean, why: string }}
 */
export function quoteRelatesTo(sentence, quote) {
  const sentenceNums = sentenceNumberKeys(sentence);
  if (sentenceNums.size > 0) {
    const quoteNums = sentenceNumberKeys(quote, { includeSmall: true });
    const ok = [...sentenceNums].some(k => quoteNums.has(k));
    return { ok, why: ok ? '' : 'none of the numbers in the sentence is in the quote' };
  }
  const sentenceStems = contentStems(sentence);
  const n = sentenceStems.size;
  // Word overlap is a hint, never a failure. A blind run on the golden set showed why: a correct
  // summary uses other words than its source ("No other parameters differed between groups" is
  // proved by "was observed only for intestinal bleeding, urgency and ..."), and a 40% rule
  // failed 10 correct sentences in each good article. So a low overlap sets `weak`, which the
  // report shows to the reviewer, and the verdict stays with the verifier.
  if (n === 0) return { ok: true, weak: true, why: 'the sentence has no content word to compare with the quote' };
  const quoteStems = contentStems(quote);
  let shared = 0;
  for (const s of sentenceStems) if (quoteStems.has(s)) shared++;
  const need = n <= 2 ? 1 : Math.max(2, Math.ceil(0.4 * n));
  const weak = shared < need;
  return { ok: true, weak, why: weak ? `the quote shares ${shared} of ${n} content words with the sentence` : '' };
}

/** A title verdict other than "ok" keeps its quote only when the quote is in the source. */
export function controlTitle(title, { sourceText }) {
  if (!title) return title;
  const inSource = makeContains(sourceText);
  const quoteOk = !!title.quote && inSource(title.quote, MIN_QUOTE_CHARS);
  return { ...title, quote: quoteOk ? title.quote : '', quoteVerified: quoteOk };
}
