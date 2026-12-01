import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';

process.env.JWT_SECRET = 'test-secret-32-chars-minimum-length!!';
const { default: handler } = await import('./index.js');
const { signSession } = await import('../../lib/auth.js');
const { kv } = await import('../../lib/kv.js');
const { memoryKv, installKv, checkedItem, contentWrites, fakeRes } = await import('../../lib/factcheck/fixtures/enforce-helpers.js');

// Phase 5a: the admin backfill (POST /api/content?action=backfill-review-sync) and the gate.
// A draft whose job has a vote is moved to in_review by the backfill. In enforce mode an item
// with no current passing report is skipped and counted.

const DRAFT = { id: 'c1', status: 'draft', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null, approvals: [], reviewers: [] };
const JOB = { id: 'j1', ruleId: 'r1', contentId: 'c1', status: 'pending_review', approvals: ['rev1'], rejections: [], reviewerIds: ['rev1'] };

let restore;
afterEach(() => restore?.());

async function backfill(item, mode, body = {}) {
  const store = memoryKv({
    'content:c1': item,
    'automation:job:j1': JOB,
    'automation:rule:r1': { id: 'r1', review: { mode: 'any' } },
    users: [{ id: 'u1', name: 'Admin', email: 'a@example.com', appRole: 'admin' }],
  }, { mode });
  store.lists.set('automation:jobs:index', ['j1']);
  restore = installKv(kv, store);
  const token = await signSession('u1');
  const res = fakeRes();
  await handler({ method: 'POST', query: { action: 'backfill-review-sync' }, headers: { cookie: `vance_session=${token}` }, body }, res);
  return { store, out: res.out, saved: store.values.get('content:c1') };
}

describe('admin backfill in enforce mode', () => {
  it('(a) an item with no report is skipped and counted; nothing is written to it', async () => {
    const { store, out, saved } = await backfill(DRAFT, 'enforce');
    assert.equal(out.code, 200);
    assert.equal(out.body.fixedCount, 0);
    assert.equal(out.body.factCheckRefusedCount, 1);
    assert.equal(out.body.skippedCount, 1);
    assert.equal(out.body.skipped[0].reason, 'fact_check_required: no_report');
    assert.deepEqual(contentWrites(store), []);
    assert.equal(saved.status, 'draft');
  });

  it('(b) a pass report for an older body is skipped and counted', async () => {
    const { store, out } = await backfill({ ...checkedItem(DRAFT), body: 'Edited after the check.' }, 'enforce');
    assert.equal(out.body.factCheckRefusedCount, 1);
    assert.equal(out.body.skipped[0].reason, 'fact_check_required: body_changed');
    assert.deepEqual(contentWrites(store), []);
  });

  it('(c) a current passing report is patched to in_review', async () => {
    const { out, saved } = await backfill(checkedItem(DRAFT), 'enforce');
    assert.equal(out.body.fixedCount, 1);
    assert.equal('factCheckRefusedCount' in out.body, false);
    assert.equal(saved.status, 'in_review');
  });

  it('(d) in shadow mode an item with no report is patched exactly as before, with no new key in the response', async () => {
    const { out, saved } = await backfill(DRAFT, 'shadow');
    assert.equal(out.body.fixedCount, 1);
    assert.deepEqual(Object.keys(out.body).sort(), ['dryRun', 'fixed', 'fixedCount', 'jobsScanned', 'skipped', 'skippedCount']);
    assert.equal(saved.status, 'in_review');
  });

  it('a dry run in enforce mode predicts the refusal and writes nothing', async () => {
    const { store, out } = await backfill(DRAFT, 'enforce', { dryRun: true });
    assert.equal(out.body.dryRun, true);
    assert.equal(out.body.factCheckRefusedCount, 1);
    assert.deepEqual(contentWrites(store), []);
  });

  it('an item that is already in_review is not a forward move and is still synced', async () => {
    const { out, saved } = await backfill({ ...DRAFT, status: 'in_review' }, 'enforce');
    assert.equal(out.body.fixedCount, 1);
    assert.equal(saved.status, 'in_review');
    assert.deepEqual(saved.approvals, ['rev1']);
  });
});
