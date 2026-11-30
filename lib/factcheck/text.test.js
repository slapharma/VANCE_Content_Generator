import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, words, clip, splitSentences } from './text.js';

// Special characters are built from code points, so this file holds no escapes or invisible characters.
const L_STROKE = String.fromCharCode(0x142);
const SHARP_S = String.fromCharCode(0xdf);
const A_ACUTE = String.fromCharCode(0xe1);

test('fold lower-cases and removes accents', () => {
  assert.equal(fold('M' + A_ACUTE + 'lkov' + A_ACUTE), 'malkova');
});

test('fold returns an empty string for null and undefined', () => {
  assert.equal(fold(null), '');
  assert.equal(fold(undefined), '');
});

test('fold maps a stroked l to a plain l, so a name written either way folds the same', () => {
  assert.equal(fold(L_STROKE), 'l');
});

test('fold maps a sharp s to ss', () => {
  assert.equal(fold(SHARP_S), 'ss');
});

test('words pads the folded text with a space at each end and splits on punctuation', () => {
  assert.equal(words('Karlowicz, K.'), ' karlowicz k ');
});

test('words of an empty string is two spaces, so no needle matches it', () => {
  assert.equal(words(''), '  ');
});

test('clip returns the text unchanged when it is not longer than the limit', () => {
  assert.equal(clip('abc', 3), 'abc');
});

test('clip keeps only a prefix when the text is longer than the limit', () => {
  assert.equal(clip('abcdef', 3), 'abc');
});

test('clip of null returns an empty string', () => {
  assert.equal(clip(null, 5), '');
});

test('splitSentences of an empty line returns no sentences', () => {
  assert.deepEqual(splitSentences(''), []);
});

test('splitSentences breaks after a full stop followed by a space', () => {
  assert.deepEqual(splitSentences('One fell. Two rose.'), ['One fell.', 'Two rose.']);
});

test('splitSentences does not break inside a decimal number', () => {
  assert.deepEqual(splitSentences('The p value was 0.05 in total'), ['The p value was 0.05 in total']);
});

test('splitSentences keeps trailing text that has no full stop as its own sentence', () => {
  assert.deepEqual(splitSentences('One. Two'), ['One.', 'Two']);
});
