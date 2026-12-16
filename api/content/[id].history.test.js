import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handler } from './[id].js';
import { memoryKv, fakeRes } from '../../lib/factcheck/fixtures/enforce-helpers.js';

// The fact-check history is written by the server only. PUT must not replace or clear it, and a
// signed-out GET must not show it (it names who ran and approved each step).

const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });
const anon = async () => null;

const STORED_HISTORY = [
  { type: 'check', at: '2026-12-16T10:00:00.000Z', actor: 'Editor', verdict: 'blocked', profile: 'strict', bodyHash: 'h1', reason: 'checks_failed', failed: [{ id: 'claims.unsupported', area: 'claims', defect: 3 }] },
];
const ITEM = {
  id: 'c1', status: 'in_review', title: 'Calprotectin trial', body: 'Calprotectin fell by 35 percent.',
  category: 'clinical-reviews', factCheckHistory: STORED_HISTORY,
};

describe('PUT /api/content/:id and the fact-check history', () => {
  it('a client-sent factCheckHistory does not replace the stored history', async () => {
    const store = memoryKv({ 'content:c1': ITEM }, { mode: 'shadow' });
    const res = fakeRes();
    const forged = [{ type: 'fix_applied', at: 'FORGED', actor: 'Forger', edits: 0, removals: 0 }];
    await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'A new title', factCheckHistory: forged } }, res, { store, currentUser: editor });
    assert.equal(res.out.code, 200);
    const saved = store.values.get('content:c1');
    assert.equal(saved.title, 'A new title', 'control: the same PUT did save the title');
    assert.deepEqual(saved.factCheckHistory, STORED_HISTORY);
  });

  it('a client-sent empty factCheckHistory does not clear the stored history', async () => {
    const store = memoryKv({ 'content:c1': ITEM }, { mode: 'shadow' });
    const res = fakeRes();
    await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'A new title', factCheckHistory: [] } }, res, { store, currentUser: editor });
    assert.equal(res.out.code, 200);
    assert.deepEqual(store.values.get('content:c1').factCheckHistory, STORED_HISTORY);
  });
});

describe('GET /api/content/:id and the fact-check history', () => {
  it('a signed-out caller gets the item without factCheckHistory, and the rest of the item', async () => {
    const store = memoryKv({ 'content:c1': ITEM }, { mode: 'shadow' });
    const res = fakeRes();
    await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: anon });
    assert.equal(res.out.code, 200);
    assert.equal('factCheckHistory' in res.out.body, false, 'the history is not sent to a signed-out caller');
    assert.equal(res.out.body.title, 'Calprotectin trial', 'control: the rest of the item is sent');
  });

  it('a signed-in caller gets the stored factCheckHistory', async () => {
    const store = memoryKv({ 'content:c1': ITEM }, { mode: 'shadow' });
    const res = fakeRes();
    await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: editor });
    assert.equal(res.out.code, 200);
    assert.deepEqual(res.out.body.factCheckHistory, STORED_HISTORY);
  });
});
