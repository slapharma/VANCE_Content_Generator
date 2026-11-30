// lib/factcheck/text.js
//
// Small text helpers shared by the fact-check modules. Article and source text is
// untrusted, so everything here works with indexOf, split and per-line passes, and
// every regex has one quantifier over a simple class (no nested or overlapping ones).

// Combining marks U+0300 to U+036F, built from code points so the source holds no invisible characters.
const MARKS = new RegExp('[' + String.fromCharCode(0x300) + '-' + String.fromCharCode(0x36f) + ']', 'g');

// Letters with no Unicode decomposition, so NFD alone leaves them untouched. Both sides of a
// comparison are folded the same way, so a name with one of these letters still matches itself.
// 0x142 l with stroke, 0xf8 o with stroke, 0x111 d with stroke, 0xdf sharp s, 0xe6 ae, 0x153 oe.
const UNDECOMPOSED = {
  [String.fromCharCode(0x142)]: 'l',
  [String.fromCharCode(0xf8)]: 'o',
  [String.fromCharCode(0x111)]: 'd',
  [String.fromCharCode(0xdf)]: 'ss',
  [String.fromCharCode(0xe6)]: 'ae',
  [String.fromCharCode(0x153)]: 'oe',
};

/** Lower case, accents removed. */
export function fold(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(MARKS, '')
    .replace(/[^\u0000-\u007f]/g, c => UNDECOMPOSED[c] ?? c);
}

/** Folded text as space-separated words, padded with a space at each end, for whole-word matching. */
export function words(s) {
  return ` ${fold(s).replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

// Characters that differ only in typography. Built from code points: no invisible characters in the source.
const SINGLE_QUOTES = new RegExp('[' + [0x2018, 0x2019, 0x201a, 0x201b, 0x2032, 0x60, 0xb4].map(c => String.fromCharCode(c)).join('') + ']', 'g');
const DOUBLE_QUOTES = new RegExp('[' + [0x201c, 0x201d, 0x201e, 0x201f, 0x2033].map(c => String.fromCharCode(c)).join('') + ']', 'g');
const DASHES = new RegExp('[' + [0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212].map(c => String.fromCharCode(c)).join('') + ']', 'g');
const SPACES = new RegExp('[' + [0xa0, 0x2002, 0x2003, 0x2009, 0x200a, 0x202f].map(c => String.fromCharCode(c)).join('') + ']', 'g');
const ZERO_WIDTH = new RegExp('[' + [0xad, 0x200b, 0x200c, 0x200d, 0xfeff].map(c => String.fromCharCode(c)).join('') + ']', 'g');

/**
 * The one normalisation applied to BOTH sides before a quote is compared with a text.
 * It is deliberately minimal. It changes only things that differ by typography:
 *   - curly and typographic quote marks become the plain ' and "
 *   - every dash, minus and hyphen variant becomes "-"
 *   - no-break and other special spaces become a space, then each run of whitespace
 *     (including line breaks) becomes one space
 *   - soft hyphens and zero-width characters are removed
 *   - the ends are trimmed
 * It does NOT change case, letters, digits, words or punctuation. There is no fuzzy matching.
 */
export function normaliseQuoteText(s) {
  return String(s ?? '')
    .replace(ZERO_WIDTH, '')
    .replace(SPACES, ' ')
    .replace(SINGLE_QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(DASHES, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cut a string to `max` characters (a prefix, so a cut quote is still a substring). */
export function clip(s, max) {
  const t = String(s ?? '');
  return t.length > max ? t.slice(0, max) : t;
}

/** Split text into sentences without a backtracking regex. Whole lines are kept as units first. */
export function splitSentences(line) {
  const out = [];
  let start = 0;
  const n = line.length;
  for (let i = 0; i < n; i++) {
    const c = line[i];
    if ((c === '.' || c === '!' || c === '?') && (i + 1 >= n || line[i + 1] === ' ')) {
      // A full stop after a digit followed by a digit-led word ("p<0.05. Next") is still a break;
      // "e.g." and "et al." are not breaks worth guarding: a cut here only shortens an excerpt.
      const piece = line.slice(start, i + 1).trim();
      if (piece) out.push(piece);
      start = i + 1;
    }
  }
  const rest = line.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}
