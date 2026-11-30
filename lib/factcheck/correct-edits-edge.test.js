import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeSentence, replaceSentence } from './correct.js';

// Each case states the exact body that must come back. Every line that is not the edited one must
// come back byte for byte, with no empty list mark, no heading left without its text, and no double
// blank line.

// ── Position in the body ──────────────────────────────────────────────────

test('removing the first line with no blank line after it leaves the rest of the body', () => {
  assert.equal(removeSentence('Bad one.\nGood.', 'Bad one.').body, 'Good.');
});

test('removing the last list item with no final line break leaves the list without a trailing blank', () => {
  assert.equal(removeSentence('- A.\n- Bad.', 'Bad.').body, '- A.');
});

test('removing the last list item with a final line break keeps one final line break', () => {
  assert.equal(removeSentence('- A.\n- Bad.\n', 'Bad.').body, '- A.\n');
});

test('removing the only item of a list between two blank lines leaves one blank line', () => {
  assert.equal(removeSentence('Intro.\n\n- Bad only.\n\nAfter.', 'Bad only.').body, 'Intro.\n\nAfter.');
});

test('removing the only item of a list at the start of the body leaves the rest', () => {
  assert.equal(removeSentence('- Bad only.\n\nAfter.', 'Bad only.').body, 'After.');
});

test('removing the only sentence under a heading keeps the heading and one blank line', () => {
  assert.equal(removeSentence('## Heading\n\nBad.\n\nNext.', 'Bad.').body, '## Heading\n\nNext.');
});

test('removing the only sentence under a heading at the end of the body leaves the heading alone', () => {
  assert.equal(removeSentence('## Heading\n\nBad.', 'Bad.').body, '## Heading');
});

// ── Markup: list items, blockquotes, tables ───────────────────────────────

test('removing one bullet of three leaves the other two bullets byte-identical', () => {
  assert.equal(removeSentence('- A.\n- Bad.\n- C.', 'Bad.').body, '- A.\n- C.');
});

test('removing a sentence from a numbered list item removes the whole item', () => {
  assert.equal(removeSentence('1. A.\n2. Bad.\n3. C.', 'Bad.').body, '1. A.\n3. C.');
});

test('removing the only sentence of a blockquote line removes the line with its ">" mark', () => {
  assert.equal(removeSentence('> Bad.\n> Keep.', 'Bad.').body, '> Keep.');
});

test('removing the last row of a table leaves the header and rule', () => {
  const table = '| a | b |\n|---|---|\n| 1 | 2 |';
  assert.equal(removeSentence(table, '| 1 | 2 |').body, '| a | b |\n|---|---|');
});

test('removing the table header row is refused, with the reason', () => {
  const r = removeSentence('| a | b |\n|---|---|\n| 1 | 2 |', '| a | b |');
  assert.equal(r.ok, false);
  assert.match(r.why, /header row/);
});

test('replacing a table row keeps the rows around it unchanged', () => {
  const table = '| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |';
  assert.equal(replaceSentence(table, '| 1 | 2 |', '| 1 | 9 |').body, '| a | b |\n|---|---|\n| 1 | 9 |\n| 3 | 4 |');
});

// ── Same text in more than one place ──────────────────────────────────────

test('a sentence that is a prefix of a longer sentence on its line leaves the longer sentence intact', () => {
  assert.equal(removeSentence('Adverse events were mild. Really.', 'Adverse events were mild.').body, 'Really.');
});

test('a sentence that is a prefix of an earlier line removes only the line that is exactly it', () => {
  const body = 'Calprotectin fell by 35 percent.\n\nCalprotectin fell.';
  assert.equal(removeSentence(body, 'Calprotectin fell.').body, 'Calprotectin fell by 35 percent.');
});

test('a sentence that is once a standalone line and once inside a longer sentence is refused (not found exactly once)', () => {
  const r = removeSentence('Mild.\n\nVery Mild.', 'Mild.');
  assert.equal(r.ok, false);
  assert.match(r.why, /exactly once/);
});

test('replacing a sentence that occurs twice is refused and does not change the body', () => {
  const r = replaceSentence('Same.\n\nSame.', 'Same.', 'New.');
  assert.equal(r.ok, false);
});

test('a replacement with "$&" or "$1" is inserted as plain text', () => {
  assert.equal(replaceSentence('A one.', 'A one.', 'Price $& or $1 more.').body, 'Price $& or $1 more.');
});

// ── Line endings ──────────────────────────────────────────────────────────

test('removing a middle line from a CRLF body keeps every other line ending', () => {
  assert.equal(removeSentence('A.\r\nBad.\r\nC.', 'Bad.').body, 'A.\r\nC.');
});

test('removing a middle paragraph from a CRLF body keeps the CRLF blank lines', () => {
  assert.equal(removeSentence('A.\r\n\r\nBad.\r\n\r\nC.', 'Bad.').body, 'A.\r\n\r\nC.');
});

test('removing the last line of a CRLF body that ends with a CRLF keeps the CRLF of the line before it', () => {
  assert.equal(removeSentence('A.\r\n\r\nBad.\r\n', 'Bad.').body, 'A.\r\n');
});

test('removing the last sentence of a CRLF paragraph keeps the CRLF of that paragraph line', () => {
  assert.equal(removeSentence('A one. Bad two.\r\nNext.', 'Bad two.').body, 'A one.\r\nNext.');
});

// ── Spacing inside a paragraph ────────────────────────────────────────────

test('removing the first sentence of a list item keeps the list mark and the next sentence', () => {
  assert.equal(removeSentence('- A one. B two.', 'A one.').body, '- B two.');
});

test('removing the first sentence of a blockquote keeps the ">" mark', () => {
  assert.equal(removeSentence('> A one. B two.', 'A one.').body, '> B two.');
});

test('removing the first sentence of an indented line keeps its indent', () => {
  assert.equal(removeSentence('  Bad. Keep.', 'Bad.').body, '  Keep.');
});

// ── Missing text and missing body ─────────────────────────────────────────

test('removing a sentence that is not in the body is refused and names the reason', () => {
  const r = removeSentence('A one.\n\nB two.', 'C three.');
  assert.equal(r.ok, false);
  assert.match(r.why, /exactly once/);
});

test('removing from an empty body is refused', () => {
  assert.equal(removeSentence('', 'Bad.').ok, false);
});

test('removing the only sentence of the body leaves an empty body', () => {
  assert.equal(removeSentence('Bad claim here.', 'Bad claim here.').body, '');
});

test('removing the only sentence of a body with one final line break leaves an empty body', () => {
  assert.equal(removeSentence('Bad claim here.\n', 'Bad claim here.').body, '');
});
