// lib/factcheck/lines.js
//
// ONE place that decides what each line of an article body is: blank, heading, reference
// (the reference section, or a line shaped like a journal citation) or content. citation.js,
// numbers.js and sentences.js all use it, so the three modules agree on what a reference is.
//
// The body is untrusted and can be long. Every pattern here has one bounded quantifier over a
// simple class, and each runs on one line (cut to MAX_LINE characters) at a time.

export const MAX_LINES = 4000;
export const MAX_LINE = 20000;

// "2023;15(6):1476" and "2019;45:12-18": year, semicolon, volume, then an issue or pages.
// Also the PubMed form with a month and a day, "2019 Jan;45(2):12-18" and "2023 Mar 4;15(6):1476",
// and a supplement as the issue, "2019;45(Suppl 2):12-18".
const VOLUME_ISSUE = /\b((?:19|20)\d{2})(?:\s[A-Z][a-z]{2,8}(?:\s\d{1,2})?)?\s?;\s?(\d{1,4})\s?(?:\((?:\d{1,3}|Suppl[ _]?\d{0,2})\)|:\s?[\dA-Za-z])/;
// "2019;45." or "2019;45" at the end of the line, with no space after the semicolon.
// "in 2019; 45 patients" is prose: it has a space after the semicolon and no issue or pages.
const VOLUME_BARE = /\b((?:19|20)\d{2});(\d{1,4})(?=[.,;]|\s*$)/;
// MDPI style: "Nutrients 2023, 15, 1476" and "J. Clin. Med. 2025, 14, 6".
const VOLUME_MDPI = /[A-Za-z.]\s((?:19|20)\d{2}),\s?(\d{1,4}),\s?[A-Za-z]?\d{1,7}\b/;

/** The year and volume a journal citation line gives, or null when the line is not shaped like one. */
export function volumeRef(line) {
  const s = String(line || '').slice(0, MAX_LINE);
  const m = VOLUME_ISSUE.exec(s) || VOLUME_BARE.exec(s) || VOLUME_MDPI.exec(s);
  return m ? { year: m[1], volume: m[2] } : null;
}

const MAX_CITATION_LINE = 700;
const MAX_ID_LINE_WORDS = 60;
// The only words that can follow the pages of a reference: "Epub 2023 Mar 4", "Suppl", "ahead of print".
// PubMed also adds a label for the kind of paper: "Review.", "Free PMC article.", "Randomized Controlled Trial."
const TAIL_WORDS = new Set(['epub', 'ahead', 'print', 'suppl', 'jan', 'feb', 'mar', 'apr', 'may', 'jun',
  'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'review', 'free', 'pmc', 'article', 'erratum', 'clinical',
  'trial', 'randomized', 'randomised', 'controlled', 'comparative', 'study', 'multicenter', 'multicentre',
  'meta', 'analysis', 'letter', 'editorial', 'case', 'reports', 'observational', 'pilot',
  // "(accessed 3 May 2025)" or "Accessed 3 March 2025." after the identifier
  'accessed', 'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october',
  'november', 'december']);
// A citation written as ONE markdown link: "[Authors. Journal. 2025;22(4):511-524.](https://doi.org/...)".
// Shown on a page there are no brackets, so it reads as a plain reference. Only a link that spans the
// WHOLE line is unwrapped, and only for the shape test. A sentence that holds a link in the middle,
// "[Smith J, Lee K](http://x) showed that ... Gut 2019;45:12", keeps its brackets and stays content.
const WHOLE_LINK = /^\s{0,3}\[([^[\]]{1,700})\]\([^()\s]{1,500}\)[.\s]{0,3}$/;
// An author as a reference writes it: a capitalised name, then 1 to 3 capital initials, then a
// comma or a full stop ("Banaszak M," "Vernia P.").
// The MDPI form is "Banaszak, M.; Gorna, I.".
// It must be at the START of the line (after markup or a list number): a reference begins with
// its authors. "The drug cured all patients. Smith J. Gut 2019;45:12" begins with a sentence.
// Capital letters are read in any alphabet: an initial can be a letter such as the Polish L with
// stroke ("Krokowicz L, Kaczmarek BF"), and [A-Z] does not hold it.
// A name can have particles before it: "de Vries J", "van der Berg A".
// A reference may carry a fixed label in front of its authors, as an article writer adds one:
// "Reference: Smith J, ...", "**Source:** ...", "- Full reference: ...". Only these words count, so
// a sentence that merely mentions a journal ("Published in: ...") is not a reference. The authors
// must still follow the label at once. A numbered marker "[1]" is also allowed, but no other "[".
// "**Authors:** Kedia S, ... 2024;22(6):1295-1306.e7. DOI: ..." is the citation line a review
// writer puts under the title. Read as text, its volume and pages were judged as result numbers
// that the abstract does not hold, and the fixer could never clear them. As a reference, the
// citation check compares it with the source record instead (first author, year, volume, journal).
const AUTHOR = /^(?:\[\d{1,3}\])?[\s*_>\-\d.)\]]{0,10}(?:[*_]{0,2}(?:(?:full|journal|study|original)\s)?(?:reference|citation|source|ref|author)s?(?:\s\d{1,3})?(?:\s\([A-Za-z]{1,10}\))?[*_]{0,2}\s?[:–—-]\s?[*_]{0,2}\s?)?(?:(?:de|van|von|der|den|di|da|du|la|le|del|ten|ter)\s){0,3}\p{Lu}[^\s,.;:()\d]{1,30}(?:\s\p{Lu}{1,3}[,.]|,\s\p{Lu}\.)/iu;
const YEAR = /\b(?:19|20)\d{2}\b/;
const MAX_SECTION_REF_WORDS = 60;

// Inside a reference section only. A reference list has many forms, and a line that begins with
// an author and holds a year is a reference there, with no need for the exact pages shape. A
// reference that is read as text is cut into meaningless sentences ("Smith J, Lee K.", "Gut."),
// and a long list would pass the sentence limit and leave the whole article not checked.
function isSectionReference(line) {
  const s = String(line || '');
  if (s.length > MAX_CITATION_LINE || s.includes('%')) return false;
  if (!AUTHOR.test(s) || !YEAR.test(s)) return false;
  return s.split(/\s+/).length <= MAX_SECTION_REF_WORDS;
}

function count(text, ch) {
  let n = 0;
  for (const c of text) if (c === ch) n++;
  return n;
}
// A figure the way a claim writes it: a number with no letter or hyphen-and-letter fixed to it.
// "40 patients", "n = 40", "3.5 g" count. "COVID-19", "IL-6", "5-ASA", "12-week", "D3", "Th17",
// "1476" inside "2019;45(6):1476" do not: a letter or a letter and hyphen touches them.
// "10-20" is a range: both ends count, because each end has a digit or a hyphen and a digit by it.
// The figure is read whole inside a lookahead, so the engine cannot give back its decimal part to
// pass the test after it: "5.5-year" is one figure that is followed by "-y", not the figure "5".
// A figure glued to "(" ("25(OH)D") is a name too.
const CLAIM_NUMBER = /(?<![\p{L}\d.,]|\p{L}-)(?=(\d+(?:[.,]\d+)?))\1(?![\p{L}\d(]|-\p{L})/gu;
// A figure with a result suffix stuck on it IS a claim figure: "3-fold", "12-fold", "3x", "40mg/day",
// "300ug/g". CLAIM_NUMBER skips these because a letter touches them. "12-week", "COVID-19", "5-ASA",
// "2x2" and "D3" are not in this list, so they stay names.
const GLUED_RESULT = /(?<![\p{L}\d.,]|\p{L}-)(?=(\d+(?:[.,]\d+)?))\1(?:-?fold|[x×](?![\p{L}\d])|(?:mg|µg|ug|mcg|kg|ml|mmol|iu|cfu|g|l)(?!\p{L}))/iu;
// The marker that opens a list entry ("1. ", "2) ", "[3] ", "- 4. ") and the number of a label
// ("Reference 12:"). Neither is a figure.
const LIST_MARKER = /^[\s*_>-]*(?:\[\d{1,3}\]|\d{1,3}[.)])?[\s*_>-]*/;
const LABEL_NUMBER = /\b((?:reference|citation|source|ref|author)s?)\s\d{1,3}\b/i;
// A year in brackets after the authors ("Smith J. (2019). Title.") is not a figure.
const BRACKET_YEAR = /\(\s?(?:19|20)\d{2}[a-z]?\s?\)/g;
// A figure written right after one of these words can be a NAME label ("type 2 diabetes", "phase 3
// trial", "COVID 19", "IL 17", "vitamin 3", "omega 3", "factor 8") and not a count. It can also be a
// count ("group 40 patients", "study 40 patients", "no 40 patients"). A list of words cannot tell the
// two apart, and a count that is read as a name is not checked: a claim line such as "Smith J, Lee K.
// Calprotectin fell in group 40 patients. Gut 2019;45:12-18." was read as a reference and passed with
// no check on the 40. So the word is only the first test. A figure after the word is a name label
// only when ALL of these hold:
//  - it is a whole number, not "3.5" or "1,200";
//  - it has at most 2 digits after a NAME word ("type 2", "IL 17", "COVID 19", "vitamin 12"), or 1 digit
//    after a LABEL word ("stage 3", "grade 2", "part 2", "group 1", "trial 2", "factor 8"). A name word
//    is a name nearly every time. A label word is also used for a count, and a label seldom needs 2
//    digits, so "group 40", "class 40", "part 40" and "factor 10" (a ten-fold change) are counts;
//  - the next word is not a count noun (COUNT_NOUNS): "group 4 patients" and "phase 3 participants"
//    are counts, "type 2 diabetes" and "stage 3 cancer" are not.
// Trade-off, chosen to fail closed: a real reference whose title says "stage 3 patients", "phase 3
// participants" or "grade 12 ..." now reads as content, and its figure is checked. That can give a
// false failure, and a false failure is the cheaper error. A count noun that is not in the list
// ("group 4 outpatients") is still read as a name when the figure has 1 digit after a label word, or
// 1 to 2 digits after a name word.
export const NAME_WORDS = ['type', 'types', 'phase', 'phases', 'omega', 'covid', 'hiv', 'il', 'interleukin', 'vitamin', 'suppl', 'supplement'];
export const LABEL_WORDS = ['stage', 'stages', 'grade', 'grades', 'class', 'group', 'part', 'study', 'trial', 'no', 'factor'];
const NAME_WORD_SET = new Set(NAME_WORDS);
const LABEL_WORD_SET = new Set(LABEL_WORDS);
// The nouns that a count of people, animals or samples is followed by, and the units that a dose or a
// level is followed by ("vitamin 50 mg", "supplement 40 mg", "2000 mg"). A figure before one of these
// is a result, never a name.
const COUNT_NOUNS = new Set(['patients', 'subjects', 'participants', 'people', 'persons', 'individuals', 'volunteers',
  'cases', 'controls', 'events', 'samples', 'specimens', 'pts', 'mice', 'rats', 'animals', 'children', 'infants',
  'adolescents', 'adults', 'men', 'women', 'boys', 'girls', 'neonates', 'pairs', 'episodes',
  'mg', 'g', 'kg', 'ug', 'µg', 'μg', 'mcg', 'pg', 'ng', 'ml', 'l', 'mmol', 'nmol', 'µmol', 'μmol', 'mol', 'iu', 'cfu',
  'unit', 'units', 'mm', 'cm', 'mmhg', 'kcal', 'cells', 'copies', 'bacteria', 'species']);
// A ratio unit written with a slash ("µg/g", "pg/mL", "ng/mL", "nmol/L", "mg/dL", "kcal/day") follows a
// result figure whatever its letters are, so the list above need not hold every one.
const UNIT_RATIO = /^\s?[\p{L}µμ]{1,8}\/\p{L}/u;
// A figure that is only a year ("Study 2019 in IBD", "guidelines 2020") is not a result figure. It is
// one when a count noun or a unit follows ("Cured 2000 patients", "Dose 2000 mg").
const YEAR_FIGURE = /^(?:19|20)\d{2}$/;
// The word at the very end of the text before a figure, with one space between: "in group " gives "group".
const NAME_LEAD = /(\p{L}+)\s$/u;
const NEXT_WORD = /^\s+(\p{L}+)/u;

/**
 * True when the stretch of a line between its first author and its year holds a figure that is
 * not part of a name. In a real reference that stretch is the rest of the authors, the title and
 * the journal name. A title can carry "type 2" or "COVID-19", but a figure such as "40 patients"
 * is a result: "Lee K. Cured 40 patients of colitis. Gut 2019;45:12-18" is a sentence between an
 * author and a journal, not a reference, and its figure must be checked. Fail closed: a title
 * with a bare count ("Outcomes in 12 patients") now reads as content, and a false failure is the
 * cheaper error. A claim with no figure in it ("Butyrate cured colitis.") cannot be told from a
 * title, and is still read as a reference.
 */
function hasClaimFigure(slot) {
  const text = String(slot).replace(BRACKET_YEAR, ' ');
  if (GLUED_RESULT.test(text)) return true;
  for (const m of text.matchAll(CLAIM_NUMBER)) {
    if (YEAR_FIGURE.test(m[0]) && !followedByCount(text, m)) continue;
    if (!isNameLabel(text, m)) return true;
  }
  return false;
}

// The word after the figure `m` (a match in `text`), in lower case, or '' when none follows at once.
function nextWordOf(text, m) {
  const next = NEXT_WORD.exec(text.slice(m.index + m[0].length, m.index + m[0].length + 30));
  return next ? next[1].toLowerCase() : '';
}

function isCountWord(word) {
  return word !== '' && COUNT_NOUNS.has(word);
}

// True when the figure `m` is followed by a count noun, a unit, or a ratio unit ("2000 patients",
// "2000 mg", "2000 µg/g"): then it is a result, even when its value looks like a year.
function followedByCount(text, m) {
  if (isCountWord(nextWordOf(text, m))) return true;
  return UNIT_RATIO.test(text.slice(m.index + m[0].length, m.index + m[0].length + 14));
}

// True when the figure `m` (a CLAIM_NUMBER match in `text`) is a name label such as "type 2": a whole
// number after a lead word, short enough for that word, and not followed by a count noun. The rules
// and their trade-off are written above NAME_LEAD.
function isNameLabel(text, m) {
  const lead = NAME_LEAD.exec(text.slice(Math.max(0, m.index - 24), m.index));
  if (!lead) return false;
  const word = lead[1].toLowerCase();
  const maxDigits = NAME_WORD_SET.has(word) ? 2 : LABEL_WORD_SET.has(word) ? 1 : 0;
  if (maxDigits === 0 || m[0].length > maxDigits || !/^\d+$/.test(m[0])) return false;
  return !followedByCount(text, m);
}

// Identifiers that can follow a citation. They are removed before the tail words are counted.
const TAIL_IDS = /https?:\/\/\S{1,300}|\bdoi:?\s{0,2}\S{1,200}|\b10\.\d{4,9}\/\S{1,200}|\bpm(?:c)?id:?\s{0,2}\S{1,20}/gi;
const HAS_ID = /\b10\.\d{4,9}\/\S|\bpmid:?\s{0,2}\d|pubmed\.ncbi\.nlm\.nih\.gov\/\d/i;

/**
 * True when the WHOLE line is a journal citation, not a sentence that only holds one.
 * "A trial (Nutrients 2023;15(6):1476) found calprotectin fell by 77% in 40 patients." has the
 * citation shape, but it is a sentence, so it is content and must be checked. A line is a
 * reference only when ALL of these are true:
 *  - it has the year, volume and pages shape, and that shape is not inside brackets;
 *  - it BEGINS with an author the way a reference does ("Banaszak M,");
 *  - nothing but an identifier (DOI, PMID, link) and a few fixed words ("Epub 2023 Mar 4")
 *    comes after the pages;
 *  - it has no percent sign.
 * When in doubt the answer is false: a line that is checked by mistake can only give a false
 * failure, and a line that is skipped by mistake can hide a false claim. What stays possible:
 * the title inside a real reference can say anything, and it is not checked.
 */
export function isCitationLine(line) {
  const raw = String(line || '');
  if (raw.length > MAX_CITATION_LINE + 600) return false;
  const link = WHOLE_LINK.exec(raw);
  const s = link ? link[1] : raw;
  if (s.length > MAX_CITATION_LINE || s.includes('%')) return false;
  const m = VOLUME_ISSUE.exec(s) || VOLUME_BARE.exec(s) || VOLUME_MDPI.exec(s);
  if (!m) return false;
  const head = s.slice(0, m.index);
  if (count(head, '(') > count(head, ')') || count(head, '[') > count(head, ']')) return false;
  const author = AUTHOR.exec(head);
  if (!author) return false;
  // Everything between the first author and the year is authors, title and journal. A claim
  // figure there means the line is a sentence that merely opens like a reference. The author
  // match itself may have taken a figure as part of its lead ("40 in IBD. Gut 2019;45:12-18" reads
  // "40 in IBD." as the author), so the lead is tested too, after the list marker ("1.", "[3]")
  // and the number of a label ("Reference 12:") are taken off. Those two are not figures.
  const lead = author[0].replace(LIST_MARKER, '').replace(LABEL_NUMBER, '$1');
  if (hasClaimFigure(lead + head.slice(author[0].length))) return false;
  const tail =s.slice(m.index + m[0].length).replace(TAIL_IDS, ' ');
  const words = tail.match(/[A-Za-z]{3,}/g) || [];
  return words.every(w => TAIL_WORDS.has(w.toLowerCase()));
}

// Inside a reference section only: a short line that holds a DOI, a PMID or a PubMed link.
function isIdentifierLine(line) {
  const s = String(line || '');
  if (s.length > MAX_CITATION_LINE || !HAS_ID.test(s)) return false;
  return s.split(/\s+/).length <= MAX_ID_LINE_WORDS;
}

export function isMarkdownHeading(line) {
  return /^\s{0,3}#{1,6}\s/.test(line);
}

// The line without its leading markdown heading mark: "### Smith J. Gut. 2019;45:12-18" gives
// "Smith J. Gut. 2019;45:12-18". Used only to ask whether a heading's text is itself a citation.
function stripHeadingMark(line) {
  return String(line).replace(/^\s{0,3}#{1,6}\s+/, '');
}

// True when a heading's text (heading mark already removed) is a citation and nothing else.
// A reference line is skipped by the claims check, and only its percentages, ratios and p-values
// are number-checked. So a heading may become one only when it cannot carry a claim: it must be
// a citation by shape (isCitationLine), it must open with an author LIST (two or more authors,
// "Surname INITIALS, Surname INITIALS"), and it must have at most one sentence break before the
// year. "### Smith J. Drug X cured 3000 patients. Gut. 2019;45:12-18" has one author and two
// breaks, so it stays a heading and is checked.
function isHeadingCitation(text) {
  const t = String(text);
  if (!isCitationLine(t)) return false;
  if (!/^[^,.]{2,40} [A-Z]{1,3}, [^,.]{2,40} [A-Z]{1,3}[,.]/.test(t)) return false;
  const breaks = (t.match(/\.\s+[A-Z]/g) || []).length;
  if (breaks > 1 || t.split(/\s+/).length > 45) return false;
  // What stands between the author list and the year must read as a journal name: no digit and at
  // most 8 words. "Journal of Dietary Supplements" passes. "97 of 100 cured. Gut" and "Drug X cured
  // 3000 of 3000 patients with no adverse events Gut" do not, so a figure there stays checked.
  const yearAt = t.search(/\b(?:19|20)\d\d\b/);
  const beforeYear = yearAt < 0 ? t : t.slice(0, yearAt);
  const slot = beforeYear.replace(/^(?:[^,.]{2,40} [A-Z]{1,3}[,.]\s+)+/, '');
  return !/\d/.test(slot) && slot.split(/\s+/).filter(Boolean).length <= 8;
}

// A line that is only bold text: "**Conclusion**", "__Methods:__".
function isBoldHeading(line) {
  return /^\s{0,3}(?:\*\*|__)[^*_\n]{1,80}(?:\*\*|__)\s{0,3}:?\s{0,3}$/.test(line);
}

// A short plain line with no sentence punctuation ("Conclusion", "Study design"), after a blank line.
function isPlainHeading(line, prevBlank) {
  if (!prevBlank) return false;
  const t = line.trim();
  if (t.length === 0 || t.length > 60) return false;
  if (!/^[A-Za-z][A-Za-z &/'-]{0,58}:?$/.test(t)) return false;
  return t.split(/\s+/).length <= 8;
}

export function isHeadingLine(line, prevBlank = true) {
  return isMarkdownHeading(line) || isBoldHeading(line) || isPlainHeading(line, prevBlank);
}

export function isReferenceHeading(line) {
  const t = line.replace(/[#*_:>\s]+/g, ' ').trim().toLowerCase();
  return t === 'reference' || t === 'references' || t === 'citation' || t === 'source' || t === 'full reference';
}

/**
 * Classify every line of a body (at most MAX_LINES lines, each cut to MAX_LINE characters).
 * @returns {Array<{ text: string, kind: 'blank'|'heading'|'reference'|'content', via?: 'section'|'shape' }>}
 */
export function classifyLines(body) {
  const all = String(body || '').split('\n');
  const lines = all.slice(0, MAX_LINES);
  const out = [];
  // `truncated` is true when text was dropped (too many lines, or a line cut to MAX_LINE), so a
  // caller that must see ALL of the text can refuse to pass instead of judging a part.
  out.truncated = all.length > MAX_LINES;
  let inSection = false;
  let prevBlank = true;
  for (const raw of lines) {
    if (raw.length > MAX_LINE) out.truncated = true;
    const text = raw.slice(0, MAX_LINE);
    const blank = !text.trim();
    if (!blank && isReferenceHeading(text)) {
      inSection = true;
      out.push({ text, kind: 'heading' });
      prevBlank = false;
      continue;
    }
    // The section ends at the next heading: a "#" heading, a bold line or a short plain line.
    if (inSection && !blank && isHeadingLine(text, prevBlank)) inSection = false;
    if (blank) {
      out.push({ text, kind: 'blank' });
    } else if (inSection && (isCitationLine(text) || isIdentifierLine(text) || isSectionReference(text))) {
      // Being under a "References" or "Source" heading is not enough: the line must itself look
      // like a reference. A claim paragraph placed under such a heading is content, and is checked.
      out.push({ text, kind: 'reference', via: 'section' });
    } else if ((isMarkdownHeading(text) || isBoldHeading(text)) && !isHeadingCitation(stripHeadingMark(text))) {
      // A plain short line is NOT a heading here: it could be a one-line paragraph that holds a
      // claim. Plain headings only end a reference section (above).
      // A heading whose text is itself a citation (the model writes the prompt's "article subheader"
      // as "### Authors. Journal. 2025;22(4):511-524.") is a reference line, not a heading: it falls
      // through to the shape test below. The test is stricter than isCitationLine, because a
      // reference line is not read for claims or plain numbers (see isHeadingCitation).
      out.push({ text, kind: 'heading' });
    } else if (isCitationLine(stripHeadingMark(text))) {
      // Reached by a plain line, or by a heading that isHeadingCitation accepted above.
      out.push({ text, kind: 'reference', via: 'shape' });
    } else {
      out.push({ text, kind: 'content' });
    }
    prevBlank = blank;
  }
  joinWrappedReferences(out);
  return out;
}

// A reference that is hard-wrapped over 2 to 4 lines ("Authors. Journal." then "2025;22(4):511-524.
// doi:...") is not a reference on any single line: the first line has no volume and the next has
// no author. Read alone, each line is content, and the volume, issue and pages ("22", "511", "524")
// fail "not in the source". So the lines are joined, and the block is a reference only when the
// joined text passes isCitationLine: an author first, the volume and pages shape, nothing after
// the pages but an identifier and a few fixed words, and no percent sign. A content line that
// merely follows an author-like line cannot pass this, so it stays content and is checked.
const MAX_WRAPPED_LINES = 4;
function joinWrappedReferences(out) {
  // An identifier on a line of its own right after a reference ("doi:10.1080/...") belongs to it.
  // The line must hold nothing but the identifier and the fixed words.
  const isBareId = t => t.length <= MAX_CITATION_LINE && !t.includes('%') && HAS_ID.test(t)
    && (t.replace(TAIL_IDS, ' ').match(/[A-Za-z]{3,}/g) || []).every(w => TAIL_WORDS.has(w.toLowerCase()));
  const mark = j => { out[j] = { text: out[j].text, kind: 'reference', via: 'shape' }; };
  for (let i = 0; i < out.length; i++) {
    const first = out[i];
    if (first.kind === 'content' && first.text.length <= MAX_CITATION_LINE && AUTHOR.test(first.text)) {
      let joined = first.text.trim();
      for (let k = i + 1; k < out.length && k < i + MAX_WRAPPED_LINES; k++) {
        if (out[k].kind !== 'content') break;
        joined += ' ' + out[k].text.trim();
        if (joined.length > MAX_CITATION_LINE) break;
        if (isCitationLine(joined)) {
          for (let j = i; j <= k; j++) mark(j);
          i = k;
          break;
        }
      }
    }
    // The line after a reference (found now or before) may be only its identifier.
    if (out[i].kind === 'reference' && i + 1 < out.length && out[i + 1].kind === 'content' && isBareId(out[i + 1].text)) {
      mark(i + 1);
    }
  }
}
