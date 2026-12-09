// Phase 5b: slimFactCheck(fc, item) adds `stale` so the pipeline badge never shows a green pass
// for an article that changed after its check. The page cannot know this: the hashes are not sent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slimFactCheck } from './slim.js';
import { checkedItem, URL_HERO } from './fixtures/enforce-helpers.js';

const BASE = { id: 'c1', title: 'Calprotectin in colitis', body: 'Calprotectin fell by 35 percent in the active arm.', excerpt: 'Short.', category: 'clinical-reviews', heroImageUrl: null };

test('control: a current passing report is not stale', () => {
  const item = checkedItem(BASE);
  assert.equal(slimFactCheck(item.factCheck, item).stale, false);
});

test('an edited body makes a passing report stale', () => {
  const item = checkedItem(BASE);
  const edited = { ...item, body: item.body + ' A new sentence.' };
  assert.equal(slimFactCheck(edited.factCheck, edited).stale, true);
});

test('an edited title, excerpt or category makes a passing report stale', () => {
  const item = checkedItem(BASE);
  for (const change of [{ title: 'Other' }, { excerpt: 'Changed.' }, { category: 'gastro-living' }]) {
    const edited = { ...item, ...change };
    assert.equal(slimFactCheck(edited.factCheck, edited).stale, true, JSON.stringify(change));
  }
});

test('a changed hero address makes a passing report stale', () => {
  const item = checkedItem({ ...BASE, heroImageUrl: URL_HERO });
  assert.equal(slimFactCheck(item.factCheck, item).stale, false);
  const edited = { ...item, heroImageUrl: 'https://img.example/other.png' };
  assert.equal(slimFactCheck(edited.factCheck, edited).stale, true);
});

test('a text-only report (no hero area) is stale, as the gate refuses it', () => {
  const item = checkedItem(BASE);
  const areas = { ...item.factCheck.areas };
  delete areas.hero;
  const odd = { ...item, factCheck: { ...item.factCheck, areas } };
  assert.equal(slimFactCheck(odd.factCheck, odd).stale, true);
});

test('a corrected verdict is judged the same way', () => {
  const item = checkedItem(BASE, { verdict: 'corrected' });
  assert.equal(slimFactCheck(item.factCheck, item).stale, false);
  const edited = { ...item, body: 'Different.' };
  assert.equal(slimFactCheck(edited.factCheck, edited).stale, true);
});

test('a blocked report has no stale flag, and no item gives no stale flag', () => {
  const blocked = checkedItem(BASE, { verdict: 'blocked', reason: 'checks_failed' });
  assert.equal('stale' in slimFactCheck(blocked.factCheck, blocked), false);
  const item = checkedItem(BASE);
  assert.equal('stale' in slimFactCheck(item.factCheck), false);
});

test('the slim form still holds no hashes, checks or edits', () => {
  const item = checkedItem(BASE);
  const slim = slimFactCheck(item.factCheck, item);
  assert.deepEqual(Object.keys(slim).sort(), ['checkedAt', 'counts', 'mode', 'profile', 'reason', 'stale', 'verdict']);
});
