// lib/factcheck/numbers.js
//
// Deterministic number checks. Defects:
//   4  a Clinical Review with no number at all while the source has numbers
//   6  a number in the article that is in no part of the source (or a derived figure
//      whose denominator the source does not state)
//   7  a number that is in the abstract but not in the full text (a typo copied from the abstract)
//
// The text is untrusted and can be long (300000 characters). The scanner reads each number run
// once and looks at the characters around it. No regex is run over the whole text with nested
// or overlapping quantifiers.

import { clip, splitSentences } from './text.js';
import { classifyLines } from './lines.js';

const EXCERPT = 300;
const MAX_TEXT = 600000;

// number words up to twenty, equal to their digits in the source
const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20,
};

// A bare integer below 10 is plain language ("two groups") unless a unit or a count noun follows.
const UNIT_AFTER = new Set([
  'mg', 'g', 'kg', 'mcg', 'ug', 'ml', 'l', 'mmol', 'mol', 'iu', 'cm', 'mm', 'h', 'hr', 'hrs', 'min', 'mins',
  'week', 'weeks', 'day', 'days', 'month', 'months', 'year', 'years', 'hour', 'hours', 'minute', 'minutes',
  'patient', 'patients', 'participant', 'participants', 'subject', 'subjects', 'child', 'children',
  'adult', 'adults', 'case', 'cases', 'individual', 'individuals', 'volunteer', 'volunteers', 'people',
  'men', 'women', 'infants', 'sessions', 'doses', 'dose', 'capsules', 'tablets',
]);

const MONTHS = new Set(['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']);

const isDigit = c => c >= '0' && c <= '9';
const isLetter = c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

// ── Number parsing ──────────────────────────────────────────────────────────

/** "61,49" -> 61.49, "1,234" -> 1234, "1,234.5" -> 1234.5, ".05" -> 0.05. NaN when unreadable. */
export function parseNumber(run) {
  let s = String(run);
  if (s.startsWith('.')) s = '0' + s;
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  if (hasDot && hasComma) {
    // the last separator is the decimal mark
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    s = lastDot > lastComma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
  } else if (hasComma) {
    s = /^\d{1,3}(?:,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (hasDot && s.split('.').length > 2) {
    s = s.replace(/\./g, '');
  }
  const v = Number(s);
  return Number.isFinite(v) ? v : NaN;
}

/** Decimal places written in a run ("86.00" -> 2). */
function decimals(run) {
  const m = String(run).match(/[.,](\d+)$/);
  return m && !/^\d{1,3}(?:,\d{3})+$/.test(run) ? m[1].length : 0;
}

const canon = v => String(Number(v.toFixed(6)));

// ── Cleaning ────────────────────────────────────────────────────────────────

const HTML_TAGS = new Set(['a', 'b', 'i', 'u', 'p', 'br', 'hr', 'em', 'strong', 'small', 'span', 'div', 'sup', 'sub',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote',
  'code', 'pre', 'img', 'figure', 'figcaption', 'cite', 'mark']);

/** Text with the syntax that is not content removed, one line at a time. */
export function cleanLine(line) {
  return line
    // An html tag: "<", an optional "/", then a LETTER. A "<" followed by a digit, a space,
    // "=" or "." is a comparison ("HbA1c <7% ... aged >65") and stays, with the text after it.
    // Only a KNOWN tag with no digit inside it is removed. "<b 12 patients died and 97% recovered>"
    // is not a tag a browser shows as bold: it is text with numbers, and it stays.
    .replace(/<\/?([A-Za-z][A-Za-z0-9]{0,10})\b[^<>]{0,300}>/g, (span, name) => (HTML_TAGS.has(name.toLowerCase()) && !/\d/.test(span.slice(name.length + 1)) ? ' ' : span))
    .replace(/\]\([^)\s]{0,500}\)/g, ']')            // markdown link targets
    .replace(/https?:\/\/[^\s)]{1,500}/gi, ' ')     // bare urls
    .replace(/\bdoi\s?:?\s?10\.\d{4,9}\/[^\s]{1,200}/gi, ' ')
    .replace(/10\.\d{4,9}\/[^\s]{1,200}/g, ' ')     // doi
    .replace(/\bPMID\s?:?\s?\d{4,9}\b/gi, ' ')
    .replace(/^\s{0,3}#{1,6}\s/, '')                // heading marks
    .replace(/^\s{0,6}(?:[-*+]\s+)?\d{1,3}[.)]\s+/, '') // list numbering
    .replace(/\[\d{1,3}\]/g, ' ')                   // [12] footnote markers
    .replace(/[*_`~|]/g, ' ');                      // emphasis and table marks
}

// ── Scanner ─────────────────────────────────────────────────────────────────

/** Length of an ISO ("2019-03-12") or slash ("12/05/2023") date that starts at `at`, or 0. */
function dateLengthAt(t, at) {
  const s = t.slice(at, at + 11);
  const iso = /^\d{4}-\d{2}-\d{2}(?!\d)/.exec(s);
  if (iso) return iso[0].length;
  const slash = /^\d{1,2}\/\d{1,2}\/\d{4}(?!\d)/.exec(s);
  return slash ? slash[0].length : 0;
}

/** True when the number at `at` directly follows "Table", "Figure", "Fig.", "Section" or "Step". */
function isLabelBefore(t, at) {
  const lead = t.slice(Math.max(0, at - 12), at);
  return /(?:^|[^A-Za-z])(?:tables?|figures?|fig\.?|sections?|steps?)\s{0,2}$/i.test(lead);
}

/**
 * Find the numbers in one piece of clean text.
 * Returns tokens { kind: 'num'|'pct'|'p'|'ratio', value, key, text, a, b, pct, small, skip }.
 *  - skip: true for a token that is not content (a year, an identifier like "CD4" or "5-ASA", a date day)
 *  - small: a bare integer below 10 with no unit, no %, no "/"
 */
export function scanNumbers(text) {
  const t = String(text).slice(0, MAX_TEXT);
  const re = /\.\d+|\d+(?:[.,]\d+)*/g;
  const tokens = [];
  let m;
  while ((m = re.exec(t)) !== null) {
    let start = m.index;
    let run = m[0];
    let end = start + run.length;
    const before = start > 0 ? t[start - 1] : '';
    const before2 = start > 1 ? t[start - 2] : '';
    // ".05" belongs to a number only when the dot is not the end of a word or number ("end.5")
    if (run[0] === '.' && (isLetter(before) || isDigit(before) || before === ')')) {
      re.lastIndex = start + 1;
      continue;
    }
    // a trailing separator ("12.") is not part of the number: the regex needs a digit after it, so it is fine.
    const after = end < t.length ? t[end] : '';
    const value = parseNumber(run);
    if (Number.isNaN(value)) continue;

    // A calendar date is not a result: "2019-03-12" and "12/05/2023" give no number and no ratio.
    const dateLen = dateLengthAt(t, start);
    if (dateLen > 0) { re.lastIndex = start + dateLen; continue; }

    // Identifiers: letters touch the number, or a letter-hyphen sits before it (IL-10, COVID-19, CD4).
    let skip = false;
    // A number that names a table, figure, section or step ("Table 3", "Fig. 2", "Step 1") is a label.
    if (isLabelBefore(t, start)) skip = true;
    if (isLetter(before)) skip = true;
    if (before === '-' && isLetter(before2)) skip = true;
    if (before === '^' || after === '^') skip = true;           // exponents: 10^9
    if (isLetter(after) && after === after.toUpperCase() && !isDigit(after)) skip = true; // 16S, 1H
    if (after === '-' && end + 1 < t.length && /[A-Z]/.test(t[end + 1])) skip = true;       // 5-ASA

    let kind = 'num';
    let a = null; let b = null; let pct = null; let text2 = run;
    let consumedEnd = end;

    // ratio "7/12" or "7 of 12"
    let j = end;
    let ratioB = null;
    if (t[j] === '/' && isDigit(t[j + 1] || '')) {
      const rm = /^\d+(?:[.,]\d+)*/.exec(t.slice(j + 1, j + 24));
      if (rm) { ratioB = rm[0]; j = j + 1 + rm[0].length; }
    } else if (t.startsWith(' of ', j) && isDigit(t[j + 4] || '')) {
      const rm = /^\d+(?:[.,]\d+)*/.exec(t.slice(j + 4, j + 28));
      if (rm) { ratioB = rm[0]; j = j + 4 + rm[0].length; }
    }
    if (ratioB !== null && !skip) {
      const bv = parseNumber(ratioB);
      if (!Number.isNaN(bv) && bv > 0) {
        kind = 'ratio'; a = value; b = bv; text2 = t.slice(start, j); consumedEnd = j;
        // a percentage written right after the ratio: "7/12 (58%)"
        const pm = /^\s{0,2}\(?\s{0,2}(\d+(?:[.,]\d+)?)\s{0,2}(?:%|percent|per cent)\)?/i.exec(t.slice(j, j + 40));
        if (pm) { pct = parseNumber(pm[1]); consumedEnd = j + pm[0].length; text2 = t.slice(start, consumedEnd); }
      }
    }

    if (kind === 'num') {
      // percent: "58%", "58 %", "58 percent"
      const pm = /^\s{0,1}(?:%|percent\b|per cent\b)/i.exec(t.slice(end, end + 10));
      if (pm) { kind = 'pct'; consumedEnd = end + pm[0].length; text2 = t.slice(start, consumedEnd); }
    }
    if (kind === 'num') {
      // p-value: a "p" (or "P value") then optional comparator, before the number
      let k = start - 1;
      while (k >= 0 && (t[k] === ' ' || t[k] === '=' || t[k] === '<' || t[k] === '>' || t[k] === '≤' || t[k] === '≥')) k--;
      const word = t.slice(Math.max(0, k - 8), k + 1).toLowerCase();
      if (k >= 0 && (/(?:^|[^a-z])p$/.test(word) || /(?:^|[^a-z])p[ -]?values?$/.test(word) || /(?:^|[^a-z])pvalue$/.test(word))) {
        kind = 'p';
      }
    }

    const wordAfter = (/^\s{0,1}([A-Za-zµ]{1,20})/.exec(t.slice(consumedEnd, consumedEnd + 24)) || [])[1];
    const lowerAfter = wordAfter ? wordAfter.toLowerCase() : '';
    // a day number before a month name is a date, not a result
    if (kind === 'num' && MONTHS.has(lowerAfter) && Number.isInteger(value) && value >= 1 && value <= 31) skip = true;
    // a year
    if (kind === 'num' && Number.isInteger(value) && value >= 1900 && value <= 2100 && decimals(run) === 0 && !UNIT_AFTER.has(lowerAfter)) skip = true;

    const small = kind === 'num' && Number.isInteger(value) && decimals(run) === 0 && value < 10
      && !UNIT_AFTER.has(lowerAfter) && after !== '/' && !/^\s{0,1}[-–]\s{0,1}\d/.test(t.slice(consumedEnd, consumedEnd + 4)) ;

    const key = kind === 'ratio' ? `${canon(a)}/${canon(b)}` : canon(value);
    tokens.push({ kind, value, key, text: text2, a, b, pct, small, skip, decimals: decimals(run) });
    if (consumedEnd > end) re.lastIndex = consumedEnd;
  }
  return tokens;
}

// ── Source index ────────────────────────────────────────────────────────────

const TENS_WORDS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

// The gap between a tens word and its unit word: spaces, tabs or a no-break space. Never a comma, a
// full stop, "and" or a line break: those end the pair, so "twenty, five" stays 20 and 5.
const PAIR_GAP = new Set([' ', String.fromCharCode(9), String.fromCharCode(160)]);

// Where the unit word of a tens-and-unit pair starts, for a tens word that ends at `at`: right after one
// hyphen, or after a short gap of spaces. -1 when nothing joins the two.
function pairUnitStart(src, at) {
  if (src[at] === '-') return at + 1;
  let e = at;
  while (e < src.length && e - at < 8 && PAIR_GAP.has(src[e])) e++;
  return e > at ? e : -1;
}

/**
 * Values of the number words in a text: "twelve" 12, "thirty" 30, "twenty-five" 25, and the compounds
 * with "hundred" or "thousand": "four hundred" 400, "two hundred and fifty" 250, "one hundred
 * twenty-five" 125, "two thousand" 2000. One pass over the words. A run is a chain of number words
 * (and one "and" after a hundred or thousand) that sit one space or hyphen apart. A run that holds a
 * hundred or thousand gives ONE value, its total, and its words give nothing of their own: "nine hundred
 * ninety-nine" is 999 and is not also 99, "one hundred twenty-five" is 125 and is not also 25, because
 * the source does not state 99 or 25 and an article that does would pass. A run with no hundred or
 * thousand gives the value of each word, and a pair of a tens word and a unit word, joined by a hyphen
 * or by spaces ("twenty-five", "twenty five"), gives the pair total only, not also 20 and 5.
 */
function wordNumberValues(text) {
  const src = String(text).slice(0, MAX_TEXT).toLowerCase();
  const out = [];
  let i = 0;
  const n = src.length;
  // the run being read: the value so far, whether it holds a hundred or thousand, and where its last word ended
  let total = 0; let cur = 0; let big = false; let active = false; let andOk = false; let runEnd = -2;
  // the values the words of the run give when it holds no hundred or thousand, and where the unit word of a
  // "twenty-five" pair starts (the pair gives 25 once, so that unit word gives nothing of its own)
  let parts = []; let pairUnitAt = -1;
  // where the last "a" or "an" ended: "a hundred" is 100, but a bare "hundred" ("several hundred") is no value
  let articleEnd = -2;
  const flush = () => {
    if (active && big) out.push(total + cur);
    else if (active) for (const p of parts) out.push(p);
    total = 0; cur = 0; big = false; active = false; andOk = false; parts = [];
  };
  while (i < n) {
    while (i < n && !(src[i] >= 'a' && src[i] <= 'z')) i++;
    let j = i;
    while (j < n && src[j] >= 'a' && src[j] <= 'z') j++;
    if (j > i) {
      // a word that is not one space or hyphen after the last number word ends the run
      const joined = active && i === runEnd + 1 && (src[i - 1] === ' ' || src[i - 1] === '-');
      const word = j - i <= 9 ? src.slice(i, j) : '';
      const isHundred = word === 'hundred';
      const isThousand = word === 'thousand';
      const isUnit = word !== '' && (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, word) || Object.prototype.hasOwnProperty.call(TENS_WORDS, word));
      if (!joined) flush();
      // A hundred or thousand needs a number word before it in the run, or "a"/"an" one space before it.
      // "several hundred" or "a few thousand" names no exact value, so it must not put 100 or 1000 in the
      // source index: an article that says "100 patients" would then pass.
      const scaleLead = cur > 0 || (!active && i === articleEnd + 2 && src[i - 1] === ' ');
      if (word === 'and' && joined && andOk) {
        runEnd = j; andOk = false;
      } else if ((isHundred || isThousand) && !scaleLead) {
        flush();
      } else if (isHundred || isThousand || isUnit) {
        if (isHundred) { cur = (cur || 1) * 100; big = true; andOk = true; } else if (isThousand) { total += (cur || 1) * 1000; cur = 0; big = true; andOk = true; } else { cur += NUMBER_WORDS[word] ?? TENS_WORDS[word]; andOk = false; }
        if (big) {
          // a run with a hundred or thousand gives its total only: the words in it are not source numbers
          parts = [];
        } else if (Object.prototype.hasOwnProperty.call(TENS_WORDS, word)) {
          // "twenty-five" or "twenty five": a tens word, a hyphen or spaces, a unit word. The pair gives 25, not also 20 and 5.
          let unit = null;
          const unitStart = pairUnitStart(src, j);
          if (unitStart >= 0) {
            let e = unitStart;
            while (e < n && e - unitStart < 6 && src[e] >= 'a' && src[e] <= 'z') e++;
            const u = src.slice(unitStart, e);
            if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, u) && NUMBER_WORDS[u] >= 1 && NUMBER_WORDS[u] <= 9) unit = NUMBER_WORDS[u];
          }
          if (unit !== null) { parts.push(TENS_WORDS[word] + unit); pairUnitAt = unitStart; } else parts.push(TENS_WORDS[word]);
        } else if (i !== pairUnitAt) {
          parts.push(NUMBER_WORDS[word]);
        }
        active = true; runEnd = j;
      } else {
        flush();
      }
      if (word === 'a' || word === 'an') articleEnd = j - 1;
    }
    i = j + 1;
  }
  flush();
  return out;
}

/**
 * The numbers, ratios and sums a source text holds.
 *  nums    every number in any form, as a canonical string
 *  ratios  "7/12" and "7 of 12"
 *  sums    the sum of any two whole numbers that sit in the same sentence ("6 in group A and 12 ..." gives 18)
 *  values  the plain numbers, for the rounding comparison
 */
export function indexSource(text) {
  const nums = new Set();
  const pcts = new Set();   // the values the source writes AS a percentage
  const ratios = new Set();
  const sums = new Set();
  const values = [];
  const raw = String(text || '');
  for (const piece of raw.slice(0, MAX_TEXT).split('\n').slice(0, 20000)) {
    const line = piece.slice(0, 20000);
    // "80 vs. 16.7%": in a comparison one % sign covers each number before it. Read on the whole
    // line, because splitSentences cuts "vs." in two. Only "vs" and "versus" join the numbers:
    // "and", "or", "to" and commas also join doses, ages and counts ("ages 18 to 65, 40%"), and a
    // number of that kind must not count as a stated percentage. A list of "and" or "or" fails safe.
    for (const m of line.matchAll(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s{0,1}(?:vs\.?|versus)\s{0,1}(?=(?:\d+(?:[.,]\d+)?\s{0,1}(?:vs\.?|versus)\s{0,1}){0,3}\d+(?:[.,]\d+)?\s{0,1}%)/gi)) {
      const v = parseNumber(m[1]);
      if (!Number.isNaN(v)) pcts.add(canon(v));
    }
    for (const sentence of splitSentences(line)) {
      const wholes = [];
      for (const tok of scanNumbers(sentence)) {
        if (tok.kind === 'ratio') {
          ratios.add(tok.key);
          nums.add(canon(tok.a)); nums.add(canon(tok.b));
          if (tok.pct !== null) { nums.add(canon(tok.pct)); pcts.add(canon(tok.pct)); }
          wholes.push(tok.a, tok.b);
        } else {
          nums.add(tok.key);
          if (tok.kind === 'pct') pcts.add(tok.key);
          values.push(tok.value);
          if (Number.isInteger(tok.value)) wholes.push(tok.value);
        }
      }
      for (const w of wordNumberValues(sentence)) { nums.add(canon(w)); wholes.push(w); }
      const few = wholes.slice(0, 40);
      for (let a = 0; a < few.length; a++) for (let b = a + 1; b < few.length; b++) sums.add(canon(few[a] + few[b]));
    }
  }
  return { nums, pcts, ratios, sums, values, size: nums.size };
}

/** True when a body number matches a source number after rounding the source number to the body's places. */
function matchesRounded(tok, index) {
  if (!tok.decimals && Number.isInteger(tok.value)) {
    return index.values.some(v => Math.round(v) === tok.value && Math.abs(v - tok.value) < 0.5 + 1e-9 && v !== tok.value);
  }
  const f = 10 ** tok.decimals;
  return index.values.some(v => Math.round(v * f) / f === tok.value);
}

// ── The check ───────────────────────────────────────────────────────────────

function splitCitationRecord(rawText) {
  const text = String(rawText || '');
  const at = text.indexOf('\nABSTRACT:');
  if (text.trimStart().startsWith('CITATION RECORD:') && at >= 0) return text.slice(at + '\nABSTRACT:'.length);
  return text;
}

/** The text of the source for number matching: abstract, source text without its citation record, full text. */
export function sourceTexts(packet) {
  const abstract = String(packet?.abstract || '');
  const raw = splitCitationRecord(packet?.rawText);
  const full = String(packet?.fullText || '');
  return { abstract, raw, full, all: `${abstract}\n${raw}\n${full}` };
}

// Citation record fields ("Volume: 21", "Pages: 29-37") and a journal locator ("2025;21(1):29-37",
// "21(1):29-37"). They are bibliographic, not results. Each pattern is bounded and has no nested quantifier.
const CITATION_FIELD = /^\s{0,3}(?:title|authors?|journal|year|volume|issue|pages?|pmid|pmcid|doi)\s{0,2}:/i;
// Needs a "year;" before the volume, or a "(issue)" after it, so a ratio ("3:1") or a time is not cut.
const JOURNAL_LOCATOR = /\b\d{4};\s{0,1}\d{1,4}(?:\(\d{1,3}\))?:\s{0,1}[A-Za-z]?\d{1,7}(?:[-–]\d{1,7})?|\b\d{1,4}\(\d{1,3}\):\s{0,1}[A-Za-z]?\d{1,7}(?:[-–]\d{1,7})?/g;

const SAMPLE_SIZE = /(?:^|[^A-Za-z])n\s{0,2}=\s{0,2}[1-9](?!\d)/i;

/**
 * True for a line that is only a citation field. A field label does not hide the rest of its line when
 * the line goes on into running text: a sentence break ("Title: X. Abstract: 120 patients ..."), or, for
 * the numeric fields, a number followed by a word ("Year: 2025; 120 patients").
 */
function isCitationFieldLine(line) {
  const m = CITATION_FIELD.exec(line);
  if (!m) return false;
  const rest = line.slice(m[0].length);
  if (/[.!?]\s{1,3}[A-Za-z]/.test(rest)) return false;
  if (/^\s{0,3}(?:year|volume|issue|pages?|pmid|pmcid|doi)\s{0,2}:/i.test(m[0]) && /\d\s{1,3}[A-Za-z]{3,}/.test(rest)) return false;
  return true;
}

/**
 * True when the source text holds a result number: a figure in the abstract or full text. The
 * numbers of a citation (volume, issue, pages, year, ids) do not count, so a review whose abstract
 * has no figures is not forced to invent one (defect 4). A bare integer below 10 does not count either.
 * A citation field line is skipped, and a locator is cut out of the other lines before they are read.
 */
function sourceHasResultNumbers(text) {
  for (const piece of String(text || '').slice(0, 200000).split('\n').slice(0, 20000)) {
    const line = piece.slice(0, 20000);
    if (isCitationFieldLine(line)) continue;
    const bare = cleanLine(line).replace(JOURNAL_LOCATOR, ' ');
    // "n=8" is a sample size even though a bare integer below 10 is otherwise plain language.
    if (SAMPLE_SIZE.test(bare)) return true;
    if (scanNumbers(bare).some(t => !t.skip && !t.small && t.value !== 0)) return true;
  }
  return false;
}

/** Body lines that are content: not the reference, not a citation shape, not blank. */
function contentLines(body) {
  // lines.js decides what a reference is, the same way for citation.js and sentences.js.
  // Headings stay: a number in a heading is still a number the article states.
  return classifyLines(body).filter(l => l.kind === 'content' || l.kind === 'heading').map(l => l.text);
}

// The lines that were classified as references. They are not judged as sentences, so a claim
// written inside one ("Smith J. 97 percent of 500 patients had no relapse. Gut 2019;45:12")
// would get no check at all. A real reference holds years, volumes and pages, but not a
// percentage, a ratio or a p-value. So those three kinds are still checked on these lines.
function referenceTextLines(body) {
  return classifyLines(body).filter(l => l.kind === 'reference').map(l => l.text);
}
const REFERENCE_KINDS = new Set(['pct', 'ratio', 'p']);

function ck(id, result, defect, detail, excerpt) {
  // `sentence` is the full sentence, for the gate to match a number to a claims sentence. The gate
  // does not copy it to the report (only the clipped `excerpt` goes there).
  return {
    id, area: 'numbers', result, defect, detail, quote: null,
    excerpt: excerpt ? clip(excerpt, EXCERPT) : null, sentence: excerpt ? clip(excerpt, 4000) : null,
  };
}

// A trial registry id names a record. It is an identifier, not a result, so its digits are not judged as
// numbers or ratios ("CTRI/2019/03/01827" would read as the ratio 2019/3 and the number 1827). Only the
// article side is masked, and only here: cleanLine and sentenceNumberKeys are shared with claims.js,
// quotes.js and gate.js and stay as they are, so a sentence with an id is still sent to the claims check.
// Ids with letters glued to the digits (NCT01234567, ISRCTN12345678) were already skipped by scanNumbers.
// A ChiCTR id is "ChiCTR2000012345" (ten digits) or "ChiCTR-TRC-12002943" (a type code, then eight digits). The
// pattern stops after the digits, so a count joined to the id by a hyphen ("ChiCTR2000012345-45") is judged.
const REGISTRY_ID = /\bCTRI\/\d{4}\/\d{2,3}\/\d{4,7}\b|\b(?:NCT|ISRCTN|UMIN|ACTRN|DRKS)[ -]{0,1}\d{6,14}\b|\bChiCTR[- ]{0,1}(?:[A-Za-z]{2,5}[- ]{0,1}){0,1}\d{6,12}(?!\d)|\b\d{4}-\d{6}-\d{2}\b/gi;

/** All number tokens of an article text with the sentence each sits in. */
function articleTokens(parts) {
  const found = [];
  for (const { text, where } of parts) {
    for (const line of text) {
      // Clean the whole line BEFORE splitting it into sentences. A list marker such as "12. "
      // is removed here; split first, it would be left as a sentence of its own ("12.").
      for (const sentence of splitSentences(cleanLine(line))) {
        for (const tok of scanNumbers(sentence.replace(REGISTRY_ID, ' '))) {
          found.push({ ...tok, sentence, where });
        }
      }
    }
  }
  return found;
}

/**
 * The content numbers of one sentence as canonical keys: every token that is not a year, an
 * identifier, a date part or a table or figure label. A ratio gives its key and both parts.
 * `includeSmall` keeps bare integers below 10 with no unit ("2 groups"), which plain language
 * also uses. Used by quotes.js (relevance of a quote to a sentence) and claims.js.
 * @returns {Set<string>}
 */
export function sentenceNumberKeys(sentence, { includeSmall = false } = {}) {
  const keys = new Set();
  for (const tok of scanNumbers(cleanLine(String(sentence ?? '')))) {
    if (tok.skip || (tok.small && !includeSmall)) continue;
    if (tok.kind === 'ratio') { keys.add(tok.key); keys.add(canon(tok.a)); keys.add(canon(tok.b)); } else keys.add(tok.key);
  }
  return keys;
}

/**
 * @param {{title?: string, body?: string, category?: string}} article
 * @param {object} packet  the source packet
 * @returns {Array} check results
 */
export function checkNumbers(article, packet) {
  const src = sourceTexts(packet);
  if (!src.all.trim()) {
    return [ck('numbers.no_source', 'note', null, 'The source has no text, so numbers are not compared.')];
  }
  const all = indexSource(src.all);
  const abstractIdx = src.abstract.trim() ? indexSource(src.abstract) : null;
  const fullIdx = src.full.trim() ? indexSource(src.full) : null;

  const bodyLines = contentLines(article?.body);
  const titleLine = article?.title ? [String(article.title)] : [];
  const tokens = articleTokens([{ text: bodyLines, where: 'body' }, { text: titleLine, where: 'title' },
    { text: referenceTextLines(article?.body), where: 'reference' }]);
  const content = tokens.filter(t => !t.skip && (t.where !== 'reference' || REFERENCE_KINDS.has(t.kind)));

  const out = [];

  // Defect 4: a Clinical Review with no number at all.
  const isReview = article?.category === 'clinical-reviews';
  const bodyNumbers = content.filter(t => t.where === 'body');
  const sourceHasNumbers = sourceHasResultNumbers(src.all);
  if (isReview && bodyNumbers.length === 0 && sourceHasNumbers) {
    out.push(ck('numbers.empty_body', 'fail', 4, 'The article has no number at all (no sample size, dose or result), but the source has numbers.', null));
  } else if (isReview) {
    out.push(ck('numbers.empty_body', 'pass', null, `The article has ${bodyNumbers.length} number(s).`, null));
  }

  // Defects 6 and 7: each number once per sentence.
  const seen = new Set();
  let checked = 0;
  for (const tok of content) {
    const dedupe = `${tok.kind}|${tok.key}|${tok.sentence}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    if (tok.kind === 'ratio') {
      checked++;
      if (all.ratios.has(tok.key)) continue;
      const derivedPct = tok.pct !== null && !all.nums.has(canon(tok.pct));
      const denominatorStated = all.nums.has(canon(tok.b));
      const numeratorKnown = all.nums.has(canon(tok.a)) || all.sums.has(canon(tok.a));
      const where = `${tok.text.trim()}: the source does not give the ratio ${tok.key}.`;
      if (derivedPct) {
        // A percentage worked out from a ratio the source does not write is a derived figure.
        out.push(ck('numbers.ratio', 'fail', 6, `${where} The ${tok.pct}% is derived from it, and the source does not state this denominator as a ratio.`, tok.sentence));
      } else if (denominatorStated && numeratorKnown) {
        // For example 6 and 12 patients improved, out of 24: "18/24" is a sum over a stated group size.
        out.push(ck('numbers.ratio', 'note', null, `${where} Both numbers are derivable from the source (the denominator is stated, the numerator is a sum of source numbers).`, tok.sentence));
      } else {
        const missing = [!all.nums.has(canon(tok.a)) && !all.sums.has(canon(tok.a)) && canon(tok.a), !denominatorStated && canon(tok.b)].filter(Boolean);
        out.push(ck('numbers.ratio', 'fail', 6, `${where} ${missing.join(' and ')} is not in the source.`, tok.sentence));
      }
      continue;
    }

    if (tok.small) continue;
    checked++;
    if (!all.nums.has(tok.key)) {
      // A p-value or percent may be written to fewer places in the source ("0.0001" vs "<.001"): no rounding here.
      out.push(ck(`numbers.${tok.kind}`, 'fail', 6, `${tok.text.trim()} is not in the source.`, tok.sentence));
      continue;
    }
    // A whole-number percentage must be a percentage in the source too. "40 patients" in the
    // source does not prove "40%" in the article. A decimal ("61.49%") is not held to this: a
    // results table gives such a value with the percent sign in the column header only.
    if (tok.kind === 'pct' && !tok.decimals && Number.isInteger(tok.value) && !all.pcts.has(tok.key)) {
      out.push(ck('numbers.pct', 'fail', 6, `${tok.text.trim()}: the source has this number, but not as a percentage.`, tok.sentence));
      continue;
    }
    // Defect 7: in the abstract but not in the full text.
    if (fullIdx && abstractIdx && abstractIdx.nums.has(tok.key) && !fullIdx.nums.has(tok.key)
        && tok.kind !== 'p' && !matchesRounded(tok, fullIdx)) {
      out.push(ck(`numbers.${tok.kind}`, 'fail', 7, `${tok.text.trim()} is in the abstract only; the full text does not have it.`, tok.sentence));
    }
  }
  if (!out.some(c => c.result === 'fail' && c.id !== 'numbers.empty_body')) {
    out.push(ck('numbers.in_source', 'pass', null, `${checked} number(s) checked against the source; each is in it.`, null));
  }
  return out;
}
