import assert from 'node:assert/strict';
import { describe, it, afterEach, mock } from 'node:test';
import { handler } from './fact-check.js';
import { memoryKv, checkedItem, fakeRes } from '../../../lib/factcheck/fixtures/enforce-helpers.js';
import { reportMatchesItem } from '../../../lib/factcheck/enforce.js';
import { sha256 } from '../../../lib/factcheck/gate.js';

// POST /api/content/:id/fact-check. The store, the session, the verifier and the network are injected.

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ITEM = {
  id: 'c1', status: 'in_review', title: 'Calprotectin in colitis',
  body: '# Calprotectin in colitis\n\nCalprotectin fell by 35 percent in the active arm. The trial enrolled 120 adults.',
  category: 'clinical-reviews', model: 'test/model-a', heroImageUrl: PNG, heroImageType: 'ai', excerpt: 'x',
};
const PACKET = {
  version: 1, kind: 'pubmed', sourceType: 'bibliography', title: 'A trial', url: null, doi: null, pmid: '98765', pmcid: null,
  citation: null, abstract: 'Calprotectin fell by 35 percent in the active arm. 120 adults were enrolled.',
  rawText: 'Calprotectin fell by 35 percent in the active arm. 120 adults were enrolled.', fullText: null, fullTextStatus: 'not_applicable', fetchedAt: '2026-01-01T00:00:00.000Z',
};

const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });
const reader = async () => ({ id: 'u3', name: 'Reader', appRole: 'user' });
const anon = async () => null;

afterEach(() => mock.restoreAll());

// A verifier that records its calls and gives an answer that is not a verdict list.
function spyVerifier(answer = 'not json') {
  const calls = [];
  const verify = async (prompt) => { calls.push(prompt); if (answer instanceof Error) throw answer; return answer; };
  return { calls, verify };
}

async function post({ item = ITEM, mode = 'shadow', body = {}, user = editor, method = 'POST', id = 'c1', verifier = spyVerifier(), vision = spyVerifier(), packet = PACKET, store } = {}) {
  const kvStore = store || memoryKv({ [`content:${id}`]: item, ...(packet ? { 'factcheck:source:c1': packet } : {}) }, { mode });
  const net = [];
  const fetchFn = async (url) => { net.push(String(url)); throw new Error('no network in this test'); };
  const res = fakeRes();
  mock.method(console, 'log', () => {});
  mock.method(console, 'warn', () => {});
  await handler({ method, query: { id }, headers: {}, body }, res, { store: kvStore, currentUser: user, fetchFn, verify: verifier.verify, visionVerify: vision.verify });
  return { store: kvStore, out: res.out, verifier, vision, net, saved: kvStore.values.get(`content:${id}`) };
}

describe('sign-in and request checks', () => {
  it('refuses a caller who is not signed in: no model call, nothing written', async () => {
    const r = await post({ user: anon });
    assert.equal(r.out.code, 401);
    assert.equal(r.verifier.calls.length, 0);
    assert.deepEqual(r.store.writes, []);
  });

  it('refuses a signed-in user without the admin or content role', async () => {
    const r = await post({ user: reader });
    assert.equal(r.out.code, 403);
    assert.equal(r.verifier.calls.length, 0);
    assert.deepEqual(r.store.writes, []);
  });

  it('control: the same request from a content user runs', async () => {
    const r = await post({});
    assert.equal(r.out.code, 200);
    assert.equal(r.verifier.calls.length, 1);
  });

  it('answers 405 to every method but POST, and does nothing', async () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
      const r = await post({ method });
      assert.equal(r.out.code, 405, method);
      assert.equal(r.verifier.calls.length, 0);
      assert.deepEqual(r.store.writes, []);
    }
  });

  it('refuses an id that is not a plain id (400) and an unknown id (404)', async () => {
    for (const id of ['../x', 'a b', 'a/b', '', 'x'.repeat(101)]) {
      const r = await post({ id });
      assert.equal(r.out.code, 400, JSON.stringify(id));
    }
    const missing = await post({ store: memoryKv({}, { mode: 'shadow' }) });
    assert.equal(missing.out.code, 404);
    assert.deepEqual(missing.out.body, { error: 'Not found' });
  });
});

describe('mode', () => {
  it('mode off: 409 fact_check_off, no model call, nothing written', async () => {
    const r = await post({ mode: 'off' });
    assert.equal(r.out.code, 409);
    assert.deepEqual(r.out.body, { error: 'fact_check_off' });
    assert.equal(r.verifier.calls.length, 0);
    assert.equal(r.vision.calls.length, 0);
    assert.deepEqual(r.store.writes, []);
  });

  it('shadow and enforce both run the check', async () => {
    for (const mode of ['shadow', 'enforce']) {
      const r = await post({ mode });
      assert.equal(r.out.code, 200, mode);
      assert.equal(r.verifier.calls.length, 1, mode);
    }
  });
});

describe('cache', () => {
  it('returns the stored report with cached: true and makes no model call when the report is for the item as it is now', async () => {
    const item = checkedItem(ITEM);
    const r = await post({ item });
    assert.equal(r.out.code, 200);
    assert.equal(r.out.body.cached, true);
    assert.deepEqual(r.out.body.report, item.factCheck);
    assert.equal(r.verifier.calls.length, 0);
    assert.equal(r.vision.calls.length, 0);
    assert.deepEqual(r.net, []);
    assert.deepEqual(r.store.writes, []);
  });

  it('a blocked report for the item as it is now is also returned from the cache (the answer will not change)', async () => {
    const item = checkedItem(ITEM, { verdict: 'blocked', reason: 'checks_failed', counts: { pass: 1, fail: 2, note: 0 } });
    const r = await post({ item });
    assert.equal(r.out.body.cached, true);
    assert.equal(r.verifier.calls.length, 0);
  });

  it('runs again when the report reason is not_checked', async () => {
    const item = checkedItem(ITEM, { verdict: 'blocked', reason: 'not_checked' });
    const r = await post({ item });
    assert.equal(r.out.body.cached, false);
    assert.equal(r.verifier.calls.length, 1);
  });

  it('runs again when the body changed after the report', async () => {
    const r = await post({ item: { ...checkedItem(ITEM), body: `${ITEM.body} Another sentence here.` } });
    assert.equal(r.out.body.cached, false);
    assert.equal(r.verifier.calls.length, 1);
  });

  it('runs again when the hero image changed after the report', async () => {
    const r = await post({ item: { ...checkedItem(ITEM), heroImageUrl: `${PNG}AA` } });
    assert.equal(r.out.body.cached, false);
  });

  it('runs again for a report made before Phase 5a (no heroSrcHash)', async () => {
    const item = checkedItem(ITEM);
    delete item.factCheck.heroSrcHash;
    const r = await post({ item });
    assert.equal(r.out.body.cached, false);
    assert.equal(r.verifier.calls.length, 1);
  });

  it('force: true runs even when the report is current', async () => {
    const r = await post({ item: checkedItem(ITEM), body: { force: true } });
    assert.equal(r.out.body.cached, false);
    assert.equal(r.verifier.calls.length, 1);
  });

  it('force must be exactly true: the string "true" does not force', async () => {
    const r = await post({ item: checkedItem(ITEM), body: { force: 'true' } });
    assert.equal(r.out.body.cached, true);
    assert.equal(r.verifier.calls.length, 0);
  });
});

describe('what a run writes', () => {
  it('saves a report for the item as it is now and returns the same report', async () => {
    const r = await post({});
    assert.equal(r.out.code, 200);
    assert.equal(r.out.body.cached, false);
    assert.deepEqual(r.out.body.report, r.saved.factCheck);
    assert.deepEqual(reportMatchesItem(r.saved), { ok: true, reason: null });
    assert.ok(r.saved.factCheck.hero, 'the report has a hero part');
    assert.equal(r.saved.factCheck.areas.hero, 'not_checked'); // the vision stub gave no valid answer
  });

  it('never changes status, title, body or hero, and writes nothing but factCheck and its history', async () => {
    const r = await post({});
    const { factCheck, factCheckHistory, ...rest } = r.saved;
    assert.deepEqual(rest, ITEM);
    assert.ok(factCheck);
    assert.equal(factCheckHistory.length, 1, 'one history entry for one run');
    assert.equal(factCheckHistory[0].type, 'check');
    assert.equal(factCheckHistory[0].bodyHash, factCheck.bodyHash);
    const contentWrites = r.store.writes.filter(([op, key]) => op === 'set' && key.startsWith('content:'));
    assert.ok(contentWrites.length >= 1);
    assert.ok(r.store.writes.every(([, key]) => key === 'content:c1'), JSON.stringify(r.store.writes));
  });

  it('with no hero image the report says not_applicable and the vision model is not called', async () => {
    const r = await post({ item: { ...ITEM, heroImageUrl: null, heroImageType: null } });
    assert.equal(r.saved.factCheck.areas.hero, 'not_applicable');
    assert.equal(r.vision.calls.length, 0);
  });

  it('uses the stored source packet: the verifier prompt holds the source abstract', async () => {
    const r = await post({});
    assert.ok(r.verifier.calls[0].includes('Calprotectin fell by 35 percent in the active arm. 120 adults were enrolled.'));
  });

  it('a missing source packet gives a blocked report and no verifier call', async () => {
    const r = await post({ packet: null });
    assert.equal(r.saved.factCheck.verdict, 'blocked');
    assert.equal(r.verifier.calls.length, 0);
  });
});

describe('fail closed', () => {
  it('a throwing verifier gives a saved blocked report with reason not_checked, never a pass', async () => {
    const r = await post({ verifier: spyVerifier(new Error('model is down SECRET-MODEL-OUTPUT')) });
    assert.equal(r.out.code, 200);
    assert.equal(r.saved.factCheck.verdict, 'blocked');
    assert.equal(r.saved.factCheck.reason, 'not_checked');
    assert.equal(r.saved.factCheck.areas.claims, 'not_checked');
    assert.equal(r.out.body.report.verdict, 'blocked');
    assert.deepEqual(reportMatchesItem(r.saved), { ok: true, reason: null });
  });

  it('a verifier answer that is not valid gives a blocked report', async () => {
    const r = await post({ verifier: spyVerifier('{"nonsense": true}') });
    assert.equal(r.saved.factCheck.verdict, 'blocked');
  });

  it('a throwing vision verifier leaves the hero not checked and the verdict blocked', async () => {
    const r = await post({ vision: spyVerifier(new Error('vision is down')) });
    assert.equal(r.saved.factCheck.areas.hero, 'not_checked');
    assert.equal(r.saved.factCheck.verdict, 'blocked');
  });

  it('an old pass report is replaced when the text changed and the check fails: the stored report is for the new text and blocked', async () => {
    const edited = { ...checkedItem(ITEM), body: `${ITEM.body} A sentence added after the old pass.` };
    assert.equal(edited.factCheck.verdict, 'pass');
    const r = await post({ item: edited, verifier: spyVerifier(new Error('model is down')) });
    assert.equal(r.saved.factCheck.verdict, 'blocked');
    assert.equal(r.saved.factCheck.bodyHash, sha256(edited.body));
    assert.notEqual(r.saved.factCheck.checkedAt, '2026-01-01T00:00:00.000Z');
  });

  it('when the stored report cannot be confirmed, a blocked report is saved in its place and the status is 200', async () => {
    // The first write of the report is lost (a save that fails), later writes work.
    const store = memoryKv({ 'content:c1': checkedItem(ITEM), 'factcheck:source:c1': PACKET }, { mode: 'shadow' });
    const realSet = store.set;
    let failed = 0;
    store.set = async (...a) => { if (failed++ < 2) throw new Error('KV write failed'); return realSet(...a); };
    const edited = { ...checkedItem(ITEM), body: `${ITEM.body} Edited.` };
    store.values.set('content:c1', JSON.parse(JSON.stringify(edited)));
    const r = await post({ store });
    assert.equal(r.out.code, 200);
    assert.equal(r.saved.factCheck.verdict, 'blocked');
    assert.equal(r.saved.factCheck.bodyHash, sha256(edited.body));
  });

  it('when nothing can be saved the answer is 503 with a fixed code, and the old report is for the old text', async () => {
    const edited = { ...checkedItem(ITEM), body: `${ITEM.body} Edited.` };
    const store = memoryKv({ 'content:c1': edited, 'factcheck:source:c1': PACKET }, { mode: 'shadow' });
    store.set = async () => { throw new Error('KV write failed'); };
    const r = await post({ store });
    assert.equal(r.out.code, 503);
    assert.deepEqual(r.out.body, { error: 'fact_check_not_saved' });
    assert.equal(reportMatchesItem(r.saved).ok, false);
  });

  it('an error answer holds no source text, no model output and no stack trace', async () => {
    // The 503 case: the storage error text must not reach the caller.
    const store = memoryKv({ 'content:c1': ITEM, 'factcheck:source:c1': PACKET }, { mode: 'shadow' });
    store.set = async () => { throw new Error('SECRET-KV-STACK at /srv/app/kv.js:1'); };
    const failed = await post({ store, verifier: spyVerifier(new Error('SECRET-MODEL-OUTPUT')) });
    assert.equal(failed.out.code, 503);
    const text = JSON.stringify(failed.out.body);
    assert.ok(!text.includes('SECRET'), text);
    assert.ok(!text.includes('/srv/'), text);
    assert.ok(!text.includes('Calprotectin'), text);
  });
});
