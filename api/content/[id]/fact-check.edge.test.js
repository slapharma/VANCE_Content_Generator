import assert from 'node:assert/strict';
import { describe, it, afterEach, mock } from 'node:test';
import { handler } from './fact-check.js';
import { memoryKv, checkedItem, fakeRes } from '../../../lib/factcheck/fixtures/enforce-helpers.js';
import { reportMatchesItem } from '../../../lib/factcheck/enforce.js';
import { FACTCHECK_MODE_KEY } from '../../../lib/factcheck/mode.js';

// Edge cases for POST /api/content/:id/fact-check. No source packet is stored in these tests, so a
// run that reaches the save gives a "blocked" report. A test that needs a pass says so.

const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });
const ITEM = {
  id: 'c1', status: 'in_review', title: 'Calprotectin in colitis',
  body: 'Calprotectin fell by 35 percent in the active arm.', category: 'clinical-reviews',
  model: 'test/model-a', heroImageUrl: null, heroImageType: null,
};

// A source packet in the shape the save path reads (the same shape the coder's endpoint test uses).
const SOURCE = {
  version: 1, kind: 'pubmed', sourceType: 'bibliography', title: 'A trial', url: null, doi: null, pmid: '98765', pmcid: null,
  citation: null, abstract: 'Calprotectin fell by 35 percent in the active arm.', rawText: 'Calprotectin fell by 35 percent in the active arm.',
  fullText: null, fullTextStatus: 'not_applicable', fetchedAt: '2026-01-01T00:00:00.000Z',
};

afterEach(() => mock.restoreAll());

// A verifier that records each call and answers with text that is not a verdict list.
function spyVerifier() {
  const calls = [];
  return { calls, verify: async prompt => { calls.push(prompt); return 'not json'; } };
}

const noNetwork = async url => { throw new Error(`network not allowed in this test: ${url}`); };

async function call({ store, query = { id: 'c1' }, body = {}, verifier = spyVerifier(), vision = spyVerifier(), beforeVerify } = {}) {
  mock.method(console, 'log', () => {});
  mock.method(console, 'warn', () => {});
  const res = fakeRes();
  const verify = beforeVerify ? async p => { await beforeVerify(); return verifier.verify(p); } : verifier.verify;
  await handler({ method: 'POST', query, headers: {}, body }, res, {
    store, currentUser: editor, fetchFn: noNetwork, verify, visionVerify: vision.verify,
  });
  return { out: res.out, verifier, vision };
}

describe('the id in the path', () => {
  for (const [label, query] of [
    ['".."', { id: '..' }],
    ['"a/b"', { id: 'a/b' }],
    ['an array', { id: ['c1'] }],
    ['an empty string', { id: '' }],
    ['101 characters', { id: 'x'.repeat(101) }],
    ['a space', { id: 'c 1' }],
    ['no query at all', null],
  ]) {
    it(`refuses an id that is ${label} with 400, and runs nothing`, async () => {
      const store = memoryKv({ 'content:c1': ITEM }, { mode: 'shadow' });
      const r = await call({ store, query });
      assert.equal(r.out.code, 400);
      assert.equal(r.verifier.calls.length, 0);
      assert.deepEqual(store.writes, []);
    });
  }

  it('accepts an id of exactly 100 characters and saves the report on that item', async () => {
    const id = 'x'.repeat(100);
    const item = { ...ITEM, id };
    const store = memoryKv({ [`content:${id}`]: item }, { mode: 'shadow' });
    const r = await call({ store, query: { id } });
    assert.equal(r.out.code, 200);
    assert.equal(r.out.body.cached, false);
    assert.equal(store.values.get(`content:${id}`).factCheck.verdict, 'blocked');
  });
});

describe('force must be exactly the boolean true', () => {
  const current = checkedItem(ITEM);

  for (const force of ['true', 1, 'yes']) {
    it(`force ${JSON.stringify(force)} does not force: the current report comes back cached, no model call`, async () => {
      const store = memoryKv({ 'content:c1': current }, { mode: 'shadow' });
      const r = await call({ store, body: { force } });
      assert.equal(r.out.code, 200);
      assert.equal(r.out.body.cached, true);
      assert.equal(r.verifier.calls.length, 0);
    });
  }

  it('a JSON string body that holds force: true is not read as a force', async () => {
    const store = memoryKv({ 'content:c1': current }, { mode: 'shadow' });
    const r = await call({ store, body: '{"force":true}' });
    assert.equal(r.out.body.cached, true);
    assert.equal(r.verifier.calls.length, 0);
  });
});

describe('the item changes during the run', () => {
  it('an item deleted while the check runs gives 404, and no report is written back for it', async () => {
    // A source packet is needed, or the text check returns before it reaches the verifier.
    const store = memoryKv({ 'content:c1': ITEM, 'factcheck:source:c1': SOURCE }, { mode: 'shadow' });
    const r = await call({ store, beforeVerify: () => { store.values.delete('content:c1'); } });
    assert.equal(r.out.code, 404);
    assert.deepEqual(store.writes.filter(([op, key]) => op === 'set' && key === 'content:c1'), []);
    assert.equal(store.values.has('content:c1'), false);
  });

  it('two requests for one item at the same time both answer 200, and the stored report matches the item', async () => {
    const store = memoryKv({ 'content:c1': ITEM }, { mode: 'shadow' });
    const [a, b] = await Promise.all([call({ store }), call({ store })]);
    assert.equal(a.out.code, 200);
    assert.equal(b.out.code, 200);
    const saved = store.values.get('content:c1');
    assert.equal(reportMatchesItem(saved).ok, true);
    assert.equal(saved.factCheck.verdict, 'blocked');
  });
});

describe('the store fails', () => {
  it('a KV set that throws gives 503 with a fixed code, and the stored item keeps no report', async () => {
    const store = memoryKv({ 'content:c1': ITEM }, { mode: 'shadow' });
    store.set = async () => { throw new Error('KV write failed: secret-token-123'); };
    const r = await call({ store });
    assert.equal(r.out.code, 503);
    assert.deepEqual(r.out.body, { error: 'fact_check_not_saved' });
    assert.equal(store.values.get('content:c1').factCheck, undefined);
  });

  it('a read error on the mode key does not switch the check off: it runs and answers 200', async () => {
    const store = memoryKv({ 'content:c1': ITEM });
    const realGet = store.get.bind(store);
    store.get = async key => { if (key === FACTCHECK_MODE_KEY) throw new Error('KV is down'); return realGet(key); };
    const r = await call({ store });
    assert.equal(r.out.code, 200);
    assert.notEqual(r.out.body.report, undefined);
  });

  it('a mode value of OFF in upper case is not "off": the check runs (fail closed), it is not a 409', async () => {
    const store = memoryKv({ 'content:c1': ITEM }, { mode: 'OFF' });
    const r = await call({ store });
    assert.equal(r.out.code, 200);
  });
});

describe('articles the text check cannot read', () => {
  it('an article with an empty body is saved as blocked, never pass, and the verifier is not called', async () => {
    const store = memoryKv({ 'content:c1': { ...ITEM, body: '' } }, { mode: 'shadow' });
    const r = await call({ store });
    assert.equal(r.out.code, 200);
    assert.equal(r.out.body.report.verdict, 'blocked');
    assert.equal(r.verifier.calls.length, 0);
  });

  it('an article whose body is only white space is saved as blocked', async () => {
    const store = memoryKv({ 'content:c1': { ...ITEM, body: ' \n\t  ' } }, { mode: 'shadow' });
    const r = await call({ store });
    assert.equal(r.out.body.report.verdict, 'blocked');
  });

  it('an article whose body is a number (not text) is saved as blocked', async () => {
    const store = memoryKv({ 'content:c1': { ...ITEM, body: 12345 } }, { mode: 'shadow' });
    const r = await call({ store });
    assert.equal(r.out.code, 200);
    assert.equal(r.out.body.report.verdict, 'blocked');
  });
});
