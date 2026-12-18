import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlRewrite, parseCorrectorAnswer, buildReferenceLine } from './correct.js';
import { checkableSentences } from './sentences.js';
import { makeContains } from './quotes.js';
import { indexSource } from './numbers.js';

// Short invented sentences only. The control context is built the same way correctArticle builds it:
// a substring test over the source text and the number index of the same text.

const SRC = [
  'ABSTRACT:',
  'Calprotectin fell by 35 percent in the active arm.',
  'The trial enrolled 1,200 patients.',
  'Remission was 0.5 of cases.',
  'Relapse fell by 50% in controls.',
  'Of 12 patients, 6 responded.',
  'Stable outcome data were recorded.',
  'Adverse events were mild.',
  'The findings of the trial were mild.',
].join('\n');
const CTX = { inSource: makeContains(SRC), sourceIdx: indexSource(SRC) };

const ORIGINAL_ROSE = 'Calprotectin rose by 35 percent in the active arm.';
const QUOTE_FELL = 'Calprotectin fell by 35 percent in the active arm';
const QUOTE_MILD = 'Adverse events were mild';

// A rewrite entry checked against the source. `original` defaults to a sentence that holds no markup.
const rw = (text, quote, original = ORIGINAL_ROSE, ctx = CTX) => controlRewrite({ action: 'rewrite', text, quote }, original, ctx);

// ── controlRewrite: numbers ───────────────────────────────────────────────

test('DECISION: a rewrite that negates its real quote passes the deterministic controls (only the full re-check can catch it)', () => {
  const r = rw('Calprotectin did not fall by 35 percent in the active arm.', QUOTE_FELL);
  assert.equal(r.ok, true);
});

test('a rewrite that writes a figure as a word ("ninety percent") is refused when the source holds no such figure', () => {
  const r = rw('Calprotectin fell by ninety percent in the active arm.', QUOTE_FELL);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

test('a rewrite that writes a source number without its comma (1200 for 1,200) is refused: each figure must be in the quote as written', () => {
  const r = rw('The trial enrolled 1200 patients.', 'The trial enrolled 1,200 patients', 'The trial enrolled 1,100 patients.');
  assert.equal(r.ok, false);
  assert.match(r.why, /figure the quote does not hold/);
});

test('a real figure from another part of the source does not back a rewrite: it must be in the quote itself', () => {
  // 12 and 6 are in the source ("Of 12 patients, 6 responded."), but not in this quote.
  const r = rw('Calprotectin fell by 35 percent in 12 patients.', QUOTE_FELL);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

test('a rewrite that keeps a real figure but attaches it to another outcome is refused: too few shared words', () => {
  const r = rw('Remission occurred in 35 percent of cases.', 'Calprotectin fell by 35 percent');
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
  assert.match(r.why, /share too few words/);
});

test('an identifier with another digit ("B6" for "B12") is refused', () => {
  const src = 'Vitamin B12 levels were stable in the active arm.';
  const ctx = { inSource: makeContains(src), sourceIdx: indexSource(src) };
  const r = rw('Vitamin B6 levels were stable in the active arm.', 'Vitamin B12 levels were stable in the active arm', 'Vitamin B12 levels rose in the active arm.', ctx);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

test('a Roman numeral that the quote does not hold ("Phase III" for "Phase II") is refused, and the same numeral is accepted', () => {
  const src = 'Phase II results were stable in the active arm.';
  const ctx = { inSource: makeContains(src), sourceIdx: indexSource(src) };
  const quote = 'Phase II results were stable in the active arm';
  const original = 'Phase II results rose in the active arm today.';
  assert.equal(rw('Phase III results were stable in the active arm.', quote, original, ctx).ok, false);
  const same = rw('Phase II results were stable in the arm.', quote, original, ctx);
  assert.equal(same.ok, true, `refused: ${same.why}`);
});

test('a one-letter Roman numeral that the quote does not hold ("Phase I" for "Phase II") is refused, and the same one is accepted', () => {
  const src = 'Phase II results were stable in the active arm. Phase I results were stable in the control arm.';
  const ctx = { inSource: makeContains(src), sourceIdx: indexSource(src) };
  const original = 'Phase II results rose in the active arm today.';
  assert.equal(rw('Phase I results were stable in the active arm.', 'Phase II results were stable in the active arm', original, ctx).ok, false);
  const same = rw('Phase I results were stable in the arm.', 'Phase I results were stable in the control arm', original, ctx);
  assert.equal(same.ok, true, `refused: ${same.why}`);
});

test('a numeral that is not a plain digit (a fraction glyph, a superscript, a full-width digit) is refused', () => {
  for (const cp of [0xbd, 0xb2, 0xff13]) {
    const r = rw(`Calprotectin fell by ${String.fromCodePoint(cp)} in the active arm.`, QUOTE_FELL);
    assert.equal(r.ok, false, `accepted code point ${cp.toString(16)}`);
  }
});

test('a rewrite that writes a decimal without its zero (.5 for 0.5) is accepted', () => {
  const r = rw('Remission was .5 of cases.', 'Remission was 0.5 of cases', 'Remission was 0.4 of cases.');
  assert.equal(r.ok, true);
});

test('a rewrite that puts a space before the percent sign (50 % for 50%) is accepted', () => {
  const r = rw('Relapse fell by 50 % in controls.', 'Relapse fell by 50% in controls', 'Relapse rose by 40% in controls.');
  assert.equal(r.ok, true);
});

test('a rewrite that drops a digit from a decimal (5 for 0.5) is refused', () => {
  const r = rw('Remission was 5 of cases.', 'Remission was 0.5 of cases', 'Remission was 0.4 of cases.');
  assert.equal(r.ok, false);
});

test('a percentage that the source never states (50% built from 6 of 12) is refused', () => {
  const r = rw('50% of patients responded.', 'Of 12 patients, 6 responded', 'Most patients responded.');
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

test('a sum that the source never states (18 from 12 and 6) is refused', () => {
  const r = rw('18 patients responded.', 'Of 12 patients, 6 responded', 'Some patients responded.');
  assert.equal(r.ok, false);
});

test('a year that the source does not hold is refused', () => {
  const r = rw('Calprotectin fell by 35 percent in 2019.', QUOTE_FELL);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

// ── controlRewrite: length ────────────────────────────────────────────────

test('a rewrite of exactly the limit is accepted (220 characters for a 200 character original)', () => {
  const text = 'Adverse events were mild ' + 'z'.repeat(195);
  assert.equal(text.length, 220);
  assert.equal(rw(text, QUOTE_MILD, 'x'.repeat(200)).ok, true);
});

test('a rewrite one character over the limit is refused (221 characters for a 200 character original)', () => {
  const text = 'Adverse events were mild ' + 'z'.repeat(196);
  assert.equal(text.length, 221);
  assert.equal(rw(text, QUOTE_MILD, 'x'.repeat(200)).ok, false);
});

test('a rewrite one character over the minimum room is refused (81 characters for a 60 character original)', () => {
  const text = 'Adverse events were mild ' + 'z'.repeat(56);
  assert.equal(text.length, 81);
  assert.equal(rw(text, QUOTE_MILD, 'x'.repeat(60)).ok, false);
});

// ── controlRewrite: markup, lines and links ───────────────────────────────

test('a rewrite with a line feed is refused', () => {
  assert.equal(rw('Adverse events were mild.\nSee the table.', QUOTE_MILD).ok, false);
});

test('a rewrite with a carriage return is refused', () => {
  assert.equal(rw('Adverse events were mild.\r', QUOTE_MILD).ok, false);
});

test('a rewrite with a tab is refused', () => {
  assert.equal(rw('Adverse\tevents were mild.', QUOTE_MILD).ok, false);
});

test('a rewrite with a markdown link is refused', () => {
  assert.equal(rw('Adverse events were [mild](notes.html).', QUOTE_MILD).ok, false);
});

test('a rewrite with an HTML tag is refused', () => {
  assert.equal(rw('Adverse events were <em>mild</em>.', QUOTE_MILD).ok, false);
});

test('a rewrite with a full web address is refused', () => {
  assert.equal(rw('Adverse events were mild, see https://example.org/study.', QUOTE_MILD).ok, false);
});

test('a rewrite with a bare domain name is refused (no scheme, but still a link)', () => {
  const r = rw('Adverse events were mild, see example.org for details.', QUOTE_MILD);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

test('DECISION: a rewrite with a second sentence is refused (the splitter must read it as exactly one sentence)', () => {
  const r = rw('Adverse events were mild. The findings of the trial were mild.', QUOTE_MILD);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
  assert.match(r.why, /one sentence/);
});

test('a plain one-sentence rewrite is still accepted (control for the splitter rule)', () => {
  assert.equal(rw('Adverse events were mild.', QUOTE_MILD).ok, true);
});

test('a rewrite with an e-mail address is refused', () => {
  assert.equal(rw('Adverse events were mild, write to lee@clinic for details.', QUOTE_MILD).ok, false);
});

test('a rewrite that writes a number word is accepted when the quote holds the same word', () => {
  const src = `${SRC}\nRelapse fell by ninety percent in controls.`;
  const ctx = { inSource: makeContains(src), sourceIdx: indexSource(src) };
  const r = rw('Relapse fell by ninety percent in controls.', 'Relapse fell by ninety percent in controls', 'Relapse fell a lot in controls.', ctx);
  assert.equal(r.ok, true, `refused: ${r.why}`);
});

test('a rewrite with a year is accepted when the quote holds the same year', () => {
  const src = `${SRC}\nCalprotectin fell by 35 percent in 2019.`;
  const ctx = { inSource: makeContains(src), sourceIdx: indexSource(src) };
  const r = rw('Calprotectin fell by 35 percent in 2019.', 'Calprotectin fell by 35 percent in 2019', ORIGINAL_ROSE, ctx);
  assert.equal(r.ok, true, `refused: ${r.why}`);
});

test('a source number written without its comma is not mistaken for a year (1200 for 1,200 is refused as a figure, not as a year)', () => {
  const r = rw('The trial enrolled 1200 patients.', 'The trial enrolled 1,200 patients', 'The trial enrolled 1,100 patients.');
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.why, /year/);
});

// ── controlRewrite: a rewrite that hides itself from the re-check ─────────

// A journal-shaped line with the numbers the source holds. Each number is in the quote.
const SRC_WITH_CITATION_NUMBERS = `${SRC}\nScores were 15 and 6 in 1476 patients in 2024.`;
const CTX_CITATION = { inSource: makeContains(SRC_WITH_CITATION_NUMBERS), sourceIdx: indexSource(SRC_WITH_CITATION_NUMBERS) };
const CITATION_SHAPED = 'Lee K, Park J. Adverse events were mild. Gut 2024;15(6):1476.';
// The quote holds every number and the year of the citation shape, so only the splitter rule can refuse it.
const CITATION_QUOTE = 'Scores were 15 and 6 in 1476 patients in 2024';

test('the sentence splitter does not read a journal-shaped line, so a rewrite in that shape is never re-checked', () => {
  const body = `${ORIGINAL_ROSE}\n\n${CITATION_SHAPED}\n\nAdverse events were mild.`;
  const read = checkableSentences(body).sentences.map(s => s.text);
  assert.equal(read.includes(CITATION_SHAPED), false);
  assert.equal(read.length, 2);
});

test('a rewrite shaped like a journal citation (it would be skipped by the re-check) is refused', () => {
  const r = rw(CITATION_SHAPED, CITATION_QUOTE, ORIGINAL_ROSE, CTX_CITATION);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

test('a rewrite that starts as a bold label ("**Key findings**") is refused: the re-check skips label headings', () => {
  const r = rw('**Key findings**', 'The findings of the trial were mild', ORIGINAL_ROSE);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

test('a rewrite that starts with a markdown heading mark is refused', () => {
  assert.equal(rw('## Calprotectin fell by 35 percent', QUOTE_FELL).ok, false);
});

test('a rewrite that starts with a list number is refused', () => {
  assert.equal(rw('1. Adverse events were mild.', QUOTE_MILD).ok, false);
});

test('a rewrite that starts with a blockquote mark is refused', () => {
  assert.equal(rw('> Adverse events were mild.', QUOTE_MILD).ok, false);
});

test('a paragraph sentence rewritten as a table row is refused', () => {
  assert.equal(rw('| Calprotectin | 35% |', QUOTE_FELL).ok, false);
});

// ── controlRewrite: empty text, unchanged text, quotes ────────────────────

test('an empty rewrite is refused', () => {
  assert.equal(rw('', QUOTE_MILD).ok, false);
});

test('a whitespace-only rewrite is refused', () => {
  assert.equal(rw('   ', QUOTE_MILD).ok, false);
});

test('a no-break-space-only rewrite is refused', () => {
  assert.equal(rw(String.fromCharCode(0xa0), QUOTE_MILD).ok, false);
});

test('a rewrite equal to the original sentence is refused', () => {
  assert.equal(rw(ORIGINAL_ROSE, QUOTE_FELL).ok, false);
});

test('a quote of 7 characters is refused (below the 12 character minimum)', () => {
  assert.equal(rw('Adverse events were mild.', 'outcome').ok, false);
});

test('a quote of exactly 12 characters is accepted', () => {
  const r = rw('The outcome data were kept.', 'outcome data', 'Outcome data were recorded in detail.');
  assert.equal(r.ok, true, `refused: ${r.why}`);
});

test('a quote whose case differs from the source is refused (the quote must be character for character)', () => {
  assert.equal(rw('Adverse events were mild.', 'adverse events were mild').ok, false);
});

test('a quote that is not in the source is refused', () => {
  assert.equal(rw('Adverse events were mild.', 'Adverse events were severe').ok, false);
});

test('DECISION: a rewrite whose quote is only weakly related to it (shares no words) is refused in the correction loop', () => {
  const r = rw('Calprotectin cured colitis.', QUOTE_MILD);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
  assert.match(r.why, /weakly/);
});

// ── parseCorrectorAnswer ──────────────────────────────────────────────────

test('an index sent as a string ("2") is refused', () => {
  assert.equal(parseCorrectorAnswer('{"c":[{"i":"2","action":"remove"}]}', [2]).ok, false);
});

test('a negative index is refused', () => {
  assert.equal(parseCorrectorAnswer('{"c":[{"i":-1,"action":"remove"},{"i":2,"action":"remove"}]}', [2]).ok, false);
});

test('index 0 is refused when the title did not fail', () => {
  assert.equal(parseCorrectorAnswer('{"c":[{"i":0,"action":"remove"},{"i":2,"action":"remove"}]}', [2]).ok, false);
});

test('index 0 is accepted when the title failed', () => {
  const r = parseCorrectorAnswer('{"c":[{"i":0,"action":"rewrite","text":"A","quote":""},{"i":2,"action":"remove"}]}', [0, 2]);
  assert.equal(r.ok, true);
  assert.equal(r.entries.get(0).action, 'rewrite');
});

test('an action in capitals ("Remove") is refused', () => {
  assert.equal(parseCorrectorAnswer('{"c":[{"i":2,"action":"Remove"}]}', [2]).ok, false);
});

test('an action in capitals ("REWRITE") is refused', () => {
  assert.equal(parseCorrectorAnswer('{"c":[{"i":2,"action":"REWRITE","text":"A","quote":"B"}]}', [2]).ok, false);
});

test('a correction with no action is refused', () => {
  assert.equal(parseCorrectorAnswer('{"c":[{"i":2}]}', [2]).ok, false);
});

test('DECISION: an extra field on a correction is ignored', () => {
  const r = parseCorrectorAnswer('{"c":[{"i":2,"action":"remove","before":"Some other sentence."}]}', [2]);
  assert.equal(r.ok, true);
  assert.equal(r.entries.get(2).action, 'remove');
});

test('a top-level JSON array is refused', () => {
  assert.equal(parseCorrectorAnswer('[{"i":2,"action":"remove"}]', [2]).ok, false);
});

test('a JSON array wrapped around the answer object is refused', () => {
  const r = parseCorrectorAnswer('[{"c":[{"i":2,"action":"remove"}]}]', [2]);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(r)}`);
});

test('DECISION: prose before and after the JSON object is tolerated', () => {
  const r = parseCorrectorAnswer('Here is the answer: {"c":[{"i":2,"action":"remove"}]} Thank you.', [2]);
  assert.equal(r.ok, true);
});

test('DECISION: a brace in the prose before the JSON makes the answer unreadable, and the round is refused', () => {
  const r = parseCorrectorAnswer('Use {x} for rules. {"c":[{"i":2,"action":"remove"}]}', [2]);
  assert.equal(r.ok, false);
});

test('a list entry that is not an object is refused', () => {
  assert.equal(parseCorrectorAnswer('{"c":["remove"]}', [2]).ok, false);
});

test('an empty answer and a whitespace answer are refused', () => {
  assert.equal(parseCorrectorAnswer('', [2]).ok, false);
  assert.equal(parseCorrectorAnswer('   ', [2]).ok, false);
});

test('a huge text and a huge quote are cut to 1000 and 800 characters', () => {
  const answer = JSON.stringify({ c: [{ i: 2, action: 'rewrite', text: 'a'.repeat(5000), quote: 'b'.repeat(5000) }] });
  const r = parseCorrectorAnswer(answer, [2]);
  assert.equal(r.ok, true);
  assert.equal(r.entries.get(2).text.length, 1000);
  assert.equal(r.entries.get(2).quote.length, 800);
});

test('null text and null quote are read as empty', () => {
  const r = parseCorrectorAnswer('{"c":[{"i":2,"action":"remove","text":null,"quote":null}]}', [2]);
  assert.equal(r.ok, true);
  assert.equal(r.entries.get(2).text, '');
  assert.equal(r.entries.get(2).quote, '');
});

// ── buildReferenceLine ────────────────────────────────────────────────────

const L_STROKE = String.fromCharCode(0x141);
const COMBINING_DIAERESIS = String.fromCharCode(0x308);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PACKET_OK = {
  kind: 'pubmed', pmid: '98765', doi: null, year: '2024',
  citation: [
    'Title: Calprotectin in a trial', 'Authors: Karlowicz K, Smith J, Lee A', 'Journal: Journal of Test Medicine',
    'Year: 2024', 'Volume: 15', 'Issue: 6', 'Pages: 1476-1485', 'PMID: 98765',
  ].join('\n'),
};
const REFERENCE_OK = 'Karlowicz K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';

test('a packet with no citation record gives null', () => {
  assert.equal(buildReferenceLine({ kind: 'pubmed', year: '2024' }), null);
});

test('a source year that is not four digits gives null, even when the citation holds a good year', () => {
  assert.equal(buildReferenceLine({ ...PACKET_OK, year: '19' }), null);
});

test('a non-ASCII first author (Ł) is kept as the same code point', () => {
  const packet = { ...PACKET_OK, citation: PACKET_OK.citation.replace('Karlowicz K', `${L_STROKE}uczak K`) };
  assert.equal(buildReferenceLine(packet), `${L_STROKE}uczak K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.`);
});

test('a combining accent in an author name is kept unchanged', () => {
  const name = `Mu${COMBINING_DIAERESIS}ller K`;
  const packet = { ...PACKET_OK, citation: PACKET_OK.citation.replace('Karlowicz K', name) };
  assert.equal(buildReferenceLine(packet), REFERENCE_OK.replace('Karlowicz K', name));
});

test('a title with a line separator is joined with one plain space', () => {
  const packet = { ...PACKET_OK, citation: PACKET_OK.citation.replace('Calprotectin in a trial', `Calprotectin${LINE_SEPARATOR}in a trial`) };
  assert.equal(buildReferenceLine(packet), REFERENCE_OK);
});

test('a title with markdown or HTML is not copied into the reference as markup', () => {
  const packet = { ...PACKET_OK, citation: PACKET_OK.citation.replace('Calprotectin in a trial', 'Calprotectin **fell** [in](https://x.example) <i>a</i> trial') };
  const line = buildReferenceLine(packet);
  assert.equal(line === null || (!line.includes('**') && !line.includes('](') && !line.includes('<i>')), true, `markup copied: ${line}`);
});

test('a control character in the journal name gives null', () => {
  const packet = { ...PACKET_OK, citation: PACKET_OK.citation.replace('Journal of Test Medicine', `Journal of${String.fromCharCode(1)} Test Medicine`) };
  assert.equal(buildReferenceLine(packet), null);
});

test('a reference line longer than 700 characters gives null', () => {
  const packet = { ...PACKET_OK, citation: PACKET_OK.citation.replace('Calprotectin in a trial', 'word '.repeat(150)) };
  assert.equal(buildReferenceLine(packet), null);
});

test('a DOI that is not a DOI is left out of the reference line', () => {
  assert.equal(buildReferenceLine({ ...PACKET_OK, doi: 'not a doi' }), REFERENCE_OK);
});

test('a valid DOI is written into the reference line', () => {
  assert.equal(buildReferenceLine({ ...PACKET_OK, doi: '10.1234/abc.56' }), `${REFERENCE_OK} doi:10.1234/abc.56`);
});

test('a title that is only markup gives null (no reference line)', () => {
  const packet = { ...PACKET_OK, citation: PACKET_OK.citation.replace('Calprotectin in a trial', '**<b></b>**') };
  assert.equal(buildReferenceLine(packet), null);
});

test('the markup in a title is removed and the words stay', () => {
  const packet = { ...PACKET_OK, citation: PACKET_OK.citation.replace('Calprotectin in a trial', 'Calprotectin **fell** [in](https://x.example) <i>a</i> trial') };
  assert.equal(buildReferenceLine(packet), REFERENCE_OK.replace('Calprotectin in a trial', 'Calprotectin fell in a trial'));
});

// The record can be forged by a pasted source, and the re-check does not read a reference line.
// Each field is held to an allow-list: a field with any other character gives no line at all.

const withField = (from, to) => ({ ...PACKET_OK, citation: PACKET_OK.citation.replace(from, to) });

test('an author field that holds an HTML tag gives null', () => {
  assert.equal(buildReferenceLine(withField('Karlowicz K, Smith J, Lee A', 'Smith J, <img src=x onerror=alert(1)>')), null);
});

test('an author field that holds a markdown link, a URL or a digit gives null', () => {
  for (const bad of ['Smith J, [Lee A](https://x.example)', 'Smith J, https://x.example', 'Smith J, Lee A 2']) {
    assert.equal(buildReferenceLine(withField('Karlowicz K, Smith J, Lee A', bad)), null, bad);
  }
});

test('a journal field that holds a tag, a link, a slash or a semicolon gives null', () => {
  for (const bad of ['Gut <b>x</b>', 'Gut [x](y)', 'Gut https://x.example', 'Gut; see x', 'Gut *best*']) {
    assert.equal(buildReferenceLine(withField('Journal of Test Medicine', bad)), null, bad);
  }
});

test('a volume, issue or pages field with other characters gives null', () => {
  assert.equal(buildReferenceLine(withField('Volume: 15', 'Volume: 15<b>')), null);
  assert.equal(buildReferenceLine(withField('Issue: 6', 'Issue: 6 (see x.example)')), null);
  assert.equal(buildReferenceLine(withField('Pages: 1476-1485', 'Pages: 1476-1485 [x](y)')), null);
});

test('a title that holds a bare URL, a domain name, an e-mail address or an ampersand entity gives null', () => {
  for (const bad of ['Calprotectin at www.x.example in a trial', 'Calprotectin at x.example in a trial', 'Calprotectin by a@b.example in a trial', 'Calprotectin &lt;b&gt; in a trial']) {
    assert.equal(buildReferenceLine(withField('Calprotectin in a trial', bad)), null, bad);
  }
});

test('a hidden format character (a zero-width space, a direction override) in a field gives null', () => {
  for (const cp of [0x200b, 0x202e]) {
    assert.equal(buildReferenceLine(withField('Journal of Test Medicine', `Journal of${String.fromCodePoint(cp)} Test Medicine`)), null, cp.toString(16));
  }
});

test('a real journal name with an ampersand, brackets and a colon is accepted', () => {
  const line = buildReferenceLine(withField('Journal of Test Medicine', 'Alimentary Pharmacology & Therapeutics (Oxford): Part B'));
  assert.equal(line, REFERENCE_OK.replace('Journal of Test Medicine', 'Alimentary Pharmacology & Therapeutics (Oxford): Part B'));
});
