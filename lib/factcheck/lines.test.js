import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLines, volumeRef, isReferenceHeading, isHeadingLine, isMarkdownHeading, MAX_LINES, MAX_LINE } from './lines.js';

// lines.js is the one place that says what a line of an article is. These tests pin its edges.

test('a markdown heading line is a heading, and a hash with no space after it is not', () => {
  assert.equal(classifyLines('## Results')[0].kind, 'heading');
  assert.equal(isMarkdownHeading('#Results'), false);
  assert.equal(classifyLines('#Results')[0].kind, 'content');
});

test('a bold-only line is a heading', () => {
  assert.equal(classifyLines('**Conclusion**')[0].kind, 'heading');
});

test('a plain sentence is content, not a heading', () => {
  assert.equal(classifyLines('Calprotectin fell.')[0].kind, 'content');
});

test('a whole reference line outside any reference section is a reference via shape', () => {
  const line = 'Smith J, Jones A. A trial of butyrate. Gut. 2020;5(1):1-2.';
  assert.deepEqual(
    { kind: classifyLines(line)[0].kind, via: classifyLines(line)[0].via },
    { kind: 'reference', via: 'shape' },
  );
});

test('a sentence that only HOLDS a citation is content, so it is checked', () => {
  const lines = [
    'A trial (Nutrients 2023;15(6):1476) found calprotectin fell by 77% in 40 patients.',
    'One report (Smith J, Nutrients 2023, 15, 1476) says remission was high at week 12.',
    'As reported in Gut. 2020;5(1):1-2, the supplement cured colitis.',
    'Smith J, et al. Gut. 2020;5(1):1-2. The supplement cured colitis in every patient.',
    'Smith J, et al. A trial where 90% improved. Gut. 2020;5(1):1-2.',
    'Gut. 2020;5(1):1-2.',
  ];
  for (const line of lines) assert.equal(classifyLines(line)[0].kind, 'content', line);
});

test('a reference line can end with an identifier and the fixed publication words', () => {
  const lines = [
    'Cristofori F, et al. J Pediatr Gastroenterol Nutr. 2025;81(3):551-561. doi:10.1002/jpn3.70154',
    'Vernia P, et al. Aliment Pharmacol Ther. 1995;9(3):309-313. PMID: 7654893. Epub 1995 Jun 1.',
    'Gasiorowska, A.; Romanowski, M. A trial. J. Clin. Med. 2025, 14, 6. https://doi.org/10.3390/jcm14010006',
    '**Vernia P, Marcheggiano A, Caprilli R. Short-chain fatty acid topical treatment in distal ulcerative colitis. Aliment Pharmacol Ther. 1995;9(3):309-313.**',
  ];
  for (const line of lines) assert.equal(classifyLines(line)[0].kind, 'reference', line);
});

test('a claim paragraph under a Source or References heading is content, and a reference line there is a reference', () => {
  const body = '**Source**\n\nIt fell 88% in the active arm and nobody had side effects.\n\nSmith J, et al. Nutrients. 2023;15(6):1476. doi:10.3390/nu15061476\n\nSee PMID: 12345678 for the paper.';
  assert.deepEqual(classifyLines(body).map(l => l.kind), ['heading', 'blank', 'content', 'blank', 'reference', 'blank', 'reference']);
});

test('a blank line is blank', () => {
  assert.equal(classifyLines('   ')[0].kind, 'blank');
});

test('the reference heading, the lines under it and a blank line are classified in order', () => {
  const kinds = classifyLines('## References\n\nSmith J. A paper. Gut. 2020;5(1):1-2.\n\nJones A. Another. Gut. 2021;6(2):3-4.').map(l => l.kind);
  assert.deepEqual(kinds, ['heading', 'blank', 'reference', 'blank', 'reference']);
});

test('isReferenceHeading accepts the reference, references, citation, source and full reference labels', () => {
  for (const label of ['References', 'REFERENCE', '**References:**', '## References', 'Citation:', 'Source', 'Full reference']) {
    assert.equal(isReferenceHeading(label), true, label);
  }
});

test('isReferenceHeading refuses a longer label that only contains the word', () => {
  assert.equal(isReferenceHeading('Reference list'), false);
  assert.equal(isReferenceHeading('References and notes'), false);
});

test('a short plain line after a blank line is a heading, and the same line after text is not', () => {
  assert.equal(isHeadingLine('Study design', true), true);
  assert.equal(isHeadingLine('Study design', false), false);
});

test('a plain line of 61 characters is not a heading, however it is placed', () => {
  const line = 'A' + 'b'.repeat(60);
  assert.equal(line.length, 61);
  assert.equal(isHeadingLine(line, true), false);
});

test('volumeRef reads nothing from null or an empty string', () => {
  assert.equal(volumeRef(null), null);
  assert.equal(volumeRef(''), null);
});

test('volumeRef cannot see a citation that starts after the first 20000 characters of a line', () => {
  const line = 'x'.repeat(MAX_LINE) + ' Gut. 2020;5(1):1-2.';
  assert.equal(volumeRef(line), null);
});

test('a body of exactly MAX_LINES lines is not truncated', () => {
  const body = Array.from({ length: MAX_LINES }, () => 'Line.').join('\n');
  const out = classifyLines(body);
  assert.equal(out.length, MAX_LINES);
  assert.equal(out.truncated, false);
});

test('a body of MAX_LINES + 1 lines keeps MAX_LINES lines and is marked truncated', () => {
  const body = Array.from({ length: MAX_LINES + 1 }, () => 'Line.').join('\n');
  const out = classifyLines(body);
  assert.equal(out.length, MAX_LINES);
  assert.equal(out.truncated, true);
});

test('a line of exactly MAX_LINE characters is not truncated', () => {
  const out = classifyLines('a'.repeat(MAX_LINE));
  assert.equal(out.truncated, false);
  assert.equal(out[0].text.length, MAX_LINE);
});

test('a line of MAX_LINE + 1 characters is cut to MAX_LINE and marked truncated', () => {
  const out = classifyLines('a'.repeat(MAX_LINE + 1));
  assert.equal(out.truncated, true);
  assert.equal(out[0].text.length, MAX_LINE);
});

test('an author initial that is not an ASCII letter still makes a reference line', () => {
  // The Polish capital L with stroke, built from its code point so this file holds no special character.
  const L = String.fromCharCode(0x141);
  const line = 'Krokowicz ' + L + ', Kaczmarek BF, Krokowicz P, et al. Prz Gastroenterol. 2022;17(1):28-35.';
  assert.equal(classifyLines(line)[0].kind, 'reference');
});

test('a line that begins with a sentence and ends with a citation is content', () => {
  for (const line of ['The drug cured all patients. Smith J. Gut 2019;45:12', 'The drug cured 97% of patients. Smith J. Gut 2019;45:12']) {
    assert.equal(classifyLines(line)[0].kind, 'content', line);
  }
});

test('reference lines in the PubMed forms are references by shape', () => {
  const lines = [
    'Smith J, Lee K. Gut. 2019 Jan;45(2):12-18.',
    'Banaszak M, et al. Calcium butyrate in children. Nutrients. 2023 Mar 4;15(6):1476.',
    'Smith J, Lee K. A trial. Gut. 2019;45(Suppl 2):12-18.',
    'Smith J, Lee K. A trial. Gut. 2019;45(2):12-18. Review.',
    'Smith J, Lee K. A trial. Gut. 2019;45(2):12-18. Free PMC article. Randomized Controlled Trial.',
    'de Vries J, van der Berg A. A trial. Gut. 2019;45(2):12-18.',
  ];
  for (const line of lines) assert.equal(classifyLines(line)[0].kind, 'reference', line);
});

test('a PubMed tail label does not let a claim through: other words after the pages make the line content', () => {
  assert.equal(classifyLines('Smith J, Lee K. A trial. Gut. 2019;45(2):12-18. Review. It cured colitis.')[0].kind, 'content');
});

test('under a References heading a line that begins with an author and has a year is a reference, whatever its form', () => {
  const NL = String.fromCharCode(10);
  const body = ['## References', '', 'Smith J, Lee K. A book chapter. Oxford University Press; 2019.', '',
    'World Health Organization report on something long and with no author form at all.', '',
    'Smith J found that 90% improved in 2019.'].join(NL);
  assert.deepEqual(classifyLines(body).map(l => l.kind), ['heading', 'blank', 'reference', 'blank', 'content', 'blank', 'content']);
});

test('a long reference list does not use up the sentence limit', () => {
  const NL = String.fromCharCode(10);
  const refs = Array.from({ length: 60 }, (_, k) => 'Smith J, Lee K. Paper ' + (k + 1) + '. Gut. 2019 Jan;45(2):12-18.');
  const kinds = classifyLines(['It works.', '', '## References', '', ...refs].join(NL)).map(l => l.kind);
  assert.equal(kinds.filter(k => k === 'reference').length, 60);
  assert.equal(kinds.filter(k => k === 'content').length, 1);
});

// Production failure: one reference line, written with a label in front, was read as article text.
// Its pages and volume then failed "not in the source", and the line failed "not supported".
const LEIBO = 'Leibovitzh H, Fliss Isakov N, Werner L, Thurm T, Hirsch A, Cohen NA, Maharshak N. Journal of Dietary Supplements. 2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
const LABELS = ['', 'Reference: ', 'Source: ', 'Citation: ', '**Reference:** ', '**Reference**: ', 'Full reference: ',
  'Journal reference: ', 'Ref: ', 'Reference 1: ', 'Citation (APA): ', '- **Reference:** ', '**Source:** ', '- ', '1. ', '[1] ', '> ',
  'Authors: ', '**Authors:** ', 'Author: ', '**Authors**: '];

test('a reference line is a reference with or without a label, list marker or bold in front', () => {
  for (const p of LABELS) {
    const kinds = classifyLines('Intro sentence.' + String.fromCharCode(10, 10) + p + LEIBO).map(l => l.kind);
    assert.equal(kinds[2], 'reference', JSON.stringify(p));
  }
});

test('a labelled reference gives no number failure and no sentence to check', async () => {
  const { checkNumbers } = await import('./numbers.js');
  const { checkableSentences } = await import('./sentences.js');
  const NL = String.fromCharCode(10);
  const body = 'Calprotectin fell by 35 percent.' + NL + NL + 'Reference: ' + LEIBO;
  const packet = { kind: 'pubmed', abstract: 'Calprotectin fell by 35 percent in the active arm.', rawText: null, fullText: null };
  assert.deepEqual(checkNumbers({ title: 'T', body, category: 'clinical-reviews' }, packet).filter(c => c.result === 'fail'), []);
  const s = checkableSentences(body);
  assert.equal(s.sentences.some(x => /Leibovitzh|Dietary Supplements/.test(x.text || x)), false);
});

test('a label does not turn content into a reference: a claim that names a journal is still checked', () => {
  const NL = String.fromCharCode(10);
  const claims = [
    'Source: A trial in Journal of Dietary Supplements 2025;22(4):511-524 found calprotectin fell by 77% in 40 patients.',
    'Reference: Cohen NA found 90% improved. Journal of Dietary Supplements. 2025;22(4):511-524.',
    'Published in: Leibovitzh H, Cohen NA. Journal of Dietary Supplements. 2025;22(4):511-524. It cured all patients.',
    'The drug cured all patients. Reference: ' + LEIBO,
    '[Smith J, Lee K](http://example.com) showed the drug cured all patients. Gut 2019;45:12-18',
    'Authors: Cohen NA found 90% improved. Journal of Dietary Supplements. 2025;22(4):511-524.',
    '**Authors:** Kedia S, Ahuja V. Gut. 2024;22(6):1295-1306. Coconut water cured all patients.',
    'Our authors: Kedia S, Ahuja V. Gut. 2024;22(6):1295-1306.',
  ];
  for (const c of claims) assert.equal(classifyLines('Intro.' + NL + NL + c)[2].kind, 'content', c);
});

test('a markdown heading whose text is a journal citation is a reference via shape, not a heading', () => {
  const line = '### ' + LEIBO;
  assert.deepEqual(
    { kind: classifyLines(line)[0].kind, via: classifyLines(line)[0].via },
    { kind: 'reference', via: 'shape' },
  );
});

test('a markdown heading that holds a claim and a citation shape stays a heading', () => {
  assert.equal(classifyLines('### Smith J, Lee K showed 97% of 500 patients cured. Gut 2019;45:12-18')[0].kind, 'heading');
});

test('a markdown heading that is a citation with a label in front is a reference', () => {
  assert.equal(classifyLines('### Reference: Smith J, Lee K. Gut. 2019;45:12-18')[0].kind, 'reference');
});

// Production failure (coconut water review, December 2026): the citation line under the title had an
// "Authors:" label. Read as text, its volume 22 and pages 1295 and 1306 failed "not in the source",
// the line failed "not supported", and the fixer could never clear them.
const KEDIA_AUTHORS = 'Kedia S, Virmani S, Bajaj A, Markandey M, Singh N, Madan D, Kaushal K, Sahu P, Vuyyuru SK, Kante B, ' +
  'Kumar P, Thomas DM, Mundhra SK, Singh MK, Verma M, Sharma R, Das P, Dash NR, Monga N, Awasthi A, Makharia G, Ahuja V';
const kediaLine = (locator) => '**Authors:** ' + KEDIA_AUTHORS + '. *Clinical Gastroenterology and Hepatology.* ' + locator +
  '. DOI: 10.1016/j.cgh.2024.01.013';
const KEDIA_CITATION = [
  'Title: Coconut Water Induces Clinical Remission in Mild to Moderate Ulcerative Colitis: Double-blind Placebo-controlled Trial.',
  'Authors: ' + KEDIA_AUTHORS,
  'Journal: Clinical gastroenterology and hepatology : the official clinical practice journal of the American Gastroenterological Association',
  'Year: 2024', 'Volume: 22', 'Issue: 6', 'Pages: 1295-1306.e7', 'PMID: 38278200', 'DOI: 10.1016/j.cgh.2024.01.013',
].join(String.fromCharCode(10));
const KEDIA_PACKET = {
  kind: 'pubmed', citation: KEDIA_CITATION, pmid: '38278200', doi: '10.1016/j.cgh.2024.01.013', year: 2024,
  abstract: 'This trial randomized patients in 1:1 ratio to CW + SMT vs placebo + SMT. Four hundred mL of CW was administered for 8 weeks.',
  rawText: null, fullText: null,
};
const kediaBody = (locator) => [
  kediaLine(locator), '', '## Study Design', '',
  'Participants were randomised 1:1 to 400 mL CW plus SMT or placebo plus SMT for 8 weeks.',
].join(String.fromCharCode(10));

test('an "Authors:" citation line under the title is a reference, and its volume and pages are not judged as numbers', async () => {
  const { checkNumbers } = await import('./numbers.js');
  const { checkableSentences } = await import('./sentences.js');
  const body = kediaBody('2024;22(6):1295-1306.e7');
  assert.equal(classifyLines(body)[0].kind, 'reference');
  const fails = checkNumbers({ title: 'T', body, category: 'clinical-reviews' }, KEDIA_PACKET).filter(c => c.result === 'fail');
  assert.deepEqual(fails.map(c => c.detail), []);
  assert.equal(checkableSentences(body).sentences.some(x => /Kedia|Hepatology/.test(x.text || x)), false);
});

test('an "Authors:" citation line is compared with the source record instead', async () => {
  const { checkCitation } = await import('./citation.js');
  const byId = (locator) => Object.fromEntries(
    checkCitation({ title: 'T', body: kediaBody(locator) }, KEDIA_PACKET).filter(c => c.id.startsWith('citation.journal_year')).map(c => [c.id, c.result]));
  assert.deepEqual(byId('2024;22(6):1295-1306.e7'), { 'citation.journal_year': 'pass' });
  // A different volume alone is a note (citation.js: the first author matches, it may be an online date).
  assert.deepEqual(byId('2024;23(6):1295-1306.e7'), { 'citation.journal_year': 'note' });
  // A different year and volume is another paper: it fails.
  assert.deepEqual(byId('2023;23(6):1295-1306.e7'), { 'citation.journal_year': 'fail' });
});

test('a bold line that is itself a journal citation with an author list is a reference', () => {
  assert.equal(classifyLines('**Smith J, Lee K. Gut. 2019;45:12-18**')[0].kind, 'reference');
});

test('a heading with one author, or a sentence between the authors and the journal, stays a heading', () => {
  // Control: a reference line is not read for claims or plain numbers, so a heading may become one
  // only when it is a bare author list plus journal. These keep their number and claim checks.
  assert.equal(classifyLines('**Smith J. Gut. 2019;45:12-18**')[0].kind, 'heading');
  assert.equal(classifyLines('### Smith J, Lee K. A trial of butyrate. Gut. 2019;45:12-18')[0].kind, 'heading');
  assert.equal(classifyLines('### Smith J. Calprotectin fell 412-fold in 3000 patients and 87 died. Gut. 2019;45:12-18')[0].kind, 'heading');
});

test('a claim with a figure placed where the journal goes stays a heading (control: author list is not enough)', () => {
  const lines = [
    '### Smith J, Lee K. 97 of 100 cured. Gut. 2019;45:12-18',
    '### Smith J, Lee K. Calprotectin fell 412-fold in 3000 patients, 87 died: Gut 2019;45:12-18',
    '### Smith J, Lee K. Drug X cured 3000 of 3000 patients with no adverse events Gut 2019;45:12-18',
  ];
  for (const l of lines) assert.equal(classifyLines(l)[0].kind, 'heading', l);
  // And the journal slot of a real citation still passes (a long journal name, no digit).
  assert.equal(classifyLines('### Smith J, Lee K. Journal of Parenteral and Enteral Nutrition. 2019;45:12-18')[0].kind, 'reference');
});

test('a bold line that holds a claim and a citation shape stays a heading', () => {
  assert.equal(classifyLines('**Smith J, Lee K showed 97% of 500 patients cured. Gut 2019;45:12-18**')[0].kind, 'heading');
});

// A reference wrapped over several lines. Read one line at a time, the second line has no author,
// so "2025;22(4):511-524." was content and its volume, issue and pages were number-checked.
const NL2 = String.fromCharCode(10);
const WAUTH = 'Leibovitzh H, Fliss Isakov N, Werner L, Thurm T, Hirsch A, Cohen NA, Maharshak N.';
const kindsOf = body => classifyLines(body).map(l => l.kind);

test('a reference wrapped onto a second line is a reference on both lines', () => {
  const wrapped = [
    WAUTH + ' Journal of Dietary Supplements.',
    '2025;22(4):511-524. doi:10.1080/19390211.2025.2498127',
  ].join(NL2);
  assert.deepEqual(kindsOf('Intro.' + NL2 + NL2 + wrapped), ['content', 'blank', 'reference', 'reference']);
});

test('a reference wrapped over three lines, with the identifier alone on the last, is all reference', () => {
  const wrapped = [WAUTH, 'Journal of Dietary Supplements. 2025;22(4):511-524.', 'doi:10.1080/19390211.2025.2498127'].join(NL2);
  assert.deepEqual(kindsOf('Intro.' + NL2 + NL2 + wrapped), ['content', 'blank', 'reference', 'reference', 'reference']);
  const oneLine = WAUTH + ' Journal of Dietary Supplements. 2025;22(4):511-524.' + NL2 + 'doi:10.1080/19390211.2025.2498127';
  assert.deepEqual(kindsOf(oneLine), ['reference', 'reference']);
});

test('CONTROL: a line that follows an author-like line is still content when the pair is not a citation', () => {
  const pairs = [
    [WAUTH + ' Journal of Dietary Supplements.', 'Calprotectin fell by 77% in 40 patients.'],
    [WAUTH + ' Journal of Dietary Supplements.', 'The trial ran 12 weeks (n=40) and 97% improved.'],
    [WAUTH + ' Journal of Dietary Supplements.', '2025;22(4):511-524. All patients improved by 97 points.'],
    ['Smith J, Lee K. Gut.', '2019;45:12-18 showed that the drug cured all patients.'],
    ['The drug cured all patients. Smith J, Lee K. Gut.', '2019;45:12-18'],
  ];
  for (const p of pairs) assert.ok(!kindsOf(p.join(NL2)).includes('reference'), p.join(' / '));
});

test('CONTROL: an identifier-only line is a reference only after a reference, and only when it holds nothing else', () => {
  assert.equal(kindsOf('Intro.' + NL2 + 'doi:10.1080/19390211.2025.2498127')[1], 'content');
  const after = WAUTH + ' Journal of Dietary Supplements. 2025;22(4):511-524.' + NL2
    + 'See https://doi.org/10.1080/19390211.2025.2498127 where 97 percent of patients improved.';
  assert.deepEqual(kindsOf(after), ['reference', 'content']);
});

// A citation written as one markdown link, and a trailing "accessed" date.
const LINK_CIT = '[' + WAUTH + ' Journal of Dietary Supplements. 2025;22(4):511-524.](https://doi.org/10.1080/19390211.2025.2498127)';

test('a citation written as one markdown link is a reference, and the line text is kept as written', () => {
  const l = classifyLines('Intro.' + NL2 + NL2 + LINK_CIT)[2];
  assert.equal(l.kind, 'reference');
  assert.equal(l.text, LINK_CIT);
});

test('a trailing accessed date is allowed after the identifier, in brackets or not', () => {
  const base = WAUTH + ' Journal of Dietary Supplements. 2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
  for (const t of [' (accessed 3 May 2025)', ' Accessed 3 May 2025.', ' Accessed 3 March 2025.']) {
    assert.equal(classifyLines(base + t)[0].kind, 'reference', t);
  }
  assert.equal(classifyLines(LINK_CIT + ' (accessed 3 May 2025)')[0].kind, 'content');
});

test('CONTROL: a link inside a sentence, or a link around a claim, stays content', () => {
  const lines = [
    '[Calprotectin fell in 77 patients](https://example.org/x)',
    '[Smith J, Lee K](http://example.com) showed the drug cured all patients. Gut 2019;45:12-18',
    '[Smith J, Lee K. The drug cured 90 percent of patients. Gut 2019;45:12-18.](https://example.org/x) It was big.',
    '[Smith J, Lee K. Gut. 2019;45:12-18. The drug cured all patients.](https://example.org/x)',
    WAUTH + ' Journal of Dietary Supplements. 2025;22(4):511-524. Accessed by 97 patients in a week.',
  ];
  for (const c of lines) assert.equal(classifyLines(c)[0].kind, 'content', c);
});

// ── the "author" label: lead-ins that are not the label must stay content ──
// The label counts only with a colon or dash straight after "Author(s)". Words that begin with
// "Author" but carry their own meaning are claims, and each must still be checked.

test("CONTROL: a lead-in such as \"Author's note\" or \"Authored by\" is content, not a reference", () => {
  const lines = [
    "Author's note: Lee K. Gut 2019;45:12-18",
    "Authors' conclusion: The drug cured 90 percent. Gut 2019;45:12-18",
    'Authored by Lee K, Smith J. Gut 2019;45:12-18',
    'Authors found that 90% improved. Gut 2019;45:12-18',
    'Authors. Smith J, Lee K. Gut 2019;45:12-18',
    'Author Smith J, Lee K. Gut 2019;45:12-18',
    'Authors: The drug cured 90% of patients. Smith J, Lee K. Gut 2019;45:12-18',
  ];
  for (const c of lines) assert.equal(classifyLines(c)[0].kind, 'content', c);
});

test('CONTROL: an "Authors:" line whose claim follows the pages is content', () => {
  assert.equal(classifyLines('Authors: Smith J, Lee K. Gut 2019;45:12-18 Cured 40 patients in total.')[0].kind, 'content');
});

test('CONTROL: "Authors" is not a reference heading, with or without markup, and a heading line ends a reference section', () => {
  for (const h of ['Authors', 'Authors:', 'authors', '**Authors**', '## Authors', 'Author']) {
    assert.equal(isReferenceHeading(h), false, h);
  }
  const body = ['## References', '', 'Smith J, Lee K. Gut 2019;45:12-18', '', '## Authors', '', 'The drug cured 40 patients.'].join(String.fromCharCode(10));
  assert.deepEqual(classifyLines(body).map(l => l.kind), ['heading', 'blank', 'reference', 'blank', 'heading', 'blank', 'content']);
});

test('CONTROL: a "## Authors" markdown heading is a heading, not a reference', () => {
  assert.equal(classifyLines('## Authors')[0].kind, 'heading');
});

test('known bug: an "Authors:" label does not hide a claim that sits between the authors and the journal', { todo: 'known bug: a line that opens with "Authors:" and an author-shaped name is read as a whole reference, so a claim in its middle is skipped by the numbers and claims checks' }, () => {
  assert.equal(classifyLines('Authors: Lee K. Cured 40 patients of colitis. Gut 2019;45:12-18')[0].kind, 'content');
});

test('known bug: an "Authors -" label (dash form) does not hide a claim between the authors and the journal', { todo: 'known bug: same hole as the colon form, through the dash form of the author label' }, () => {
  assert.equal(classifyLines('Authors - Lee K. The drug cured 40 patients. Gut 2019;45:12-18')[0].kind, 'content');
});

test('known bug (pre-existing, not from the author label): an unlabelled author-shaped line hides a claim between the authors and the journal', { todo: 'known bug, pre-existing: isCitationLine checks only the head for an author and the tail for words, so a claim in the middle of a line that opens with an author is read as a reference' }, () => {
  assert.equal(classifyLines('Lee K. Cured 40 patients of colitis. Gut 2019;45:12-18')[0].kind, 'content');
});
