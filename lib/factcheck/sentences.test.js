import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkableSentences, MAX_SENTENCES } from './sentences.js';
import { classifyLines, volumeRef } from './lines.js';
import { referenceLines } from './citation.js';

const texts = body => checkableSentences(body).sentences.map(s => s.text);

test('sentences are numbered 1..N in order', () => {
  const { sentences } = checkableSentences('First one. Second one.\n\nThird one.');
  assert.deepEqual(sentences.map(s => s.i), [1, 2, 3]);
  assert.deepEqual(sentences.map(s => s.text), ['First one.', 'Second one.', 'Third one.']);
});

test('headings that make no claim are skipped, headings that read as a claim are kept', () => {
  const body = '## Key findings\n\nIt works.\n\n## Calprotectin fell by 35% in the active arm\n\n**Methods**';
  assert.deepEqual(texts(body), ['It works.', 'Calprotectin fell by 35% in the active arm']);
});

test('the reference section and a citation-shaped line are skipped', () => {
  const body = 'It works.\n\nSmith J. A paper. Gut. 2020;5(1):1-2.\n\n## References\n\nJones A. Another. Gut. 2019;4(2):3-4.';
  assert.deepEqual(texts(body), ['It works.']);
});

test('a table row and a bullet are one sentence each, and a table rule is skipped', () => {
  const body = '| Arm | Result. Good. |\n|---|---|\n- A bullet. With two parts.\n1. A numbered item.';
  assert.deepEqual(texts(body), ['| Arm | Result. Good. |', 'A bullet. With two parts.', 'A numbered item.']);
});

test('markup-only pieces and a lone list marker are skipped', () => {
  assert.deepEqual(texts('***\n\n---\n\n12.\n\n> \n\nReal text here.'), ['Real text here.']);
});

test('a one-line paragraph with no end mark is a sentence, not a heading', () => {
  assert.deepEqual(texts('Intro text here.\n\nRemission was higher\n\nMore text.'), ['Intro text here.', 'Remission was higher', 'More text.']);
});

test('an empty or missing body has no sentence', () => {
  assert.deepEqual(checkableSentences('').sentences, []);
  assert.deepEqual(checkableSentences(null).sentences, []);
});

test('a line longer than the reader limit marks the result incomplete, so the gate cannot pass it', () => {
  const out = checkableSentences('Short. ' + 'a'.repeat(25000));
  assert.equal(out.incomplete, true);
});

test('more than 4000 lines marks the result incomplete', () => {
  const body = Array.from({ length: 4005 }, () => 'Line.').join('\n');
  assert.equal(checkableSentences(body).incomplete, true);
});

test('MAX_SENTENCES is 120', () => {
  assert.equal(MAX_SENTENCES, 120);
});

// ── lines.js: one classifier for citation.js, numbers.js and sentences.js ────

test('volumeRef reads the Vancouver, the bare and the MDPI styles', () => {
  assert.deepEqual(volumeRef('Gut. 2023;15(6):1476-85.'), { year: '2023', volume: '15' });
  assert.deepEqual(volumeRef('Gut. 2019;45.'), { year: '2019', volume: '45' });
  assert.deepEqual(volumeRef('Nutrients 2023, 15, 1476.'), { year: '2023', volume: '15' });
  assert.deepEqual(volumeRef('J. Clin. Med. 2025, 14, 6'), { year: '2025', volume: '14' });
});

test('volumeRef does not read prose such as "in 2019; 45 patients"', () => {
  assert.equal(volumeRef('Recruitment ran in 2019; 45 patients joined.'), null);
  assert.equal(volumeRef('In 2019;45 patients were enrolled.'), null);
});

test('a reference section ends at a bold line or a plain heading line, not only at a # heading', () => {
  const bold = classifyLines('## References\n\nSmith J. A. Gut. 2020;5(1):1.\n\n**Conclusion**\n\nIt works.');
  assert.equal(bold.find(l => l.text === 'It works.').kind, 'content');
  const plain = classifyLines('References\n\nSmith J. A. Gut. 2020;5(1):1.\n\nConclusion\n\nIt works.');
  assert.equal(plain.find(l => l.text === 'It works.').kind, 'content');
  assert.equal(plain.find(l => l.text.startsWith('Smith')).kind, 'reference');
});

test('referenceLines gives the section and the shaped lines', () => {
  const refs = referenceLines('Body.\n\nSmith J. A. Gut. 2020;5(1):1.\n\n## References\n\nJones A. B. Gut. 2019;4(2):3.');
  assert.equal(refs.section.length, 1);
  assert.equal(refs.shaped.length, 1);
  assert.equal(refs.all.length, 2);
});

test('a heading that ends with a full stop is a claim and is kept without its heading marks', () => {
  assert.deepEqual(texts('## Calprotectin fell.'), ['Calprotectin fell.']);
});

test('a heading that holds a p-value is a claim and is kept', () => {
  assert.deepEqual(texts('### Remission (p = 0.01)'), ['Remission (p = 0.01)']);
});

test('a body with only a heading that makes no claim has no checkable sentence', () => {
  assert.deepEqual(checkableSentences('## Key findings').sentences, []);
});

test('markdown emphasis inside a sentence is kept exactly as written', () => {
  assert.deepEqual(texts('**Calprotectin fell** by *35%* in the active arm.'), ['**Calprotectin fell** by *35%* in the active arm.']);
});

test('a quote marker on a line is removed and the sentence is the rest of the line', () => {
  assert.deepEqual(texts('> Calprotectin fell by 35% in the active arm.'), ['Calprotectin fell by 35% in the active arm.']);
});

test('the sentence text is the article text: inner spaces are kept, only the ends are trimmed', () => {
  assert.deepEqual(texts('   Spaced   out   text here.   '), ['Spaced   out   text here.']);
});

test('under a bold References heading a reference line is skipped, and other text is still a sentence', () => {
  const body = 'It works.\n\n**References**\n\nJones A. A paper. Gut. 2020;5(1):1-2.\n\nThe supplement cured colitis in every patient.';
  assert.deepEqual(texts(body), ['It works.', 'The supplement cured colitis in every patient.']);
});

test('under a plain References line a reference line is skipped, and other text is still a sentence', () => {
  const body = 'It works.\n\nReferences\n\nJones A. A paper. Gut. 2020;5(1):1-2.\n\nMore text that is not a reference.\n\n## Conclusion\n\nIt still works.';
  assert.deepEqual(texts(body), ['It works.', 'More text that is not a reference.', 'It still works.']);
});

test('a prose line with a year, a semicolon and a count is a sentence, not a reference', () => {
  assert.deepEqual(texts('Recruitment ran in 2019; 45 patients joined.'), ['Recruitment ran in 2019; 45 patients joined.']);
});

test('a whole reference line outside the reference section is skipped', () => {
  assert.deepEqual(texts('Smith J, Jones A. A trial of butyrate. Gut. 2020;5(1):1-2.'), []);
});

test('a sentence with an inline citation is a sentence', () => {
  const s = 'A trial (Nutrients 2023;15(6):1476) found calprotectin fell by 77% in 40 patients.';
  assert.deepEqual(texts(s), [s]);
});

test('a line of only a number and a full stop has no letter, so it is skipped', () => {
  assert.deepEqual(texts('42.'), []);
});

test('an article of 121 sentences gives every sentence, numbered 1 to 121, because the cap is applied by the caller', () => {
  const body = Array.from({ length: 121 }, (_, k) => `Sentence number ${k + 1} is here.`).join('\n');
  const { sentences, incomplete } = checkableSentences(body);
  assert.equal(sentences.length, 121);
  assert.equal(sentences[0].i, 1);
  assert.equal(sentences[120].i, 121);
  assert.equal(sentences[120].text, 'Sentence number 121 is here.');
  assert.equal(incomplete, false);
});

test('a 300000-character line is cut to 20000 characters, the result is incomplete, and nothing throws', () => {
  const out = checkableSentences('Short. ' + 'a'.repeat(300000));
  assert.equal(out.incomplete, true);
  assert.equal(out.sentences[0].text, 'Short.');
  assert.equal(out.sentences[1].text.length, 20000 - 'Short. '.length);
});

test('a 300000-character line with no sentence end gives one incomplete sentence of 20000 characters', () => {
  const out = checkableSentences('b'.repeat(300000));
  assert.equal(out.incomplete, true);
  assert.equal(out.sentences.length, 1);
  assert.equal(out.sentences[0].text.length, 20000);
});

// ── A claim cannot leave the list as a heading or behind a citation ─────────

test('a heading of more than three words is a sentence, in markdown and in bold', () => {
  assert.deepEqual(texts('## Mesalazine eliminates all risk of colorectal cancer'), ['Mesalazine eliminates all risk of colorectal cancer']);
  assert.deepEqual(texts('**Vitamin D cures Crohn disease in all patients**'), ['**Vitamin D cures Crohn disease in all patients**']);
});

test('a short label heading is still skipped', () => {
  const NL = String.fromCharCode(10);
  assert.deepEqual(texts(['## Key findings', '', 'It works.', '', '**Study design**', '', 'It was a trial.'].join(NL)), ['It works.', 'It was a trial.']);
});

test('a sentence followed by a citation on the same line is a sentence, with or without a percent sign', () => {
  for (const line of ['The drug cured 97% of patients with no side effects. Smith J. Gut 2019;45:12',
    'The drug cured all patients. Smith J. Gut 2019;45:12']) {
    assert.ok(texts(line).some(t => t.startsWith('The drug cured')), line);
  }
});

test('a Source label does not hide the paragraphs after it', () => {
  const NL = String.fromCharCode(10);
  const body = ['Intro sentence.', '', 'Source', '', 'The supplement cured colitis in every patient.', '', 'A second false paragraph follows it.'].join(NL);
  assert.deepEqual(texts(body), ['Intro sentence.', 'The supplement cured colitis in every patient.', 'A second false paragraph follows it.']);
});

test('a short heading that is not made of label words is a sentence', () => {
  for (const h of ['## Butyrate cures colitis', '**No side effects**', '## Mesalazine is safe', '## Safe for all']) {
    assert.equal(texts(h).length, 1, h);
  }
});

test('headings made only of label words are skipped', () => {
  for (const h of ['## Key findings', '**Study design**', '## Strengths and limitations', '## Background', '**Methods:**',
    "## Authors' conclusions", '## Implications for clinical practice', '## References', '**Source**']) {
    assert.deepEqual(texts(h), [], h);
  }
});

test('a label heading with a digit, or with more than five words, is a sentence', () => {
  assert.equal(texts('## Key findings 2024').length, 1);
  assert.equal(texts('## What this means for clinical practice').length, 1);
});

test('a reference wrapped over two lines gives no checkable sentence, and a claim next to it still does', () => {
  const NL = String.fromCharCode(10);
  const ref = 'Leibovitzh H, Fliss Isakov N, Cohen NA. Journal of Dietary Supplements.' + NL + '2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
  assert.deepEqual(texts('Butyrate lowered calprotectin.' + NL + NL + ref), ['Butyrate lowered calprotectin.']);
  assert.deepEqual(texts('Butyrate lowered calprotectin.' + NL + NL + 'Leibovitzh H, Cohen NA. Journal of Dietary Supplements.' + NL + 'Calprotectin fell by 77% in 40 patients.').length, 4);
});
