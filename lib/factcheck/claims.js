// lib/factcheck/claims.js
//
// Claims check, defects 2 (finding contradicts the source), 3 (claim not in the source) and
// 5 (wrong study-design wording).
//
// The SERVER numbers the article's checkable sentences (sentences.js) and the verifier must give
// ONE verdict for EVERY number. The model never chooses what to read and never supplies article
// text: the excerpt in the report is the server's own sentence for that number. This module
// builds the claims part of the prompt, validates the answer strictly (fail closed), applies the
// quote controls (quotes.js) and maps the verdicts to check results. One request covers the
// claims and the title (see prompt.js); title.js has the title part.

import { clip } from './text.js';
import { makeContains, quoteRelatesTo, MIN_QUOTE_CHARS } from './quotes.js';
import { sentenceNumberKeys } from './numbers.js';

export const CLAIM_VERDICTS = ['supported', 'unsupported', 'contradicted', 'background', 'absent', 'none'];

const MAX_QUOTE = 800;
const MAX_DESIGN = 300;
const OUT_MAX = 220;
const MAX_LISTED = 5;

/** The part of the prompt that explains the sentence task and the answer format for `s`. */
export function claimsPromptSection(count) {
  return `TASK 1: SENTENCES
The ARTICLE block holds ${count} numbered sentences, [1] to [${count}]. Give ONE verdict for EVERY number: no number left out and no number twice. Do not copy the sentences. Use the number only.
Each verdict "v" is one of:
- "supported": the source says the same thing as the sentence.
- "contradicted": the source says something that conflicts with the sentence (for example the sentence says a result was significant and the source says it was not).
- "unsupported": the source does not say it, or the sentence goes further than the source. A statement about THIS study that you cannot find in the source is "unsupported".
- "background": a general fact about the condition or the mechanism that is NOT a statement about this study, its participants, its methods or its results.
- "absent": the sentence says that the SOURCE does NOT report, state or describe something (for example "the abstract does not report adverse events"), and that is true: you looked and the source does not have it. If the source DOES report it, the verdict is "contradicted", with the quote. A sentence that says something did not HAPPEN (for example "no adverse events occurred") is a factual claim: it is "supported", "contradicted" or "unsupported", never "absent".
- "none": the sentence makes no factual claim (a transition, a heading-like line, a question, a disclaimer).
"q": for "supported" and "contradicted", the SHORTEST exact phrase from the SOURCE that proves it. Give 4 to 25 words, copied character for character. When the sentence has a number, choose a phrase that has that number. A quote that is not in the SOURCE, or that is not about the sentence, is treated as an error. For the other verdicts use "".
"design": "" or a short note when the sentence uses a study-design word that the source does not support. Examples: "cohort" for a randomised trial; "standard care" for a control arm that got the same diet without the supplement; "multicentre" when the source names one centre; "double-blind" when the source does not say it. The title is judged in TASK 2.
When the abstract and the full text disagree, prefer the full text.`;
}

// ── Validation (strict, fail closed) ────────────────────────────────────────

/**
 * Validate the `s` value of the verifier's answer against the N numbered sentences.
 * The answer must hold exactly one entry for every index 1..N. A missing index, a duplicate, an
 * index outside 1..N, an unknown verdict or a q that is not text makes the whole claims area
 * not checked. Nothing is filled in.
 * @returns {{ ok: true, entries: Map<number, {v: string, q: string, design: string}> } | { ok: false, reason: string }}
 */
export function validateSentenceAnswer(raw, count) {
  if (!Array.isArray(raw)) return { ok: false, reason: 'the verifier answer has no list of verdicts' };
  const entries = new Map();
  for (const e of raw) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return { ok: false, reason: 'a verdict is not an object' };
    if (!Number.isInteger(e.i) || e.i < 1 || e.i > count) return { ok: false, reason: `a verdict has an index outside 1 to ${count}` };
    if (entries.has(e.i)) return { ok: false, reason: `the verifier gave sentence ${e.i} more than one verdict` };
    if (typeof e.v !== 'string' || !CLAIM_VERDICTS.includes(e.v)) return { ok: false, reason: `sentence ${e.i} has an unknown verdict` };
    if (e.q != null && typeof e.q !== 'string') return { ok: false, reason: `the quote for sentence ${e.i} is not text` };
    if (e.design != null && typeof e.design !== 'string') return { ok: false, reason: `the design note for sentence ${e.i} is not text` };
    entries.set(e.i, {
      v: e.v,
      q: (e.q || '').trim().slice(0, MAX_QUOTE),
      design: (e.design || '').trim().slice(0, MAX_DESIGN),
    });
  }
  const missing = [];
  for (let i = 1; i <= count; i++) if (!entries.has(i)) missing.push(i);
  if (missing.length) {
    const shown = missing.slice(0, MAX_LISTED).join(', ');
    const more = missing.length > MAX_LISTED ? ` and ${missing.length - MAX_LISTED} more` : '';
    return { ok: false, reason: `the verifier gave no verdict for sentence ${shown}${more}` };
  }
  return { ok: true, entries };
}

// ── Study cues ──────────────────────────────────────────────────────────────

// A sentence that carries one of these reads as a statement about a study. "background" cannot
// be used to hide such a sentence. Fixed list: it is turned into regexes once, here, and is
// never built from article or source text.
const STUDY_CUE_PHRASES = [
  'this study', 'the study', 'the trial', 'the authors', 'the investigators', 'the researchers',
  'participants', 'patients were', 'patients received', 'randomised', 'randomized', 'placebo',
  'control group', 'treatment group', 'active group', 'intervention group', 'enrolled', 'baseline',
  'endpoint', 'end point', 'follow-up', 'follow up', 'statistically', 'significan',
  'p-value', 'enrol', 'percent', 'per cent',
];
// Each phrase is matched from a word start, with any ending: "placebo" also reads "placebos",
// "enrol" reads "enrolled" and "enrolment", "significan" reads "significant" and "significance".
const STUDY_CUE_PATTERNS = [
  ...STUDY_CUE_PHRASES.map(p => new RegExp('\\b' + p.replace(/ /g, '\\s+'), 'i')),
  // p<0.05, p = 0.01, and the "at most" and "at least" signs (built from code points)
  new RegExp('\\bp\\s{0,2}[<>=' + String.fromCharCode(0x2264, 0x2265) + ']', 'i'),
  /\d\s{0,1}%|%\s{0,1}\d/,        // a percent sign next to a digit
];

/** True when the sentence reads as a claim about a study (see the list above). */
export function hasStudyCue(sentence) {
  const s = String(sentence ?? '');
  return STUDY_CUE_PATTERNS.some(re => re.test(s));
}

// A negative statement: "does not report", "no data", "not stated", "without", "neither".
const NEGATION = /\b(?:no|not|none|nothing|neither|nor|without|never|cannot|unreported|unstated|unspecified|unavailable|unknown|unclear|absent|missing|lacking|lacks?|omitted|omits?)\b|n't\b/i;

/** True when the sentence is a negative statement. */
export function hasNegation(sentence) {
  return NEGATION.test(String(sentence ?? ''));
}

// Words about REPORTING: "does not report", "no data are given", "not stated", "is unclear".
const REPORTING = /\b(?:report|state|describ|mention|provid|give|specif|distinguish|detail|document|defin|present|list|record|data|information|unreported|unstated|unspecified|unavailable|unknown|unclear|lacking|omitted|missing)/i;

/**
 * True when the sentence says that the source does not REPORT something: it is negative and it
 * talks about reporting. Only such a sentence can be "absent". "No adverse events occurred" and
 * "There was no difference between groups" are negative, but they say what happened: they are
 * claims, and "absent" cannot be used for them.
 */
export function isAbsenceStatement(sentence) {
  const s = String(sentence ?? '');
  return NEGATION.test(s) && REPORTING.test(s);
}

// ── Judging ─────────────────────────────────────────────────────────────────

/**
 * Apply the controls and map each sentence's verdict to check results.
 *   contradicted -> fail 2 (its quote must be in the source, else the detail says so)
 *   unsupported  -> fail 3
 *   supported    -> pass only when the quote is in the source AND is about the sentence, else fail 3
 *   absent       -> note when the sentence is a negative statement, else fail 3
 *   background   -> note, unless the sentence has a study cue: then fail 3
 *   none         -> no check, unless the sentence has a number or a study cue: then fail 3
 *   a design note -> fail 5 in addition to the sentence's own result
 * @param {object} args
 * @param {Array<{i: number, text: string}>} args.sentences
 * @param {Map<number, {v: string, q: string, design: string}>} args.entries  from validateSentenceAnswer
 * @param {string} args.sourceText  the text the quotes are searched in
 * @returns {{ checks: Array, backgroundNoCue: string[] }}
 *   backgroundNoCue: the sentences accepted as general background, for the gate's number downgrade
 */
export function judgeSentences({ sentences, entries, sourceText }) {
  const inSource = makeContains(sourceText);
  const checks = [];
  const backgroundNoCue = [];
  const mk = (s, id, result, defect, detail, quote) => ({
    id, area: 'claims', result, defect, detail: clip(detail, OUT_MAX),
    quote: quote ? clip(quote, OUT_MAX) : null, excerpt: clip(s.text, OUT_MAX), index: s.i,
  });
  for (const s of sentences) {
    const e = entries.get(s.i);
    let quoteForDesign = null;
    if (e.v === 'contradicted') {
      const real = !!e.q && inSource(e.q, MIN_QUOTE_CHARS);
      checks.push(mk(s, 'claims.contradicted', 'fail', 2,
        real ? 'The source says something that conflicts with this sentence.'
          : 'The verifier says the source conflicts with this sentence, but its quote is not in the source.', real ? e.q : null));
      if (real) quoteForDesign = e.q;
    } else if (e.v === 'unsupported') {
      checks.push(mk(s, 'claims.unsupported', 'fail', 3, 'The source does not say this.', null));
    } else if (e.v === 'supported') {
      if (!e.q || !inSource(e.q, MIN_QUOTE_CHARS)) {
        checks.push(mk(s, 'claims.unsupported', 'fail', 3, 'Not supported: the verifier gave a quote that is not in the source (or is too short to count).', null));
      } else {
        const rel = quoteRelatesTo(s.text, e.q);
        if (!rel.ok) {
          checks.push(mk(s, 'claims.unsupported', 'fail', 3, `Not supported: the quote is in the source but is not about this sentence (${rel.why}).`, null));
        } else {
          checks.push(mk(s, 'claims.supported', 'pass', null,
            rel.weak ? 'Supported by the source. The quote shares few words with the sentence: read both.' : 'Supported by the source.', e.q));
          quoteForDesign = e.q;
        }
      }
    } else if (e.v === 'absent') {
      // "The abstract does not report X." There is no quote for an absence, so the only control
      // is that the sentence really is a negative statement. A reviewer sees it as a note.
      if (isAbsenceStatement(s.text)) {
        checks.push(mk(s, 'claims.absent', 'note', null, 'Says the source does not report something. The verifier found nothing that conflicts.', null));
      } else {
        checks.push(mk(s, 'claims.unsupported', 'fail', 3, 'Labelled as a statement that the source does not report something, but the sentence does not say that: it is a claim.', null));
      }
    } else if (e.v === 'background') {
      if (hasStudyCue(s.text)) {
        checks.push(mk(s, 'claims.unsupported', 'fail', 3, 'Labelled background, but it reads as a claim about the study.', null));
      } else {
        checks.push(mk(s, 'claims.background', 'note', null, 'General background, not from the source.', null));
        backgroundNoCue.push(s.text);
      }
    } else if (e.v === 'none') {
      if (sentenceNumberKeys(s.text, { includeSmall: true }).size > 0 || hasStudyCue(s.text)) {
        checks.push(mk(s, 'claims.unsupported', 'fail', 3, 'Labelled as making no claim, but it holds a number or reads as a claim about the study.', null));
      }
    }
    if (e.design) {
      checks.push(mk(s, 'claims.design', 'fail', 5, `Study-design wording: ${e.design}`, quoteForDesign));
    }
  }
  return { checks, backgroundNoCue };
}
