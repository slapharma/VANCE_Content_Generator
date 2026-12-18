import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import handler from './index.js';
import { kv } from '../../lib/kv.js';
import { memoryKv, installKv, checkedItem, fakeRes } from '../../lib/factcheck/fixtures/enforce-helpers.js';

// Phase 5a: /api/schedule and the fact-check gate.

const APPROVED = { id: 'c1', status: 'approved', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null };
const WHEN = new Date(Date.now() + 86400000).toISOString();

let restore;
afterEach(() => restore?.());

async function schedule(item, mode) {
  const store = memoryKv({ 'content:c1': item }, { mode });
  restore = installKv(kv, store);
  const res = fakeRes();
  await handler({ method: 'POST', body: { contentId: 'c1', scheduledAt: WHEN } }, res);
  return { store, out: res.out, saved: store.values.get('content:c1') };
}

describe('POST /api/schedule in enforce mode', () => {
  it('(a) an item with no report is refused with 409 and nothing is written', async () => {
    const { store, out } = await schedule(APPROVED, 'enforce');
    assert.equal(out.code, 409);
    assert.deepEqual(out.body, { error: 'fact_check_required', reason: 'no_report' });
    assert.deepEqual(store.writes, []);
  });

  it('(b) a pass report for an older body is refused and nothing is written', async () => {
    const { store, out } = await schedule({ ...checkedItem(APPROVED), body: 'Edited after the check.' }, 'enforce');
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'body_changed');
    assert.deepEqual(store.writes, []);
  });

  it('(c) a current passing report is scheduled', async () => {
    const { out, saved } = await schedule(checkedItem(APPROVED), 'enforce');
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'scheduled');
    assert.equal(saved.scheduledAt, WHEN);
  });

  it('(d) in shadow mode an item with no report is scheduled exactly as before', async () => {
    const { out, saved } = await schedule(APPROVED, 'shadow');
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'scheduled');
    assert.equal(out.body.status, 'scheduled');
    assert.equal('factCheck' in out.body, false);
  });

  it('a status or date error is still a 400 before the gate', async () => {
    const store = memoryKv({ 'content:c1': { ...APPROVED, status: 'draft' } }, { mode: 'enforce' });
    restore = installKv(kv, store);
    const res = fakeRes();
    await handler({ method: 'POST', body: { contentId: 'c1', scheduledAt: WHEN } }, res);
    assert.equal(res.out.code, 400);
  });
});
