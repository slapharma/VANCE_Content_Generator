import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handler } from './[id].js';
import { memoryKv, checkedItem, contentWrites, fakeRes } from '../../lib/factcheck/fixtures/enforce-helpers.js';
import { FACTCHECK_MODE_KEY } from '../../lib/factcheck/mode.js';

// Edge cases for PUT /api/content/:id under the fact-check gate (Phase 5a). The store is injected.

const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });
const DRAFT = { id: 'c1', status: 'draft', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null };

function putWith(store) {
  return async (body, { raw } = {}) => {
    const res = fakeRes();
    await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: raw ?? body }, res, { store, currentUser: editor });
    return res.out;
  };
}

describe('PUT with a status that is not a move', () => {
  it('a status set to the status the item already has is not gated (no report needed)', async () => {
    const store = memoryKv({ 'content:c1': DRAFT }, { mode: 'enforce' });
    const out = await putWith(store)({ status: 'draft', title: 'Edited' });
    assert.equal(out.code, 200);
    assert.equal(store.values.get('content:c1').title, 'Edited');
  });

  it('an edit to a published item with no status change is saved (the report goes stale, nothing else)', async () => {
    const published = { ...DRAFT, status: 'published' };
    const store = memoryKv({ 'content:c1': published }, { mode: 'enforce' });
    const out = await putWith(store)({ status: 'published', body: 'A changed body with no report.' });
    assert.equal(out.code, 200);
    assert.equal(store.values.get('content:c1').body, 'A changed body with no report.');
  });

  it('a request with no body at all changes nothing but the timestamp and does not throw', async () => {
    const store = memoryKv({ 'content:c1': DRAFT }, { mode: 'enforce' });
    const out = await putWith(store)(undefined);
    assert.equal(out.code, 200);
    assert.equal(store.values.get('content:c1').status, 'draft');
    assert.equal(store.values.get('content:c1').body, DRAFT.body);
  });
});

describe('PUT that changes the item and the status together', () => {
  it('a title changed in the same request as a move to in_review makes the report stale', async () => {
    const store = memoryKv({ 'content:c1': checkedItem(DRAFT) }, { mode: 'enforce' });
    const out = await putWith(store)({ status: 'in_review', title: 'A new title nobody checked' });
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'title_changed');
    assert.deepEqual(store.writes, []);
  });

  it('a later PUT that only edits the body of an approved item makes the next move to scheduled refused', async () => {
    const store = memoryKv({ 'content:c1': { ...checkedItem(DRAFT), status: 'approved' } }, { mode: 'enforce' });
    const put = putWith(store);
    const first = await put({ body: 'Edited after approval.' });
    assert.equal(first.code, 200);
    const second = await put({ status: 'scheduled' });
    assert.equal(second.code, 409);
    assert.equal(second.body.reason, 'body_changed');
    assert.equal(store.values.get('content:c1').status, 'approved');
  });
});

describe('PUT and the stored report', () => {
  it('a client cannot clear the stored report by sending factCheck: null (the report is kept)', async () => {
    const original = checkedItem(DRAFT);
    const store = memoryKv({ 'content:c1': original }, { mode: 'enforce' });
    const out = await putWith(store)({ factCheck: null, title: 'Same report, new title nobody checked' });
    assert.equal(out.code, 200);
    assert.deepEqual(store.values.get('content:c1').factCheck, original.factCheck);
  });

  it('a __proto__ key in the body does not set a status and does not pollute Object.prototype', async () => {
    const store = memoryKv({ 'content:c1': DRAFT }, { mode: 'enforce' });
    const out = await putWith(store)(null, { raw: JSON.parse('{"__proto__":{"status":"in_review"}}') });
    assert.equal(out.code, 200);
    assert.equal(store.values.get('content:c1').status, 'draft');
    assert.equal({}.status, undefined);
  });

  it('a status that is an array is a 400 (not a valid transition), and nothing is written', async () => {
    const store = memoryKv({ 'content:c1': checkedItem(DRAFT) }, { mode: 'enforce' });
    const out = await putWith(store)({ status: ['in_review'] });
    assert.equal(out.code, 400);
    assert.deepEqual(store.writes, []);
  });
});

describe('PUT when the gate itself has trouble', () => {
  it('a read error on the mode key refuses a move to in_review with the reason no_report', async () => {
    const store = memoryKv({ 'content:c1': DRAFT });
    const realGet = store.get.bind(store);
    store.get = async key => {
      if (key === FACTCHECK_MODE_KEY) throw new Error('KV is down');
      return realGet(key);
    };
    const out = await putWith(store)({ status: 'in_review' });
    assert.equal(out.code, 409);
    assert.deepEqual(out.body, { error: 'fact_check_required', reason: 'no_report' });
    assert.deepEqual(contentWrites(store), []);
  });

  it('when the save throws after a passing gate, the error reaches the caller and the stored item is unchanged', async () => {
    const store = memoryKv({ 'content:c1': checkedItem(DRAFT) }, { mode: 'enforce' });
    store.set = async () => { throw new Error('KV write failed'); };
    const before = JSON.stringify(store.values.get('content:c1'));
    await assert.rejects(putWith(store)({ status: 'in_review' }), /KV write failed/);
    assert.equal(JSON.stringify(store.values.get('content:c1')), before);
  });
});
