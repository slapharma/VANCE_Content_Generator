import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import { chooseFactCheckRoute } from './run.js';
import { kv } from '../../kv.js';
import { memoryKv, installKv, checkedItem } from '../../factcheck/fixtures/enforce-helpers.js';

// Phase 5a: where a new article goes after generation. The end-to-end refusals are in run.test.js.

const BASE = { id: 'c1', status: 'draft', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null };
const REVIEW_RULE = { review: { required: true } };
const AUTO_RULE = { review: { required: false } };

let restore;
afterEach(() => restore?.());

// The route re-reads the stored item for the review branch, so the item is seeded in the store.
async function route(rule, item, mode) {
  const store = memoryKv({ 'content:c1': item }, { mode });
  restore = installKv(kv, store);
  return await chooseFactCheckRoute({ rule, content: item });
}

describe('chooseFactCheckRoute', () => {
  describe('review rule', () => {
    it('(a) enforce, no report: refused', async () => {
      assert.deepEqual(await route(REVIEW_RULE, BASE, 'enforce'), { route: 'review', refusedReason: 'no_report' });
    });
    it('(b) enforce, report for an older body: refused', async () => {
      const r = await route(REVIEW_RULE, { ...checkedItem(BASE), body: 'Edited after the check.' }, 'enforce');
      assert.equal(r.refusedReason, 'body_changed');
    });
    it('(c) enforce, current passing report: goes to review', async () => {
      assert.deepEqual(await route(REVIEW_RULE, checkedItem(BASE), 'enforce'), { route: 'review', refusedReason: null });
    });
    it('(c) enforce, a corrected report also goes to review', async () => {
      assert.deepEqual(await route(REVIEW_RULE, checkedItem(BASE, { verdict: 'corrected' }), 'enforce'), { route: 'review', refusedReason: null });
    });
    it('(d) shadow, no report: goes to review as before', async () => {
      assert.deepEqual(await route(REVIEW_RULE, BASE, 'shadow'), { route: 'review', refusedReason: null });
    });
    it('the stored item is the one checked: a stale stored report is refused even if the one in memory is good', async () => {
      const store = memoryKv({ 'content:c1': { ...checkedItem(BASE), body: 'Edited in storage.' } }, { mode: 'enforce' });
      restore = installKv(kv, store);
      const r = await chooseFactCheckRoute({ rule: REVIEW_RULE, content: checkedItem(BASE) });
      assert.equal(r.refusedReason, 'body_changed');
    });
  });

  describe('auto-publish rule', () => {
    it('(a) enforce, no report: refused (not sent to review: an unchecked article goes nowhere)', async () => {
      assert.deepEqual(await route(AUTO_RULE, BASE, 'enforce'), { route: 'auto', refusedReason: 'no_report' });
    });
    it('(b) enforce, report for an older body: refused', async () => {
      const r = await route(AUTO_RULE, { ...checkedItem(BASE), body: 'Edited after the check.' }, 'enforce');
      assert.equal(r.refusedReason, 'body_changed');
    });
    it('(c) enforce, current passing report: auto-publish', async () => {
      assert.deepEqual(await route(AUTO_RULE, checkedItem(BASE), 'enforce'), { route: 'auto', refusedReason: null });
    });
    // An auto-publish rule can have no reviewer, so a review job could wait for ever unseen.
    it('enforce, a corrected report on an auto-publish rule is refused and stays a draft', async () => {
      assert.deepEqual(await route(AUTO_RULE, checkedItem(BASE, { verdict: 'corrected' }), 'enforce'), { route: 'auto', refusedReason: 'needs_human_review' });
    });
    it('(d) shadow, no report: auto-publish as before', async () => {
      assert.deepEqual(await route(AUTO_RULE, BASE, 'shadow'), { route: 'auto', refusedReason: null });
    });
    it('mode off: auto-publish as before', async () => {
      assert.deepEqual(await route(AUTO_RULE, BASE, 'off'), { route: 'auto', refusedReason: null });
    });
    it('shadow, a corrected report still auto-publishes (shadow changes nothing)', async () => {
      assert.deepEqual(await route(AUTO_RULE, checkedItem(BASE, { verdict: 'corrected' }), 'shadow'), { route: 'auto', refusedReason: null });
    });
  });
});
