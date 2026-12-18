import assert from 'node:assert/strict';
import { describe, it, afterEach, mock } from 'node:test';
import { handler } from './fact-check-correct.js';
import { handler as checkHandler } from './fact-check.js';
import { memoryKv, checkedItem, fakeRes } from '../../../lib/factcheck/fixtures/enforce-helpers.js';
import { reportMatchesItem } from '../../../lib/factcheck/enforce.js';
import { loopStatus } from '../../../lib/factcheck/history.js';
import { sha256 } from '../../../lib/factcheck/gate.js';
import { applyHeroToReport } from '../../../lib/factcheck/hero.js';

// POST /api/content/:id/fact-check-correct: propose, apply and reject.
// The real fact-check handler makes the failed report (with a stub verifier), so the report shape is
// the live one. The corrector is a stub that reads the numbered sentences out of its prompt. The
// verifier, the corrector and the clock are injected. Nothing reaches a model or the network.

const T0 = Date.parse('2026-12-16T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const A1 = 'Calprotectin fell by 35 percent in the active arm.';
const A2 = 'The trial enrolled 40 patients with ulcerative colitis.';
const A3 = 'Adverse events were mild.';
const BAD1 = 'The supplement cured colitis in 90 percent of patients.';
const ABSTRACT = [A1, A2, A3].join(' ');
const CITATION = ['Title: Calprotectin in a trial', 'Authors: Karlowicz K, Smith J, Lee A', 'Journal: Journal of Test Medicine', 'Year: 2024', 'Volume: 15', 'Issue: 6', 'Pages: 1476-1485', 'PMID: 98765'].join('\n');
const REFERENCE = 'Karlowicz K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';
const BODY = `${A1}\n\n${BAD1}\n\n${A2}\n\n## References\n\n${REFERENCE}`;
const BODY_WITHOUT_BAD = `${A1}\n\n${A2}\n\n## References\n\n${REFERENCE}`;
const TITLE = 'Calprotectin trial';
const ITEM = { id: 'c1', status: 'in_review', title: TITLE, body: BODY, category: 'clinical-reviews', model: 'test/model-a', heroImageUrl: null, excerpt: 'x' };
const PACKET = { version: 1, kind: 'pubmed', sourceType: 'bibliography', title: 'A trial', url: null, doi: null, pmid: '98765', pmcid: null, citation: CITATION, abstract: ABSTRACT, rawText: ABSTRACT, fullText: null, fullTextStatus: 'no_pmcid', fetchedAt: '2026-01-01T00:00:00.000Z' };
const PROPOSAL_KEY = 'factcheck-proposal:c1';
const LOCK_KEY = 'factcheck-proposal-lock:c1';

const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });
const reader = async () => ({ id: 'u3', name: 'Reader', appRole: 'user' });
const anon = async () => null;
const noNet = async () => { throw new Error('no network in this test'); };

afterEach(() => mock.restoreAll());

// Reads the numbered sentences out of a verifier prompt and marks "cured" and "remission" unsupported.
function promptSentences(prompt) {
  const block = prompt.slice(prompt.indexOf('<<<ARTICLE-'));
  return [...block.matchAll(/^\[(\d+)\] (.*)$/gm)].map(m => ({ i: Number(m[1]), text: m[2] }));
}
async function verifyStub(prompt) {
  const s = promptSentences(prompt).map(({ i, text }) => {
    if (/cured|remission/i.test(text)) return { i, v: 'unsupported', q: '', design: '' };
    const q = [A1, A2, A3].map(a => a.replace(/\.$/, '')).find(x => text.includes(x));
    return q ? { i, v: 'supported', q, design: '' } : { i, v: 'none', q: '', design: '' };
  });
  return JSON.stringify({ s, title: { v: 'ok', q: '', detail: '' } });
}

// A corrector that removes every sentence it is asked about.
function removeAll() {
  const calls = [];
  const fn = async prompt => {
    calls.push(prompt);
    const listed = [...prompt.slice(prompt.indexOf('SENTENCES TO CORRECT:')).matchAll(/^\[(\d+)\]/gm)].map(m => Number(m[1]));
    return JSON.stringify({ c: listed.map(i => ({ i, action: 'remove', text: '', quote: '' })) });
  };
  fn.calls = calls;
  return fn;
}

async function failingCorrector() {
  throw new Error('model is down SECRET-MODEL');
}

// A store whose item has a failed report from the live check handler (shadow mode).
async function blockedStore({ item = ITEM, extra = {} } = {}) {
  mock.method(console, 'log', () => {});
  const store = memoryKv({ 'content:c1': item, 'factcheck:source:c1': PACKET, ...extra }, { mode: 'shadow' });
  const res = fakeRes();
  await checkHandler({ method: 'POST', query: { id: 'c1' }, headers: {}, body: {} }, res, { store, currentUser: editor, fetchFn: noNet, verify: verifyStub, visionVerify: async () => 'not json' });
  assert.equal(store.values.get('content:c1').factCheck.verdict, 'blocked', 'arrange: the stored report is a failed one');
  return store;
}

// Calls the route and returns { code, body }.
async function call(store, body, { method = 'POST', id = 'c1', user = editor, deps = {} } = {}) {
  const res = fakeRes();
  await handler({ method, query: { id }, headers: {}, body }, res, {
    store, currentUser: user, fetchFn: noNet, verify: verifyStub, corrector: removeAll(), now: () => T0, env: {}, ...deps,
  });
  return res.out;
}

// Records the options each set was given (the fake store does not keep them).
function recordSetOptions(store) {
  const seen = [];
  const realSet = store.set;
  store.set = async (key, value, opts) => { seen.push({ key, opts }); return realSet(key, value, opts); };
  return seen;
}

describe('route checks: sign-in, method, id, action, mode', () => {
  it('a caller who is not signed in gets 401 and nothing is written', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'propose' }, { user: anon });
    assert.equal(out.code, 401);
    assert.equal(store.values.has(PROPOSAL_KEY), false);
    assert.equal(store.values.get('content:c1').body, BODY);
  });

  it('a signed-in user without the admin or content role gets 403 and nothing is written', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'propose' }, { user: reader });
    assert.equal(out.code, 403);
    assert.equal(store.values.has(PROPOSAL_KEY), false);
  });

  it('control: the same propose from a content user is accepted', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'propose' });
    assert.equal(out.code, 200);
  });

  it('a GET is refused with 405', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'propose' }, { method: 'GET' });
    assert.equal(out.code, 405);
    assert.equal(store.values.has(PROPOSAL_KEY), false);
  });

  it('an id with a slash or a dot-dot is refused with 400', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'propose' }, { id: '../c1' });
    assert.equal(out.code, 400);
    assert.deepEqual(out.body, { error: 'Invalid id' });
  });

  it('an action that is not propose, apply or reject is refused with 400', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'delete' });
    assert.equal(out.code, 400);
    assert.deepEqual(out.body, { error: 'Invalid action' });
  });

  it('a request with no action is refused with 400', async () => {
    const store = await blockedStore();
    const out = await call(store, {});
    assert.equal(out.code, 400);
  });

  it('an unknown item is 404', async () => {
    const out = await call(memoryKv({}, { mode: 'shadow' }), { action: 'propose' });
    assert.equal(out.code, 404);
    assert.deepEqual(out.body, { error: 'Not found' });
  });

  it('mode off is 409 fact_check_off and nothing is written', async () => {
    const store = memoryKv({ 'content:c1': ITEM, 'factcheck:source:c1': PACKET }, { mode: 'off' });
    const out = await call(store, { action: 'propose' });
    assert.equal(out.code, 409);
    assert.deepEqual(out.body, { error: 'fact_check_off' });
    assert.deepEqual(store.writes, []);
  });
});

describe('propose: when a proposal can be made', () => {
  it('an item with no report is 409 no_current_report and nothing is written', async () => {
    const store = memoryKv({ 'content:c1': ITEM, 'factcheck:source:c1': PACKET }, { mode: 'shadow' });
    const out = await call(store, { action: 'propose' });
    assert.equal(out.code, 409);
    assert.equal(out.body.error, 'no_current_report');
    assert.deepEqual(store.writes, []);
  });

  it('a report for an older body is 409 no_current_report with reason body_changed', async () => {
    const store = await blockedStore();
    const edited = { ...store.values.get('content:c1'), body: 'Edited after the check.' };
    store.values.set('content:c1', edited);
    const out = await call(store, { action: 'propose' });
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'body_changed');
    assert.equal(store.values.has(PROPOSAL_KEY), false);
  });

  it('a passing report is 409 nothing_to_fix and no corrector call is made', async () => {
    const store = memoryKv({ 'content:c1': checkedItem(ITEM), 'factcheck:source:c1': PACKET }, { mode: 'shadow' });
    const corrector = removeAll();
    const out = await call(store, { action: 'propose' }, { deps: { corrector } });
    assert.equal(out.code, 409);
    assert.equal(out.body.error, 'nothing_to_fix');
    assert.equal(corrector.calls.length, 0);
  });

  it('a successful propose saves a proposal with a 24 hour TTL and answers with its edits', async () => {
    const store = await blockedStore();
    const sets = recordSetOptions(store);
    const out = await call(store, { action: 'propose' });
    assert.equal(out.code, 200);
    assert.equal(out.body.proposal.removals, 1);
    assert.equal(out.body.proposal.edits[0].after, '');
    assert.equal(out.body.proposal.expiresAt, new Date(T0 + DAY).toISOString());
    const proposalSet = sets.find(s => s.key === PROPOSAL_KEY);
    assert.ok(proposalSet, 'the proposal was saved');
    assert.deepEqual(proposalSet.opts, { ex: 86400 });
  });

  it('a successful propose leaves the body, title and report of the article unchanged', async () => {
    const store = await blockedStore();
    const before = store.values.get('content:c1');
    const out = await call(store, { action: 'propose' });
    assert.equal(out.code, 200);
    const after = store.values.get('content:c1');
    assert.equal(after.body, BODY);
    assert.equal(after.title, TITLE);
    assert.equal(after.status, 'in_review');
    assert.deepEqual(after.factCheck, before.factCheck);
  });

  it('a successful propose records a fix_proposed history entry', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    const history = store.values.get('content:c1').factCheckHistory;
    assert.equal(history.at(-1).type, 'fix_proposed');
    assert.equal(history.at(-1).removals, 1);
    assert.equal(history.at(-1).expiresAt, new Date(T0 + DAY).toISOString());
  });

  it('a second propose while the lock key exists is 409 proposal_in_progress, and the lock is not removed', async () => {
    const store = await blockedStore({ extra: { [LOCK_KEY]: '1' } });
    const out = await call(store, { action: 'propose' });
    assert.equal(out.code, 409);
    assert.deepEqual(out.body, { error: 'proposal_in_progress' });
    assert.equal(store.values.has(PROPOSAL_KEY), false);
    assert.equal(store.values.has(LOCK_KEY), true, 'the other caller holds its lock');
  });

  it('the lock is released after a successful propose', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    assert.equal(store.values.has(LOCK_KEY), false);
  });
});

describe('propose: when the corrector fails', () => {
  it('answers 200 with blocked true and proposal null', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'propose' }, { deps: { corrector: failingCorrector } });
    assert.equal(out.code, 200);
    assert.equal(out.body.blocked, true);
    assert.equal(out.body.proposal, null);
  });

  it('saves no proposal key and leaves the article body unchanged', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' }, { deps: { corrector: failingCorrector } });
    assert.equal(store.values.has(PROPOSAL_KEY), false);
    assert.equal(store.values.get('content:c1').body, BODY);
  });

  it('records a fix_blocked history entry with the reason', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' }, { deps: { corrector: failingCorrector } });
    const last = store.values.get('content:c1').factCheckHistory.at(-1);
    assert.equal(last.type, 'fix_blocked');
    assert.ok(last.reason.startsWith('the corrector failed'), last.reason);
  });

  it('releases the lock', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' }, { deps: { corrector: failingCorrector } });
    assert.equal(store.values.has(LOCK_KEY), false);
  });
});

describe('apply', () => {
  async function proposedStore() {
    const store = await blockedStore();
    const out = await call(store, { action: 'propose' });
    assert.equal(out.code, 200, 'arrange: the proposal was made');
    assert.equal(store.values.has(PROPOSAL_KEY), true, 'arrange: the proposal is stored');
    return store;
  }

  it('without confirm: true is 400 confirmation_required and the body is unchanged', async () => {
    const store = await proposedStore();
    const out = await call(store, { action: 'apply' });
    assert.equal(out.code, 400);
    assert.deepEqual(out.body, { error: 'confirmation_required' });
    assert.equal(store.values.get('content:c1').body, BODY);
  });

  it('confirm must be the boolean true: the string "true" is 400', async () => {
    const store = await proposedStore();
    const out = await call(store, { action: 'apply', confirm: 'true', confirmRemovals: true });
    assert.equal(out.code, 400);
    assert.equal(store.values.get('content:c1').body, BODY);
  });

  it('with no proposal is 404 no_proposal', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'apply', confirm: true });
    assert.equal(out.code, 404);
    assert.deepEqual(out.body, { error: 'no_proposal' });
  });

  it('a proposal stored for ANOTHER item id is 404 and is not applied', async () => {
    const store = await proposedStore();
    const forged = { ...store.values.get(PROPOSAL_KEY), id: 'c2' };
    store.values.set(PROPOSAL_KEY, forged);
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.code, 404);
    assert.deepEqual(out.body, { error: 'no_proposal' });
    assert.equal(store.values.get('content:c1').body, BODY);
  });

  it('an expired proposal is 410 proposal_expired, is deleted, and the body is unchanged', async () => {
    const store = await proposedStore();
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true }, { deps: { now: () => T0 + DAY + 1000 } });
    assert.equal(out.code, 410);
    assert.deepEqual(out.body, { error: 'proposal_expired' });
    assert.equal(store.values.has(PROPOSAL_KEY), false);
    assert.equal(store.values.get('content:c1').body, BODY);
  });

  it('a proposal with a removal and no confirmRemovals is 400 removals_need_confirmation and the body is unchanged', async () => {
    const store = await proposedStore();
    const out = await call(store, { action: 'apply', confirm: true });
    assert.equal(out.code, 400);
    assert.deepEqual(out.body, { error: 'removals_need_confirmation', removals: 1 });
    assert.equal(store.values.get('content:c1').body, BODY);
  });

  it('an article edited after the check is 409 text_changed and the edit is NOT overwritten', async () => {
    const store = await proposedStore();
    const edited = { ...store.values.get('content:c1'), body: 'A person rewrote this article by hand.' };
    store.values.set('content:c1', edited);
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.code, 409);
    assert.equal(out.body.error, 'text_changed');
    assert.equal(store.values.get('content:c1').body, 'A person rewrote this article by hand.');
  });

  it('applying twice: the second apply is 404 no_proposal', async () => {
    const store = await proposedStore();
    const first = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(first.code, 200);
    const second = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(second.code, 404);
    assert.deepEqual(second.body, { error: 'no_proposal' });
  });

  it('a successful apply writes the new body and keeps the title and status', async () => {
    const store = await proposedStore();
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.code, 200);
    assert.equal(out.body.applied, true);
    const saved = store.values.get('content:c1');
    assert.equal(saved.body, BODY_WITHOUT_BAD);
    assert.equal(saved.title, TITLE);
    assert.equal(saved.status, 'in_review', 'the status does not change: only a person moves an article');
  });

  it('a successful apply saves a report that matches the new text, with the verdict pass', async () => {
    const store = await proposedStore();
    await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    const saved = store.values.get('content:c1');
    assert.equal(saved.factCheck.verdict, 'pass');
    assert.deepEqual(reportMatchesItem(saved), { ok: true, reason: null });
  });

  it('a successful apply ends the history with fix_applied then a passing check', async () => {
    const store = await proposedStore();
    await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    const history = store.values.get('content:c1').factCheckHistory;
    const last = history.slice(-2);
    assert.deepEqual(last.map(e => e.type), ['fix_applied', 'check']);
    assert.equal(last[1].verdict, 'pass');
  });

  it('a successful apply saves a snapshot of the body before the change', async () => {
    const store = await proposedStore();
    await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    const versions = store.values.get('content:c1').versions;
    assert.equal(versions.length, 1);
    assert.equal(versions[0].reason, 'pre-fact-check-correction');
    assert.equal(versions[0].body, BODY);
  });

  it('after a successful apply the loop status is fixed_and_passed', async () => {
    const store = await proposedStore();
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.body.loop, 'fixed_and_passed');
    assert.equal(loopStatus(store.values.get('content:c1').factCheckHistory, T0), 'fixed_and_passed');
  });
});

describe('reject', () => {
  it('deletes the proposal and records fix_rejected, and the body is unchanged', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    const out = await call(store, { action: 'reject' });
    assert.equal(out.code, 200);
    assert.deepEqual(out.body, { rejected: true });
    assert.equal(store.values.has(PROPOSAL_KEY), false);
    assert.equal(store.values.get('content:c1').factCheckHistory.at(-1).type, 'fix_rejected');
    assert.equal(store.values.get('content:c1').body, BODY);
  });

  it('after a reject, apply is 404 no_proposal', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    await call(store, { action: 'reject' });
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.code, 404);
    assert.deepEqual(out.body, { error: 'no_proposal' });
  });

  it('with no proposal is 404 no_proposal and nothing is recorded', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'reject' });
    assert.equal(out.code, 404);
    assert.deepEqual(out.body, { error: 'no_proposal' });
    assert.equal(store.values.get('content:c1').factCheckHistory.some(e => e.type === 'fix_rejected'), false);
  });
});

describe('view: read a waiting proposal again', () => {
  it('gives the same edits as propose, and changes nothing', async () => {
    const store = await blockedStore();
    const proposed = await call(store, { action: 'propose' });
    const before = JSON.stringify([...store.values.entries()]);
    const out = await call(store, { action: 'view' });
    assert.equal(out.code, 200);
    assert.deepEqual(out.body.proposal.edits, proposed.body.proposal.edits);
    assert.equal(out.body.proposal.removals, 1);
    assert.equal(out.body.proposal.expiresAt, proposed.body.proposal.expiresAt);
    assert.equal(JSON.stringify([...store.values.entries()]), before, 'view wrote nothing');
  });

  it('is 404 when there is no proposal', async () => {
    const store = await blockedStore();
    const out = await call(store, { action: 'view' });
    assert.equal(out.code, 404);
    assert.deepEqual(out.body, { error: 'no_proposal' });
  });

  it('is 410 once the proposal has expired', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    const out = await call(store, { action: 'view' }, { deps: { now: () => T0 + DAY + 1 } });
    assert.equal(out.code, 410);
  });

  it('does not show a proposal that belongs to another item', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    const stored = store.values.get(PROPOSAL_KEY);
    store.values.set(PROPOSAL_KEY, { ...stored, id: 'other' });
    const out = await call(store, { action: 'view' });
    assert.equal(out.code, 404);
  });

  it('needs the admin or content role', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    assert.equal((await call(store, { action: 'view' }, { user: reader })).code, 403);
    assert.equal((await call(store, { action: 'view' }, { user: anon })).code, 401);
  });
});

describe('apply and view: the item changed after the proposal', () => {
  it('a category change after propose is 409 proposal_stale, and the body is NOT overwritten', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    store.values.set('content:c1', { ...store.values.get('content:c1'), category: 'op-eds' });
    const bodyBefore = store.values.get('content:c1').body;
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.code, 409);
    assert.deepEqual(out.body, { error: 'proposal_stale' });
    assert.equal(store.values.get('content:c1').body, bodyBefore);
  });

  it('view does not offer a proposal that is stale', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    store.values.set('content:c1', { ...store.values.get('content:c1'), category: 'op-eds' });
    const out = await call(store, { action: 'view' });
    assert.equal(out.code, 410);
    assert.deepEqual(out.body, { error: 'proposal_stale' });
  });

  it('control: without the change, view and apply work', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    assert.equal((await call(store, { action: 'view' })).code, 200);
    assert.equal((await call(store, { action: 'apply', confirm: true, confirmRemovals: true })).code, 200);
  });

  it('when another request already took the proposal (nothing deleted), apply is 404 and writes nothing', async () => {
    const store = await blockedStore();
    await call(store, { action: 'propose' });
    const realDel = store.del;
    store.del = async key => { await realDel(key); return key === PROPOSAL_KEY ? 0 : 1; };
    const bodyBefore = store.values.get('content:c1').body;
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.code, 404);
    assert.equal(store.values.get('content:c1').body, bodyBefore);
  });
});

// --- a text failure and a hero failure at once: the fix moves the text, the image stays open ----------
// The hero failure is added to the live text report with applyHeroToReport, the same function the
// live run uses. A stub vision answer would need an image fetch, so the test builds the hero part here.

const HERO_URL = 'https://img.example/hero.png';
const HERO_FAIL = {
  status: 'checked', pass: false, style: 'clinical', reason: 'A person is in the image.', failedDefects: [8], heroHash: 'hero-bytes',
  checks: [{ id: 'hero.person', area: 'hero', result: 'fail', defect: 8, detail: 'A person is in the image.', quote: null, excerpt: null }],
};

async function textAndHeroStore() {
  const store = await blockedStore();
  const item = store.values.get('content:c1');
  const factCheck = applyHeroToReport(structuredClone(item.factCheck), HERO_FAIL, { srcHash: sha256(HERO_URL), category: 'clinical-reviews' });
  store.values.set('content:c1', { ...item, heroImageUrl: HERO_URL, factCheck });
  assert.equal(store.values.get('content:c1').factCheck.verdict, 'blocked', 'arrange: the report is blocked');
  // The live text report fails two text checks on the same sentence (claims and numbers), and the removal fixes both.
  assert.deepEqual(store.values.get('content:c1').factCheck.checks.filter(c => c.result === 'fail').map(c => c.area).sort(), ['claims', 'hero', 'numbers'], 'arrange: the text sentence fails, and the hero fails');
  return store;
}

describe('a text failure and a hero failure together', () => {
  it('propose reaches the corrector and is not refused for the hero failure', async () => {
    const store = await textAndHeroStore();
    const corrector = removeAll();
    const out = await call(store, { action: 'propose' }, { deps: { corrector } });
    assert.equal(out.code, 200);
    assert.equal(out.body.proposal.removals, 1);
    assert.equal(corrector.calls.length, 1);
  });

  it('apply writes the text fix, then records fix_applied and a blocked check that lists only the hero', async () => {
    const store = await textAndHeroStore();
    await call(store, { action: 'propose' });
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.code, 200);
    assert.equal(out.body.applied, true);
    const saved = store.values.get('content:c1');
    assert.equal(saved.body, BODY_WITHOUT_BAD);
    const last = saved.factCheckHistory.slice(-2);
    assert.deepEqual(last.map(e => e.type), ['fix_applied', 'check']);
    assert.equal(last[1].verdict, 'blocked');
    assert.deepEqual(last[1].failed.map(f => f.area), ['hero']);
  });

  it('the loop status read from the stored history is text_fixed_image_open', async () => {
    const store = await textAndHeroStore();
    await call(store, { action: 'propose' });
    const out = await call(store, { action: 'apply', confirm: true, confirmRemovals: true });
    assert.equal(out.body.loop, 'text_fixed_image_open');
    assert.equal(loopStatus(store.values.get('content:c1').factCheckHistory, T0), 'text_fixed_image_open');
  });
});

// --- a proposal that stops: the answer and the history name the checks still open -------------------
// The article has enough sentences for two rounds. The verifier marks the FIRST sentence unsupported on
// every check, so each re-check still fails on one sentence and the fixer stops after round 2.

const OPEN_FILLERS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima'].map(w => `The ${w} section describes the plan.`);
const OPEN_ITEM = { ...ITEM, body: `${[A1, BAD1, A2, ...OPEN_FILLERS].join('\n\n')}\n\n## References\n\n${REFERENCE}` };

async function firstSentenceAlwaysUnsupported(prompt) {
  const s = JSON.parse(await verifyStub(prompt)).s.map(x => (x.i === 1 ? { ...x, v: 'unsupported', q: '' } : x));
  return JSON.stringify({ s, title: { v: 'ok', q: '', detail: '' } });
}

describe('propose: when the fixer stops after its re-checks', () => {
  it('answers blocked with the checks still open, by id, area and defect', async () => {
    const store = await blockedStore({ item: OPEN_ITEM });
    const out = await call(store, { action: 'propose' }, { deps: { verify: firstSentenceAlwaysUnsupported } });
    assert.equal(out.code, 200);
    assert.equal(out.body.blocked, true);
    assert.deepEqual(out.body.open, [{ id: 'claims.unsupported', area: 'claims', defect: 3 }]);
  });

  it('stores a fix_blocked history entry whose open list equals the answer', async () => {
    const store = await blockedStore({ item: OPEN_ITEM });
    const out = await call(store, { action: 'propose' }, { deps: { verify: firstSentenceAlwaysUnsupported } });
    const last = store.values.get('content:c1').factCheckHistory.at(-1);
    assert.equal(last.type, 'fix_blocked');
    assert.deepEqual(last.open, out.body.open);
  });
});
