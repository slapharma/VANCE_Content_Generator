import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';

process.env.JWT_SECRET = 'test-secret-32-chars-minimum-length!!';
const { default: handler } = await import('./index.js');
const { default: schedule } = await import('../schedule/index.js');
const { signSession } = await import('../../lib/auth.js');
const { kv } = await import('../../lib/kv.js');
const { memoryKv, installKv, fakeRes } = await import('../../lib/factcheck/fixtures/enforce-helpers.js');

// The fact-check history names the people who ran and approved each step. The list and the
// schedule route have no sign-in, so a caller without a session must never receive it.

const HISTORY = [{ type: 'check', at: '2026-12-16T10:00:00.000Z', actor: 'Secret Person', verdict: 'blocked', failed: [] }];
const ITEM = { id: 'c1', status: 'approved', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'ibd-living', heroImageUrl: null, factCheckHistory: HISTORY };

let restore;
afterEach(() => restore?.());

async function list(query, signedIn) {
  const store = memoryKv({ 'content:c1': ITEM, users: [{ id: 'u1', name: 'Admin', email: 'a@example.com', appRole: 'admin' }] }, { mode: 'shadow' });
  store.lists.set('content:index', ['c1']);
  restore = installKv(kv, store);
  const headers = signedIn ? { cookie: `vance_session=${await signSession('u1')}` } : {};
  const res = fakeRes();
  await handler({ method: 'GET', query, headers }, res);
  return res.out;
}

describe('GET /api/content and the fact-check history', () => {
  it('a signed-out caller gets no history from the plain list', async () => {
    const out = await list({}, false);
    assert.equal(out.code, 200);
    assert.equal(out.body.length, 1);
    assert.equal('factCheckHistory' in out.body[0], false);
    assert.ok(!JSON.stringify(out.body).includes('Secret Person'));
  });

  it('a signed-out caller gets no history from the slim list', async () => {
    const out = await list({ slim: '1' }, false);
    assert.ok(!JSON.stringify(out.body).includes('Secret Person'));
  });

  it('control: a signed-in caller gets the history from the plain list', async () => {
    const out = await list({}, true);
    assert.deepEqual(out.body[0].factCheckHistory, HISTORY);
  });
});

describe('POST /api/schedule and the fact-check history', () => {
  it('the answer holds no history, and the stored item keeps it', async () => {
    const store = memoryKv({ 'content:c1': ITEM }, { mode: 'shadow' });
    restore = installKv(kv, store);
    const res = fakeRes();
    await schedule({ method: 'POST', body: { contentId: 'c1', scheduledAt: new Date(Date.now() + 86400000).toISOString() } }, res);
    assert.equal(res.out.code, 200);
    assert.equal('factCheckHistory' in res.out.body, false);
    assert.deepEqual(store.values.get('content:c1').factCheckHistory, HISTORY);
  });
});
