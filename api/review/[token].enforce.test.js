import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';

process.env.JWT_SECRET = 'test-secret-32-chars-minimum-length!!';
const { default: handler } = await import('./[token].js');
const { buildApprovalToken } = await import('./send.js');
const { kv } = await import('../../lib/kv.js');
const { memoryKv, installKv, checkedItem, contentWrites, fakeRes } = await import('../../lib/factcheck/fixtures/enforce-helpers.js');

// Phase 5a: a reviewer's approval link and the fact-check gate.

const IN_REVIEW = {
  id: 'c1', status: 'in_review', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null,
  reviewers: ['r1'], approvals: [], rejections: [], requireAllApprovals: false,
};

let restore;
afterEach(() => restore?.());

async function approve(item, mode) {
  const store = memoryKv({ 'content:c1': item }, { mode });
  restore = installKv(kv, store);
  const token = await buildApprovalToken({ contentId: 'c1', reviewerId: 'r1', action: 'approve' });
  const res = fakeRes();
  await handler({ method: 'POST', query: { token }, body: {} }, res);
  return { store, out: res.out, saved: store.values.get('content:c1') };
}

describe('reviewer approval POST in enforce mode', () => {
  it('(a) an approval that would approve an item with no report is refused (409) and nothing is written', async () => {
    const { store, out } = await approve(IN_REVIEW, 'enforce');
    assert.equal(out.code, 409);
    assert.match(out.body, /Fact check required/);
    assert.deepEqual(store.writes, []);
  });

  it('(b) a pass report for an older body is refused and the vote is not recorded', async () => {
    const { store, out, saved } = await approve({ ...checkedItem(IN_REVIEW), body: 'Edited after the check.' }, 'enforce');
    assert.equal(out.code, 409);
    assert.deepEqual(store.writes, []);
    assert.deepEqual(saved.approvals, []);
  });

  it('(c) a current passing report: the vote is recorded and the item is approved', async () => {
    const { out, saved } = await approve(checkedItem(IN_REVIEW), 'enforce');
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'approved');
    assert.deepEqual(saved.approvals, ['r1']);
  });

  it('(d) in shadow mode an item with no report is approved exactly as before', async () => {
    const { out, saved } = await approve(IN_REVIEW, 'shadow');
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'approved');
    assert.deepEqual(saved.approvals, ['r1']);
    assert.equal('factCheck' in saved, false);
  });

  it('a vote that does not approve the item yet (two reviewers needed) is not a forward move and is recorded', async () => {
    const two = { ...IN_REVIEW, reviewers: ['r1', 'r2'], requireAllApprovals: true };
    const { out, saved } = await approve(two, 'enforce');
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'in_review');
    assert.deepEqual(saved.approvals, ['r1']);
  });

  it('with mode off an item with no report is approved', async () => {
    const { out, saved } = await approve(IN_REVIEW, 'off');
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'approved');
  });

  it('a refused vote can be made again once the item has a current report', async () => {
    const first = await approve(IN_REVIEW, 'enforce');
    assert.equal(first.out.code, 409);
    const again = await approve(checkedItem(IN_REVIEW), 'enforce');
    assert.equal(again.out.code, 200);
    assert.equal(contentWrites(again.store).length, 1);
  });
});
