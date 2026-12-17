import assert from 'node:assert/strict';
import { describe, it, afterEach, mock } from 'node:test';
import handler from './approve.js';
import { kv } from '../../kv.js';
import { memoryKv, installKv, checkedItem, contentWrites, fakeRes } from '../../factcheck/fixtures/enforce-helpers.js';

// Phase 5a: the automation approve handler (email link, manual and timeout approvals) and the
// fact-check gate. The vote that meets the threshold moves the content item to 'approved' and
// then calls /api/publish. A refused vote writes nothing and calls nothing.

const CONTENT = { id: 'c1', status: 'in_review', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null, approvals: [] };
const JOB = { id: 'j1', ruleId: 'r1', contentId: 'c1', status: 'pending_review', approvals: [], rejections: [], reviewerIds: [] };
const auth = {
  currentUser: async () => ({ appRole: 'content' }),
  env: { JWT_SECRET: 'test-approval-secret', CRON_SECRET: 'test-cron-secret' },
};

let restore;
afterEach(() => { restore?.(); mock.restoreAll(); });

async function approve(content, mode, { rule = { id: 'r1', name: 'Rule', review: { mode: 'any' }, publish: { wordpress: true } }, job = JOB } = {}) {
  const store = memoryKv({ 'content:c1': content, 'automation:job:j1': job, 'automation:rule:r1': rule }, { mode });
  restore = installKv(kv, store);
  const fetched = [];
  mock.method(globalThis, 'fetch', async (url) => { fetched.push(String(url)); return { ok: true, status: 200, json: async () => ({}) }; });
  const res = fakeRes();
  await handler({ method: 'POST', query: {}, body: { jobId: 'j1', action: 'approve', channel: 'manual' } }, res, auth);
  return { store, fetched, out: res.out, savedContent: store.values.get('content:c1'), savedJob: store.values.get('automation:job:j1') };
}

describe('automation approve in enforce mode', () => {
  it('(a) an approval of an item with no report is refused (409): nothing is written and nothing is published', async () => {
    const { store, fetched, out, savedJob } = await approve(CONTENT, 'enforce');
    assert.equal(out.code, 409);
    assert.deepEqual(out.body, { error: 'fact_check_required', reason: 'no_report' });
    assert.deepEqual(fetched, []);
    assert.deepEqual(contentWrites(store), []);
    assert.equal(savedJob.status, 'pending_review');
    assert.deepEqual(savedJob.approvals, []);
  });

  it('(b) a pass report for an older body is refused: the job stays open and no publish call is made', async () => {
    const { store, fetched, out, savedJob } = await approve({ ...checkedItem(CONTENT), body: 'Edited after the check.' }, 'enforce');
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'body_changed');
    assert.deepEqual(fetched, []);
    assert.deepEqual(contentWrites(store), []);
    assert.equal(savedJob.status, 'pending_review');
  });

  it('(c) a current passing report: the content is approved and the publish call is made', async () => {
    const { fetched, out, savedContent, savedJob } = await approve(checkedItem(CONTENT), 'enforce');
    assert.equal(out.code, 200);
    assert.equal(savedContent.status, 'approved');
    assert.equal(savedJob.status, 'published');
    assert.equal(fetched.filter(u => u.endsWith('/api/publish')).length, 1);
  });

  it('(d) in shadow mode an item with no report is approved and published exactly as before', async () => {
    const { fetched, out, savedContent, savedJob } = await approve(CONTENT, 'shadow');
    assert.equal(out.code, 200);
    assert.deepEqual(out.body, { status: 'approved', jobId: 'j1' });
    assert.equal(savedContent.status, 'approved');
    assert.equal(savedJob.status, 'published');
    assert.equal(fetched.filter(u => u.endsWith('/api/publish')).length, 1);
    assert.equal('factCheck' in savedContent, false);
  });

  it('a first vote on a DRAFT item (a move to in_review) is also checked', async () => {
    const needsTwo = { id: 'r1', name: 'Rule', review: { mode: 'all' }, publish: { wordpress: false } };
    const job = { ...JOB, reviewerIds: ['a', 'b'] };
    const refused = await approve({ ...CONTENT, status: 'draft' }, 'enforce', { rule: needsTwo, job });
    assert.equal(refused.out.code, 409);
    assert.equal(refused.savedContent.status, 'draft');
    assert.deepEqual(contentWrites(refused.store), []);
    const allowed = await approve(checkedItem({ ...CONTENT, status: 'draft' }), 'enforce', { rule: needsTwo, job });
    assert.equal(allowed.out.code, 200);
    assert.equal(allowed.savedContent.status, 'in_review');
  });

  it('a partial vote on an item that is already in_review is not a forward move and is recorded', async () => {
    const needsTwo = { id: 'r1', name: 'Rule', review: { mode: 'all' }, publish: { wordpress: false } };
    const { out, savedJob } = await approve(CONTENT, 'enforce', { rule: needsTwo, job: { ...JOB, reviewerIds: ['a', 'b'] } });
    assert.equal(out.code, 200);
    assert.equal(out.body.status, 'pending_review');
    assert.deepEqual(savedJob.approvals, ['manual']);
  });

  it('a timeout approval is refused the same way, and the job stays pending', async () => {
    const store = memoryKv({ 'content:c1': CONTENT, 'automation:job:j1': JOB, 'automation:rule:r1': { id: 'r1', review: { mode: 'any' } } }, { mode: 'enforce' });
    restore = installKv(kv, store);
    const res = fakeRes();
    await handler({ method: 'POST', query: {}, headers: { authorization: 'Bearer test-cron-secret' }, body: { jobId: 'j1', action: 'approve', channel: 'timeout' } }, res, auth);
    assert.equal(res.out.code, 409);
    assert.equal(store.values.get('automation:job:j1').status, 'pending_review');
  });

  it('an item that is already approved or scheduled, with no report, is not refused: the vote moves nothing forward', async () => {
    for (const status of ['approved', 'scheduled']) {
      const { out, savedJob } = await approve({ ...CONTENT, status }, 'enforce', { rule: { id: 'r1', name: 'Rule', review: { mode: 'any' }, publish: { wordpress: false } } });
      assert.equal(out.code, 200, status);
      assert.equal(savedJob.status, 'approved', status);
    }
  });

  it('a rejection is not gated', async () => {
    const store = memoryKv({ 'content:c1': CONTENT, 'automation:job:j1': JOB, 'automation:rule:r1': { id: 'r1', review: { mode: 'any' } } }, { mode: 'enforce' });
    restore = installKv(kv, store);
    const res = fakeRes();
    await handler({ method: 'POST', query: {}, body: { jobId: 'j1', action: 'reject', channel: 'manual' } }, res, auth);
    assert.notEqual(res.out.code, 409);
  });
});
