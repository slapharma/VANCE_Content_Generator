import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTitle, titleToChecks } from './title.js';

const ARTICLE_TITLE = 'Calprotectin cures colitis';

test('validateTitle accepts ok, wrong_paper and overstated verdicts', () => {
  for (const verdict of ['ok', 'wrong_paper', 'overstated']) {
    const out = validateTitle({ v: verdict, q: '', detail: '' });
    assert.equal(out.ok, true);
    assert.equal(out.title.verdict, verdict);
  }
});

test('validateTitle rejects a missing title object', () => {
  assert.deepEqual(validateTitle(null), { ok: false, reason: 'title is not an object' });
});

test('validateTitle rejects a title that is an array', () => {
  assert.deepEqual(validateTitle(['ok']), { ok: false, reason: 'title is not an object' });
});

test('validateTitle rejects an unknown verdict', () => {
  assert.deepEqual(validateTitle({ v: 'great', q: '', detail: '' }), { ok: false, reason: 'title has an unknown verdict' });
});

test('validateTitle rejects a quote that is a number', () => {
  assert.deepEqual(validateTitle({ v: 'ok', q: 7, detail: '' }), { ok: false, reason: 'the title quote is not text' });
});

test('validateTitle rejects a detail that is a number', () => {
  assert.deepEqual(validateTitle({ v: 'ok', q: '', detail: 7 }), { ok: false, reason: 'the title detail is not text' });
});

test('validateTitle treats missing quote and detail as empty text', () => {
  const out = validateTitle({ v: 'ok' });
  assert.deepEqual(out.title, { verdict: 'ok', quote: '', detail: '' });
});

test('validateTitle cuts the detail to 400 characters and the quote to 800', () => {
  const out = validateTitle({ v: 'overstated', q: 'q'.repeat(2000), detail: 'd'.repeat(1000) });
  assert.equal(out.title.quote.length, 800);
  assert.equal(out.title.detail.length, 400);
});

test('titleToChecks maps wrong_paper to a defect 1 failure that carries the quote', () => {
  const [check] = titleToChecks({ verdict: 'wrong_paper', quote: 'a different trial', detail: 'About another study.' }, ARTICLE_TITLE);
  assert.equal(check.id, 'title.verifier');
  assert.equal(check.result, 'fail');
  assert.equal(check.defect, 1);
  assert.equal(check.detail, 'About another study.');
  assert.equal(check.quote, 'a different trial');
  assert.equal(check.excerpt, ARTICLE_TITLE);
});

test('titleToChecks gives a default detail when wrong_paper has none', () => {
  const [check] = titleToChecks({ verdict: 'wrong_paper', quote: '', detail: '' }, ARTICLE_TITLE);
  assert.equal(check.detail, 'The title is about a different paper than the source.');
  assert.equal(check.quote, null);
});

test('titleToChecks maps overstated to a defect 2 failure', () => {
  const [check] = titleToChecks({ verdict: 'overstated', quote: 'a pilot study', detail: 'Says cure.' }, ARTICLE_TITLE);
  assert.equal(check.result, 'fail');
  assert.equal(check.defect, 2);
  assert.equal(check.detail, 'Says cure.');
});

test('titleToChecks maps ok to a pass with no defect', () => {
  const [check] = titleToChecks({ verdict: 'ok', quote: '', detail: '' }, ARTICLE_TITLE);
  assert.equal(check.result, 'pass');
  assert.equal(check.defect, null);
  assert.equal(check.detail, 'The title fits the source.');
});

test('titleToChecks with no article title leaves the excerpt empty', () => {
  const [check] = titleToChecks({ verdict: 'ok', quote: '', detail: '' }, '');
  assert.equal(check.excerpt, null);
});
