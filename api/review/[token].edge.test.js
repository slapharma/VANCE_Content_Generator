import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';

process.env.JWT_SECRET = 'test-secret-32-chars-minimum-length!!';
const { default: handler } = await import('./[token].js');
const { buildApprovalToken } = await import('./send.js');
const { kv } = await import('../../lib/kv.js');
const { memoryKv, installKv, checkedItem, fakeRes } = await import('../../lib/factcheck/fixtures/enforce-helpers.js');

// Edge cases for the reviewer link under the fact-check gate. The "request changes" branch and
// the approve branch are different code paths: only the approve branch calls the gate.

let restore;
afterEach(() => restore?.());

const DRAFT = {
  id: 'c1', status: 'draft', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null,
  reviewers: ['r1'], approvals: [], rejections: [], requireAllApprovals: false,
};

async function vote({ item, action, mode, reviewerId = 'r1', body = {} }) {
  const store = memoryKv({ 'content:c1': item }, { mode });
  restore = installKv(kv, store);
  const token = await buildApprovalToken({ contentId: 'c1', reviewerId, action });
  const res = fakeRes();
  await handler({ method: 'POST', query: { token }, body }, res);
  return { store, out: res.out, saved: store.values.get('content:c1') };
}

describe('"request changes" link in enforce mode', () => {
  it('a request for changes on a draft with no report does not move the draft to in_review', async () => {
    const { saved } = await vote({ item: DRAFT, action: 'reject', mode: 'enforce', body: { comment: 'Please fix the dose.' } });
    assert.equal(saved.status, 'draft');
  });

  it('control: in shadow mode a request for changes on a draft moves it to in_review as before', async () => {
    const { saved } = await vote({ item: DRAFT, action: 'reject', mode: 'shadow', body: { comment: 'Please fix the dose.' } });
    assert.equal(saved.status, 'in_review');
  });

  it('a request for changes on a published item does not move it back to in_review (pre-existing: no gate is involved)', async () => {
    const published = { ...DRAFT, status: 'published' };
    const { saved } = await vote({ item: published, action: 'reject', mode: 'enforce', body: { comment: 'Please fix the dose.' } });
    assert.equal(saved.status, 'published');
  });
});

describe('approve link: the moves it makes', () => {
  it('a first approval on a draft with no report is refused with 409, and the draft stays a draft', async () => {
    const { out, store, saved } = await vote({ item: DRAFT, action: 'approve', mode: 'enforce' });
    assert.equal(out.code, 409);
    assert.equal(saved.status, 'draft');
    assert.deepEqual(saved.approvals, []);
    assert.deepEqual(store.writes, []);
  });

  it('a further approval on an item already approved, with no report, is recorded (it is not a forward move)', async () => {
    const approved = { ...DRAFT, status: 'approved', reviewers: ['r0', 'r1'], approvals: ['r0'] };
    const { out, saved } = await vote({ item: approved, action: 'approve', mode: 'enforce', reviewerId: 'r1' });
    assert.equal(out.code, 200);
    assert.deepEqual(saved.approvals, ['r0', 'r1']);
    assert.equal(saved.status, 'approved');
  });

  it('a first vote when two reviewers are needed is not a move to approved, so it is recorded (in_review stays in_review)', async () => {
    const twoNeeded = { ...DRAFT, status: 'in_review', reviewers: ['r1', 'r2'], requireAllApprovals: true };
    const { out, saved } = await vote({ item: twoNeeded, action: 'approve', mode: 'enforce', reviewerId: 'r1' });
    assert.equal(out.code, 200);
    assert.deepEqual(saved.approvals, ['r1']);
    assert.equal(saved.status, 'in_review');
  });

  // An old review link still works after a revision put the item back to 'draft'. A vote below
  // the threshold then moves 'draft' to 'in_review', which is a forward move and needs the gate.
  it('a vote below the threshold on a DRAFT with no report is refused: the draft does not become in_review', async () => {
    const twoNeededDraft = { ...DRAFT, reviewers: ['r1', 'r2'], requireAllApprovals: true };
    const { out, store, saved } = await vote({ item: twoNeededDraft, action: 'approve', mode: 'enforce', reviewerId: 'r1' });
    assert.equal(out.code, 409);
    assert.equal(saved.status, 'draft');
    assert.deepEqual(saved.approvals, []);
    assert.deepEqual(store.writes, []);
  });

  it('control: the same vote in shadow mode moves the draft to in_review as before', async () => {
    const twoNeededDraft = { ...DRAFT, reviewers: ['r1', 'r2'], requireAllApprovals: true };
    const { out, saved } = await vote({ item: twoNeededDraft, action: 'approve', mode: 'shadow', reviewerId: 'r1' });
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'in_review');
    assert.deepEqual(saved.approvals, ['r1']);
  });

  it('control: the same vote on a draft WITH a current passing report is recorded', async () => {
    const item = checkedItem({ ...DRAFT, reviewers: ['r1', 'r2'], requireAllApprovals: true });
    const { out, saved } = await vote({ item, action: 'approve', mode: 'enforce', reviewerId: 'r1' });
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'in_review');
  });

  it('a first vote on a draft with a current passing report is recorded and the item is approved', async () => {
    const item = checkedItem({ ...DRAFT, status: 'draft' });
    const { out, saved } = await vote({ item, action: 'approve', mode: 'enforce' });
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'approved');
  });
});
