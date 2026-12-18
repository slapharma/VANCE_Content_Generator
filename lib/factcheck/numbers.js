// lib/factcheck/numbers.js
//
// Deterministic number checks. Defects:
//   4  a Clinical Review with no number at all while the source has numbers
//   6  a number in the article that is in no part of the source (or a derived figure
//      whose denominator the source does not state)
//   7  a number that is in the abstract but not in the full text (a typo copied from the abstract)
//
// A number written in words is read on both sides by one scanner (scanNumberWords). The source takes
// every number word as a source number. The article takes a word figure only where the same figure in
// digits would be a count: a count noun, a unit or "percent" follows after a space. "one hundred
// patients" and "ninety-nine percent" are checked. "One of the patients", "a ten-minute visit",
// "one-third", "a hundred years ago", "several hundred" and a bare "Twelve responded" are not read.
// Those are known gaps and they fail open. The rule and the reasons are on scanNumberWords.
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

// The ASCII-letter word of a lower-case text that starts at `at`: { word, end }. A word of more than 20
// letters is no word we know, so it gives an empty word.
function letterWordAt(src, at) {
  let e = at;
  while (e < src.length && e - at <= 20 && src[e] >= 'a' && src[e] <= 'z') e++;
  return e - at > 20 ? { word: '', end: e } : { word: src.slice(at, e), end: e };
}

// Skip one to three PAIR_GAP characters from `at`. Returns the position after them, or -1 when none.
function gapEnd(src, at) {
  let p = at;
  while (p < src.length && p - at < 3 && PAIR_GAP.has(src[p])) p++;
  return p > at ? p : -1;
}

// The ASCII-letter word that ends just before `at`, after one to three PAIR_GAP characters: "" when
// there is no gap or no word. Used for the word that leads a number word ("point" in "two point five").
function wordBefore(src, at) {
  let p = at; let g = 0;
  while (p > 0 && g < 3 && PAIR_GAP.has(src[p - 1])) { p--; g++; }
  if (g === 0) return '';
  let s = p;
  while (s > 0 && p - s <= 20 && src[s - 1] >= 'a' && src[s - 1] <= 'z') s--;
  return p - s > 20 ? '' : src.slice(s, p);
}

// The ASCII letters that end exactly at `at` ("twenty" for the text "twenty" + dash when `at` is the dash).
function lettersBefore(src, at) {
  let s = at;
  while (s > 0 && at - s <= 20 && src[s - 1] >= 'a' && src[s - 1] <= 'z') s--;
  return at - s > 20 ? '' : src.slice(s, at);
}

// When the word "point" stands before the item ("two point five"), what stands before "point": its word
// ("two"), or '#' for a digit ("2 point five"). '' when "point" does not lead the item.
function beforePoint(src, start) {
  let p = start; let g = 0;
  while (p > 0 && g < 3 && PAIR_GAP.has(src[p - 1])) { p--; g++; }
  if (p < 5 || src.slice(p - 5, p) !== 'point') return '';
  let q = p - 5; g = 0;
  while (q > 0 && g < 3 && PAIR_GAP.has(src[q - 1])) { q--; g++; }
  if (q > 0 && src[q - 1] >= '0' && src[q - 1] <= '9') return '#';
  const lead = lettersBefore(src, q);
  // the idiom "at one point five percent of patients": "one point" is prose here, not the figure 1.x
  if (lead === 'one' && wordBefore(src, q - lead.length) === 'at') return '';
  return lead;
}

// True when no letter or digit stands before `at`: the item opens its sentence. Each scan stops at the
// nearest letter or digit, so the scans of all items together read the text once.
function atTextStart(src, at) {
  for (let p = at; p > 0; p--) {
    const c = src[p - 1];
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) return false;
  }
  return true;
}

// What stands after a number word item that ends at `end`, in the lower-case text `src`:
// { follow: 'pct' | 'count' | null, wordEnd } (see scanNumberWords). No gap, or a gap of 4 or more, gives null.
function readFollow(src, end) {
  // a percent sign right after the item, or after one space: "forty-five%", "forty-five %"
  const sign = src[end] === '%' ? end : (src[end] === ' ' && src[end + 1] === '%' ? end + 1 : -1);
  if (sign >= 0) return { follow: 'pct', wordEnd: sign + 1 };
  const p = gapEnd(src, end);
  if (p < 0) return { follow: null, wordEnd: end };
  const { word, end: wordEnd } = letterWordAt(src, p);
  if (word === 'percent') return { follow: 'pct', wordEnd };
  if (word === 'per') {
    const q = gapEnd(src, wordEnd);
    if (q >= 0) {
      const next = letterWordAt(src, q);
      if (next.word === 'cent') return { follow: 'pct', wordEnd: next.end };
    }
    return { follow: null, wordEnd: end };
  }
  if (word !== '' && UNIT_AFTER.has(word)) return { follow: 'count', wordEnd };
  return { follow: null, wordEnd: end };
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
 *
 * One scanner serves both sides, so the source and the article read a number word the same way. It
 * returns one item per value: { value, start, end, text, phrase, follow, viaArticle }.
 *  - start, end: offsets in the text. `end` is the end of the last NUMBER word of the item (not of a
 *    trailing "and"). `text` is that slice of the original text. A run with a hundred or thousand is one
 *    item that spans the run. A tens word and a unit word ("twenty-five") are one item that spans both.
 *  - follow: what stands right after the item. After one to three spaces, tabs or no-break spaces (never
 *    a line break, a comma, a full stop or a hyphen) it reads one word: "percent", or "per cent" -> 'pct';
 *    a unit or count noun from UNIT_AFTER ("patients", "weeks", "mg") -> 'count'; anything else, and no
 *    gap at all ("ten-minute", "one-third", "two-thirds"), -> null.
 *  - phrase: the text from the start of the item to the end of that following word ("one hundred
 *    patients", "ninety-nine per cent"). With no follow word it is `text`.
 *  - viaArticle: the run began with a bare "hundred" or "thousand" led by "a" or "an" ("a hundred").
 *
 * The SOURCE side (indexSource) takes every item as a source number, and a 'pct' item also as a stated
 * percentage. The ARTICLE side (articleTokens) takes an item only where the same figure in digits would
 * be a count: follow is not null and viaArticle is false. This is on purpose. The article does NOT read:
 *  - a word with no count noun or percent after it ("One of the patients", "The second group");
 *  - a word with a hyphen after it ("a ten-minute visit", "one-third", "two-thirds");
 *  - an article-led "a hundred" or "a thousand" (an idiom: "a hundred years ago", "a thousand thanks");
 *  - "several hundred" or "a few thousand" (the run has no value at all);
 *  - a ratio in words ("three quarters");
 *  - a bare word of 10 and above with no noun ("Twelve responded");
 *  - a count noun that is not in UNIT_AFTER, or an adjective between the word and the noun ("twelve
 *    trials", "ninety-nine mice", "ninety-nine consecutive patients"). Digits are checked in that case.
 * It also skips a word figure that is part of a longer figure or an idiom (skipWordFigure): a dash right
 * before it, "point" before it, the pronoun "one" ("no one patient"), and a sentence that opens "One day".
 * These are known gaps and they fail OPEN: such a figure is not compared with the source. Reading them
 * would flag ordinary prose as a wrong number, and a false alarm costs more than a missed word figure.
 * The article side drops an item that is not finite (a run of 400 "hundred" words gives Infinity).
 */
export function scanNumberWords(text) {
  const raw = String(text).slice(0, MAX_TEXT);
  const src = raw.toLowerCase();
  // `text` and `phrase` are cut from the original. A lower-case copy can change length for a few
  // characters, and then the offsets belong to the lower-case copy, so that is cut instead.
  const orig = src.length === raw.length ? raw : src;
  const out = [];
  let i = 0;
  const n = src.length;
  // the run being read: the value so far, whether it holds a hundred or thousand, and where its last word ended
  let total = 0; let cur = 0; let big = false; let active = false; let andOk = false; let runEnd = -2;
  // where the run began, where its last number word ended (runEnd also moves over an "and"), and whether
  // it began with an article-led bare hundred or thousand
  let runStart = -1; let lastEnd = -1; let viaArticle = false;
  // the items the words of the run give when it holds no hundred or thousand, and where the unit word of a
  // "twenty-five" pair starts (the pair gives 25 once, so that unit word gives nothing of its own)
  let parts = []; let pairUnitAt = -1;
  // where the last "a" or "an" ended: "a hundred" is 100, but a bare "hundred" ("several hundred") is no value
  let articleEnd = -2;
  const emit = (value, start, end, via) => {
    const text = orig.slice(start, end);
    const { follow, wordEnd } = readFollow(src, end);
    out.push({
      value, start, end, text, phrase: follow ? orig.slice(start, wordEnd) : text, follow, viaArticle: via,
      prevChar: start > 0 ? src[start - 1] : '', prevWord: wordBefore(src, start), initial: atTextStart(src, start),
      // what leads a dash or "point" before the item: used by skipSourcePct (the source side)
      beforeDash: start > 0 && DASHES.has(src[start - 1]) ? lettersBefore(src, start - 1) : '',
      beforePoint: beforePoint(src, start),
    });
  };
  const flush = () => {
    if (active && big) emit(total + cur, runStart, lastEnd, viaArticle);
    else if (active) for (const p of parts) emit(p.value, p.start, p.end, false);
    total = 0; cur = 0; big = false; active = false; andOk = false; parts = []; viaArticle = false;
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
        if (!active) { runStart = i; viaArticle = isHundred || isThousand; }
        if (isHundred) { cur = (cur || 1) * 100; big = true; andOk = true; } else if (isThousand) { total += (cur || 1) * 1000; cur = 0; big = true; andOk = true; } else { cur += NUMBER_WORDS[word] ?? TENS_WORDS[word]; andOk = false; }
        if (big) {
          // a run with a hundred or thousand gives its total only: the words in it are not source numbers
          parts = [];
        } else if (Object.prototype.hasOwnProperty.call(TENS_WORDS, word)) {
          // "twenty-five" or "twenty five": a tens word, a hyphen or spaces, a unit word. The pair gives 25, not also 20 and 5.
          let unit = null; let pairEnd = j;
          const unitStart = pairUnitStart(src, j);
          if (unitStart >= 0) {
            let e = unitStart;
            while (e < n && e - unitStart < 6 && src[e] >= 'a' && src[e] <= 'z') e++;
            const u = src.slice(unitStart, e);
            if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, u) && NUMBER_WORDS[u] >= 1 && NUMBER_WORDS[u] <= 9) { unit = NUMBER_WORDS[u]; pairEnd = e; }
          }
          if (unit !== null) { parts.push({ value: TENS_WORDS[word] + unit, start: i, end: pairEnd }); pairUnitAt = unitStart; } else parts.push({ value: TENS_WORDS[word], start: i, end: j });
        } else if (i !== pairUnitAt) {
          parts.push({ value: NUMBER_WORDS[word], start: i, end: j });
        }
        active = true; runEnd = j; lastEnd = j;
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
      // every word item is a source number; one written before "percent" or "per cent" is also a stated percentage
      for (const w of scanNumberWords(sentence)) {
        nums.add(canon(w.value)); wholes.push(w.value);
        // not the tail of a longer figure: "two point five percent" states 2.5%, not 5% (skipSourcePct)
        if (w.follow === 'pct' && !skipSourcePct(w)) pcts.add(canon(w.value));
      }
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

// Dashes and hyphens, built from code points: the ASCII hyphen, U+2010 to U+2015, the soft hyphen and the minus sign.
const DASHES = new Set([0x2d, 0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0xad, 0x2212].map(c => String.fromCharCode(c)));
// A word before "one" that makes it a pronoun: "no one patient", "any one case", "each one dose".
const ONE_LEAD = new Set(['no', 'any', 'every', 'each', 'which', 'that', 'this', 'another', 'one']);

/**
 * True for a number word item that the article side must not read, although a count noun follows it.
 * Each case is ordinary prose or a part of a longer figure, and reading it would be a false "not in the
 * source" fail that the fixer cannot clear (a title cannot be removed). They fail open.
 *  - a dash or hyphen right before it: a tens pair split by a typographic hyphen ("twenty-five" with an en
 *    dash gives 20 and 5; the 5 alone is not the figure), or a compound ("week-twelve patients");
 *  - "point" before it: the digits after a decimal point ("two point five percent" is 2.5, not 5);
 *  - "one" as a pronoun ("No one patient", "any one case") or in the idiom "One day, ..." that opens a sentence.
 */
function skipWordFigure(w) {
  if (DASHES.has(w.prevChar)) return true;
  if (w.prevWord === 'point') return true;
  if (w.text.toLowerCase() === 'one') {
    if (ONE_LEAD.has(w.prevWord)) return true;
    if (w.initial && /^one days?$/i.test(w.phrase)) return true;
  }
  return false;
}

// words that make "point" a decimal point: "two point five", "zero point five", "nought point five"
const DECIMAL_LEAD = new Set(['nought', 'hundred', 'thousand']);

/**
 * Source side: True for a word figure before "percent" that is only the tail of a longer figure, so it
 * must not count as a stated percentage. This is narrower than skipWordFigure on purpose. On the article
 * side a skip fails open. On the source side a skip fails closed: a correct article "5%" would fail with
 * "not as a percentage". So only the two cases that are certainly a part of a longer figure are skipped:
 *  - a tens word, a typographic dash, then a unit below 10 ("twenty" + en dash + "five" is 25, not 5);
 *    "two-five percent" is a range and the 5 stands alone;
 *  - "point" after a number word or a digit ("two point five percent" is 2.5, not 5);
 *    "at this point five percent" is prose and the 5 stands alone.
 * "that one percent" and "no one percent" are not skipped here: that over-reading would drop real percentages.
 */
function skipSourcePct(w) {
  if (w.value < 10 && Object.hasOwn(TENS_WORDS, w.beforeDash)) return true;
  const lead = w.beforePoint;
  if (lead && (lead === '#' || DECIMAL_LEAD.has(lead) || Object.hasOwn(TENS_WORDS, lead) || Object.hasOwn(NUMBER_WORDS, lead))) return true;
  return false;
}

/** All number tokens of an article text with the sentence each sits in. */
function articleTokens(parts) {
  const found = [];
  for (const { text, where } of parts) {
    for (const line of text) {
      // Clean the whole line BEFORE splitting it into sentences. A list marker such as "12. "
      // is removed here; split first, it would be left as a sentence of its own ("12.").
      for (const sentence of splitSentences(cleanLine(line))) {
        const masked = sentence.replace(REGISTRY_ID, ' ');
        for (const tok of scanNumbers(masked)) {
          found.push({ ...tok, sentence, where });
        }
        // A figure in words counts where the same figure in digits would be a count: a count noun or
        // percent follows (scanNumberWords). It goes after the digit tokens of the sentence.
        for (const w of scanNumberWords(masked)) {
          if (w.follow === null || w.viaArticle || !Number.isFinite(w.value) || skipWordFigure(w)) continue;
          found.push({
            kind: w.follow === 'pct' ? 'pct' : 'num', value: w.value, key: canon(w.value), text: w.phrase,
            a: null, b: null, pct: null, small: false, skip: false, decimals: 0, word: true, sentence, where,
          });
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
