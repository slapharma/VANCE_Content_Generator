import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLines, volumeRef, isReferenceHeading, isHeadingLine, isMarkdownHeading, MAX_LINES, MAX_LINE, NAME_WORDS, LABEL_WORDS } from './lines.js';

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

test('an "Authors:" label does not hide a claim that sits between the authors and the journal', () => {
  assert.equal(classifyLines('Authors: Lee K. Cured 40 patients of colitis. Gut 2019;45:12-18')[0].kind, 'content');
});

test('an "Authors -" label (dash form) does not hide a claim between the authors and the journal', () => {
  assert.equal(classifyLines('Authors - Lee K. The drug cured 40 patients. Gut 2019;45:12-18')[0].kind, 'content');
});

test('an unlabelled author-shaped line does not hide a claim between the authors and the journal', () => {
  assert.equal(classifyLines('Lee K. Cured 40 patients of colitis. Gut 2019;45:12-18')[0].kind, 'content');
});

test('a claim between the authors and the journal is content in the other citation forms too', () => {
  const lines = [
    'Smith J, Lee K. Calprotectin fell in 77 patients. Gut. 2019;45:12-18.',
    '1. Smith J, Lee K. Remission in 3000 patients. Gut 2019;45(2):12-18. doi:10.1136/gutjnl-2018-317000',
    'Reference: Smith J, Lee K. Cured 40 patients of colitis. Gut 2019;45:12-18',
    'Banaszak, M.; Gorna, I. Calprotectin fell in 77 patients. Nutrients 2023, 15, 1476.',
    '**Authors:** Kedia S, Ahuja V. Cured 40 patients of colitis. Clin Gastroenterol Hepatol. 2024;22(6):1295-1306.',
  ];
  for (const c of lines) assert.equal(classifyLines(c)[0].kind, 'content', c);
});

test('a claim between the authors and the journal is checked in a wrapped reference too', () => {
  const body = ['Smith J, Lee K. Cured 40 patients of colitis. Gut', '2019;45:12-18. doi:10.1136/gutjnl-2018-317000'].join(String.fromCharCode(10));
  assert.deepEqual(classifyLines(body).map(l => l.kind), ['content', 'content']);
});

// ── the opposite direction: a real reference must stay a reference ──
// The figure test must not turn a real reference into content: the numbers check would then judge
// its volume and pages as result numbers, and the fixer could never clear them.

test('a real reference with many authors, "et al." and a DOI stays a reference', () => {
  const many = 'Kedia S, Ahuja V, Tandon R, Makharia GK, Bhatia V, Sood A, Midha V, Singh A, Rao S, Gupta R, Das P, Verma N, Jain A, Shah K, Patel D, Nair L, Kumar M, Reddy T, Joshi S, Mehta B. ';
  const lines = [
    many + 'Diet and the gut in ulcerative colitis. Clin Gastroenterol Hepatol. 2024;22(6):1295-1306.e7. DOI: 10.1016/j.cgh.2023.12.030',
    '**Authors:** Kedia S, Ahuja V, et al. Diet and the gut in ulcerative colitis. Clin Gastroenterol Hepatol. 2024;22(6):1295-1306.e7. DOI: 10.1016/j.cgh.2023.12.030',
    'Smith J, et al. Butyrate and the gut barrier. Gut. 2019;45(2):12-18. PMID: 31234567',
    'Smith J, et al. Butyrate and the gut barrier. Gut 2019;45:12-18.',
    'Reference: Smith J, Lee K. Butyrate and the gut barrier. Gut. 2019;45:12-18. doi:10.1136/gutjnl-2018-317000',
    '1. Smith J, Lee K. Butyrate and the gut barrier. Gut. 2019 Jan 5;45(2):12-18. Epub 2019 Jan 5.',
    'Banaszak M, Gorna I. Butyrate and the gut barrier. Nutrients 2023;15(6):1476. https://doi.org/10.3390/nu15061476',
    'Banaszak, M.; Gorna, I. Butyrate and the gut barrier. Nutrients 2023, 15, 1476.',
  ];
  for (const c of lines) assert.equal(classifyLines(c)[0].kind, 'reference', c);
});

test('a real reference whose journal says Reports or Outcomes, or whose title holds a name with a figure, stays a reference', () => {
  const lines = [
    'Smith J, Lee K. Butyrate and the gut barrier. Scientific Reports. 2019;9(1):12-18.',
    'Smith J, Lee K. Patient-reported outcomes in colitis. Health and Quality of Life Outcomes. 2019;17:12.',
    'Smith J, Lee K. Interleukin-6 and COVID-19 in colitis. Gut. 2019;45:12-18.',
    'Smith J, Lee K. A phase 3 trial of mesalazine in type 2 diabetes with colitis. Lancet. 2019;393(10):12-18.',
    'Smith J, Lee K. A 12-week trial of 5-ASA and Th17 cells. J Crohns Colitis. 2019;13(2):12-18.',
    'Smith J, Lee K. Gut microbiota and vitamin D3. F1000Research. 2019;8:12.',
    'Smith J. (2019). Butyrate and the gut barrier. Gut. 2019;45:12-18.',
  ];
  for (const c of lines) assert.equal(classifyLines(c)[0].kind, 'reference', c);
});

test('a real reference inside a reference section, and a markdown-link reference, stay references', () => {
  const body = ['## References', '', 'Smith J, Lee K. Butyrate and the gut barrier. Gut. 2019;45:12-18.', LINK_CIT].join(String.fromCharCode(10));
  assert.deepEqual(classifyLines(body).map(l => l.kind), ['heading', 'blank', 'reference', 'reference']);
});

// ── the figure test: which figures in the author-to-year slot make a line content ──

test('a figure at the very start of the slot, right after the author initials, makes the line content', () => {
  const kind = classifyLines('Smith J. 40 cured. Gut 2019;45:12-18.')[0].kind;
  assert.equal(kind, 'content');
});

test('a figure in brackets after the authors makes the line content: "(40) patients"', () => {
  const kind = classifyLines('Smith J, Lee K. Cured (40) patients. Gut 2019;45:12-18.')[0].kind;
  assert.equal(kind, 'content');
});

test('a figure followed by a comma makes the line content: "40, then"', () => {
  const kind = classifyLines('Smith J, Lee K. Cured 40, then more. Gut 2019;45:12-18.')[0].kind;
  assert.equal(kind, 'content');
});

test('a figure with a thousands separator or a decimal point makes the line content', () => {
  assert.equal(classifyLines('Smith J, Lee K. Cured 1,200 patients. Gut 2019;45:12-18.')[0].kind, 'content');
  assert.equal(classifyLines('Smith J, Lee K. Cured with 3.5 mg. Gut 2019;45:12-18.')[0].kind, 'content');
});

test('a figure after three authors, not one, still makes the line content', () => {
  const kind = classifyLines('Smith J, Lee K, Park S. Cured 40 patients. Gut 2019;45:12-18.')[0].kind;
  assert.equal(kind, 'content');
});

test('a figure after a bracketed year is still a figure, and the bracketed year alone is not one', () => {
  assert.equal(classifyLines('Smith J. (2019). Title with 40 patients. Gut 2019;45:12-18.')[0].kind, 'content');
  assert.equal(classifyLines('Smith J. (2019). Butyrate and the gut barrier. Gut 2019;45:12-18.')[0].kind, 'reference');
});

test('fail closed, by design: a real reference whose title holds a bare count is read as content', () => {
  // The title of a real paper can hold a count. The code chooses a false failure over a false pass here.
  assert.equal(classifyLines('Smith J, Lee K. Outcomes in 12 patients with colitis. Gut 2019;45:12-18.')[0].kind, 'content');
});

test('a bare number after the pages does not change a reference: the figure test looks only before the year', () => {
  assert.equal(classifyLines('Smith J, Lee K. Butyrate and the gut barrier. Gut. 2019;45:12-18. 40')[0].kind, 'reference');
});

test('"et al." written as "Smith JA, et al." with a figure-free title is a reference', () => {
  assert.equal(classifyLines('Smith JA, et al. Butyrate and the gut barrier. Gut 2019;45:12-18.')[0].kind, 'reference');
});

test('current behaviour, a known gap: "Smith J et al." with no comma after the initial is content, so it is checked', () => {
  assert.equal(classifyLines('Smith J et al. Butyrate and the gut barrier. Gut 2019;45:12-18.')[0].kind, 'content');
});

test('CRLF line endings: a reference line still reads as a reference, and a claim line still reads as content', () => {
  const CR = String.fromCharCode(13);
  const NL = String.fromCharCode(10);
  const body = ['Smith J, Lee K. Butyrate and the gut barrier. Gut 2019;45:12-18.' + CR, 'Smith J, Lee K. Cured 40 patients. Gut 2019;45:12-18.' + CR].join(NL);
  assert.deepEqual(classifyLines(body).map(l => l.kind), ['reference', 'content']);
});

test('a blank line and a line of spaces only are both blank', () => {
  assert.equal(classifyLines('')[0].kind, 'blank');
  assert.equal(classifyLines('   ')[0].kind, 'blank');
});

// ── the figure test on long lines: no slow regex, and the cut is reported ──

test('a 50000-character author-shaped line is cut to MAX_LINE, reported as truncated, and classified in under a second', () => {
  const line = 'Smith J, Lee K, ' + '1 '.repeat(25000) + 'Gut 2019;45:12-18.';
  const started = Date.now();
  const out = classifyLines(line);
  const elapsed = Date.now() - started;
  assert.equal(out.truncated, true);
  assert.equal(out[0].kind, 'content');
  assert.ok(elapsed < 1000, 'took ' + elapsed + ' ms');
});

test('a 19000-digit run in the author-to-year slot classifies in under a second', () => {
  const line = 'Smith J, ' + '1'.repeat(19000) + ' 2019;45:12';
  const started = Date.now();
  const kind = classifyLines(line)[0].kind;
  const elapsed = Date.now() - started;
  assert.equal(kind, 'content');
  assert.ok(elapsed < 1000, 'took ' + elapsed + ' ms');
});

// ── a figure after a name-lead word: a name label ("type 2") stays hidden, a count ("group 40 patients") is checked ──
// A claim that names a group and gives its count must not be read as a reference, or its count and its
// claims are not checked. The rule is written above NAME_LEAD in lines.js.

const cap = w => w[0].toUpperCase() + w.slice(1);
const refLine = middle => `Smith J, Lee K. ${middle}. Gut 2019;45:12-18.`;

test('a count right after the word "group" is not read as a name, so a claim line is content', () => {
  assert.equal(classifyLines('Smith J, Lee K. Calprotectin fell in group 40 patients. Gut 2019;45:12-18.')[0].kind, 'content');
});

test('a count right after the word "trial" is not read as a name, so a claim line is content', () => {
  assert.equal(classifyLines('Smith J, Lee K. Calprotectin fell in a trial 40 patients. Gut 2019;45:12-18.')[0].kind, 'content');
});

test('the lead-word lists hold every word, with no word in both lists', () => {
  assert.equal(NAME_WORDS.length, 12);
  assert.equal(LABEL_WORDS.length, 11);
  assert.equal(NAME_WORDS.filter(w => LABEL_WORDS.includes(w)).length, 0);
  // "factor 10" is a ten-fold change, so factor takes one digit, as a label word. "factor 8" stays a name.
  assert.ok(LABEL_WORDS.includes('factor'));
  assert.ok(!NAME_WORDS.includes('factor'));
});

test('table: after EVERY lead word, a count with a count noun, in lower case and capitalised, is content', () => {
  for (const w of [...NAME_WORDS, ...LABEL_WORDS]) {
    for (const lead of [w, cap(w)]) {
      for (const noun of ['patients', 'participants', 'mice', 'women', 'controls']) {
        assert.equal(classifyLines(refLine(`Calprotectin fell in ${lead} 4 ${noun}`))[0].kind, 'content', `${lead} 4 ${noun}`);
        assert.equal(classifyLines(refLine(`Calprotectin fell in ${lead} 40 ${noun}`))[0].kind, 'content', `${lead} 40 ${noun}`);
      }
    }
  }
});

test('table: after EVERY lead word, a figure of 3 or more digits is content, with or without a noun', () => {
  for (const w of [...NAME_WORDS, ...LABEL_WORDS]) {
    assert.equal(classifyLines(refLine(`Calprotectin fell in ${w} 400 patients`))[0].kind, 'content', `${w} 400 patients`);
    assert.equal(classifyLines(refLine(`Calprotectin fell in ${w} 400 improved`))[0].kind, 'content', `${w} 400 improved`);
  }
});

test('table: after EVERY lead word, a decimal or a thousands figure is content', () => {
  for (const w of [...NAME_WORDS, ...LABEL_WORDS]) {
    assert.equal(classifyLines(refLine(`Calprotectin fell in ${w} 3.5 improved`))[0].kind, 'content', `${w} 3.5`);
    assert.equal(classifyLines(refLine(`Calprotectin fell in ${w} 1,200 improved`))[0].kind, 'content', `${w} 1,200`);
  }
});

test('table: after EVERY lead word, a figure of 2 digits with no noun is content for a label word and a name for a name word', () => {
  for (const w of LABEL_WORDS) {
    assert.equal(classifyLines(refLine(`Calprotectin fell in ${w} 40 improved`))[0].kind, 'content', `${w} 40 improved`);
    assert.equal(classifyLines(refLine(`Mesalazine in ${w} 12 disease`))[0].kind, 'content', `${w} 12 disease`);
  }
  for (const w of NAME_WORDS) {
    assert.equal(classifyLines(refLine(`Mesalazine in ${w} 12 disease`))[0].kind, 'reference', `${w} 12 disease`);
    assert.equal(classifyLines(refLine(`Mesalazine in ${cap(w)} 12 disease`))[0].kind, 'reference', `${cap(w)} 12 disease`);
  }
});

test('table: after EVERY lead word, a figure of 1 digit that is a name label stays a reference', () => {
  for (const w of [...NAME_WORDS, ...LABEL_WORDS]) {
    for (const lead of [w, cap(w)]) {
      assert.equal(classifyLines(refLine(`Mesalazine in ${lead} 3 disease`))[0].kind, 'reference', `${lead} 3 disease`);
      assert.equal(classifyLines(refLine(`Mesalazine in ${lead} 2`))[0].kind, 'reference', `${lead} 2 at the end of the title`);
      assert.equal(classifyLines(refLine(`Mesalazine in ${lead} 2: a review`))[0].kind, 'reference', `${lead} 2: a review`);
    }
  }
});

test('real names that hold a figure stay references: phase 3 trial, type 2 diabetes, stage 3 cancer, Part 2, Group A, COVID-19', () => {
  const titles = [
    'A phase 3 trial of mesalazine',
    'Mesalazine in type 2 diabetes with colitis',
    'Surgery for stage 3 colorectal cancer',
    'Mesalazine in colitis, Part 2',
    'Outcomes in Group A and Group B',
    'Interleukin-6 and COVID-19 in colitis',
    'COVID 19 and the gut',
    'HIV 1 and the gut',
    'IL 17 in colitis',
    'Gut microbiota and vitamin D3',
    'Omega 3 fatty acids in colitis',
    'Factor 8 and bleeding in colitis',
    'Grade 2 toxicity of mesalazine',
    'Phase 2 and phase 3 trials of mesalazine',
    'Class 2 evidence for mesalazine',
    'Study 2: mesalazine in colitis',
  ];
  for (const t of titles) assert.equal(classifyLines(refLine(t))[0].kind, 'reference', t);
});

test('the opposite error stays closed: the same reference with a count after a lead word is content', () => {
  const titles = [
    'Mesalazine in group 40 patients',
    'A study 40 patients',
    'Mesalazine in stage 3 patients',
    'Mesalazine in phase 3 participants',
    'Calprotectin fell in no 40 patients',
    'Calprotectin fell in part 40 of the cohort',
    'Calprotectin fell in class 40 improved',
  ];
  for (const t of titles) assert.equal(classifyLines(refLine(t))[0].kind, 'content', t);
});

test('a lead word that is only the end of a longer word does not hide a figure: "subgroup 4 patients", "pretype 40"', () => {
  assert.equal(classifyLines(refLine('Calprotectin fell in subgroup 4 patients'))[0].kind, 'content');
  assert.equal(classifyLines(refLine('Calprotectin fell in pretype 40 improved'))[0].kind, 'content');
  // No count noun follows here, so only the lead-word logic can decide: "group" must not be read inside "subgroup".
  assert.equal(classifyLines(refLine('Calprotectin fell in subgroup 4 improved'))[0].kind, 'content');
});

// ── review round: real references that must stay references, and claims that must not hide ──

const kindOf = line => classifyLines(line)[0].kind;

test('a decimal or comma figure with a hyphen-letter suffix in a title is a name, not a figure: "5.5-year", "1,25-dihydroxy", "25(OH)D"', () => {
  const lines = [
    'Smith J, Lee K. A 5.5-year follow-up of colitis. Gut. 2019;45:12-18.',
    'Smith J, Lee K. 1,25-dihydroxyvitamin D3 in colitis. Gut. 2019;45:12-18.',
    'Smith J, Lee K. Serum 25(OH)D levels and IBD. Gut. 2019;45:12-18.',
    'Smith J, Lee K. A 12-week trial of mesalazine. Gut. 2019;45:12-18.',
  ];
  for (const l of lines) assert.equal(kindOf(l), 'reference', l);
});

test('a bare year in a title is not a figure: "Study 2019", "guidelines 2020"; a year before a count noun or a unit is', () => {
  assert.equal(kindOf('Smith J, Lee K. Global Burden of Disease Study 2019 in IBD. Gut. 2020;45:12-18.'), 'reference');
  assert.equal(kindOf('Smith J, Lee K. ECCO guidelines 2020 on UC. J Crohns Colitis. 2020;14:4-22.'), 'reference');
  assert.equal(kindOf('Smith J, Lee K. Cured 2000 patients of colitis. Gut 2019;45:12-18'), 'content');
  assert.equal(kindOf('Smith J, Lee K. Dose 2000 mg cured colitis. Gut 2019;45:12-18'), 'content');
});

test('a year-valued figure before any unit or ratio unit is a result: "2000 ug/g", "2000 pg/mL", "2000 nmol/L", "2000 kcal", "2000 cells"', () => {
  const units = ['µg/g', 'μg/g', 'ug/g', 'pg/mL', 'ng/mL', 'nmol/L', 'mg/dL', 'kcal/day', 'kcal', 'cells', 'copies', 'bacteria', 'species', 'IU'];
  for (const u of units) {
    assert.equal(kindOf(`Smith J, Lee K. Calprotectin fell to 2000 ${u} in colitis. Gut. 2019;45:12-18.`), 'content', u);
    assert.equal(kindOf(`Smith J, Lee K. Calprotectin fell to 300 ${u} in colitis. Gut. 2019;45:12-18.`), 'content', '300 ' + u);
  }
  // A year followed by a plain word is still a year.
  assert.equal(kindOf('Smith J, Lee K. Trends in 2019 in colitis care. Gut. 2020;45:12-18.'), 'reference');
});

test('a dose or a ten-fold change after a name word is a result: "vitamin 50 mg", "supplement 40 mg", "factor 10", "phase 12 mg"', () => {
  const lines = [
    'Smith J. Vitamin 50 mg cut calprotectin. Gut 2019;45:12-18',
    'Smith J. Supplement 40 mg cut calprotectin. Gut 2019;45:12-18',
    'Smith J. Fell by factor 10 in colitis. Gut 2019;45:12-18',
    'Smith J. Phase 12 mg. Gut 2019;45:12-18',
  ];
  for (const l of lines) assert.equal(kindOf(l), 'content', l);
  // The names themselves stay references.
  assert.equal(kindOf(refLine('Mesalazine in vitamin 12 disease')), 'reference');
  assert.equal(kindOf(refLine('Factor 8 and bleeding in colitis')), 'reference');
});

test('a figure with a result suffix stuck on it is a claim figure: "3-fold", "12-fold", "5.5-fold", "3x", "40mg/day", "300ug/g"', () => {
  const claims = [
    'Smith J. Butyrate raised levels 3-fold. Gut 2019;45:12-18',
    'Smith J. Cure was 12-fold. Gut 2019;45:12-18',
    'Smith J. Cure was 5.5-fold. Gut 2019;45:12-18',
    'Smith J. Cure 3x higher. Gut 2019;45:12-18',
    'Smith J. Dose 40mg/day cured colitis. Gut 2019;45:12-18',
    'Smith J. Calprotectin fell 300ug/g. Gut 2019;45:12-18',
  ];
  for (const l of claims) assert.equal(kindOf(l), 'content', l);
  // Names with a letter stuck on them stay names.
  const names = [
    'Smith J, Lee K. COVID-19 and IBD. Gut. 2019;45:12-18.',
    'Smith J, Lee K. 5-ASA and colitis. Gut. 2019;45:12-18.',
    'Smith J, Lee K. A 2x2 factorial design in colitis. Gut. 2019;45:12-18.',
    'Smith J, Lee K. Vitamin D3 in colitis. Gut. 2019;45:12-18.',
  ];
  for (const l of names) assert.equal(kindOf(l), 'reference', l);
});

test('a figure that the author match takes into its lead is still tested: "40 in IBD.", "95 of us.", "1. 40 in IBD."', () => {
  const claims = [
    '40 in IBD. Gut 2019;45:12-18',
    '95 of us. Gut 2019;45:12-18',
    '77 on TPN. Gut 2019;45:12-18',
    '1. 40 in IBD. Gut 2019;45:12-18',
  ];
  for (const l of claims) assert.equal(kindOf(l), 'content', l);
});

test('a list marker and a label number are not figures: "1.", "[3]", "Reference 12:", "**Authors:**"', () => {
  const refs = [
    '1. Smith J, Lee K. Type 2 diabetes and IBD. Gut. 2019;45:12-18.',
    '12) Smith J, Lee K. Butyrate and colitis. Gut. 2019;45:12-18.',
    '[3] Smith J, Lee K. Butyrate and colitis. Gut. 2019;45:12-18.',
    '- 4. Smith J, Lee K. Butyrate and colitis. Gut. 2019;45:12-18.',
    'Reference 12: Smith J, Lee K. Butyrate and colitis. Gut. 2019;45:12-18.',
    '**Authors:** Kedia S, Ahuja V, et al. Clin Gastroenterol Hepatol. 2024;22(6):1295-1306.e7. DOI: 10.1016/j.cgh.2023.09.001',
  ];
  for (const l of refs) assert.equal(kindOf(l), 'reference', l);
});

test('a figure-dense slot of 650 characters reaches the figure regexes and is fast; the same length with no figure stays a reference', () => {
  // The lines above 1300 characters are refused before the figure test, so a long-line test must stay below that.
  const dense = 'Smith J, Lee K. ' + 'x 1,2.5-3 '.repeat(65) + 'Gut 2019;45:12-18.';
  const plain = 'Smith J, Lee K. ' + 'colitis and butyrate '.repeat(31) + 'Gut 2019;45:12-18.';
  assert.ok(dense.length > 600 && dense.length < 1300, 'dense ' + dense.length);
  assert.ok(plain.length > 600 && plain.length < 1300, 'plain ' + plain.length);
  const started = Date.now();
  for (let i = 0; i < 200; i++) kindOf(dense);
  const elapsed = Date.now() - started;
  assert.equal(kindOf(dense), 'content');
  assert.equal(kindOf(plain), 'reference');
  assert.ok(elapsed < 2000, '200 calls took ' + elapsed + ' ms');
});
