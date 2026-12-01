import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { runShadowFactCheck, withinVerifierBudget, HARD_LIMIT_MS, RESERVE_MS } from './shadow.js';
import { VERIFIER_TIMEOUT_MS, verifierTimeoutMs, maxTokensFor } from './verifier.js';
import { kv } from '../kv.js';

// An explicit FACTCHECK_TIMEOUT_MS stays fixed, so these tests keep the old 45 s wait on a one-sentence item.
const FIXED_45S = { FACTCHECK_TIMEOUT_MS: '45000' };

// The KV client and the verifier are stubs. Nothing here reaches a network or a real store.

const ABSTRACT = 'Results: Calprotectin fell by 35 percent in the active arm.';
const SENTENCE = 'Calprotectin fell by 35 percent in the active arm.';
const CITATION = ['Title: Calprotectin in a trial', 'Authors: Karlowicz K, Smith J, Lee A', 'Journal: Journal of Test Medicine', 'Year: 2024', 'Volume: 15', 'PMID: 98765'].join('\n');
const REFERENCE = 'Karlowicz K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';
const PACKET = { kind: 'pubmed', pmid: '98765', doi: null, citation: CITATION, abstract: ABSTRACT, rawText: null, fullText: null, fullTextStatus: 'no_pmcid', year: null };
const ANSWER_OK = JSON.stringify({
  s: [{ i: 1, v: 'supported', q: SENTENCE, design: '' }],
  title: { v: 'ok', q: '', detail: 'Fits.' },
});

const ITEM = {
  id: 'c1', status: 'in_review', title: 'Calprotectin trial', body: SENTENCE + '\n\n## References\n\n' + REFERENCE, category: 'clinical-reviews',
  reviewers: ['u1'], approvals: [],
};

// A KV stub. `mode` is what the fact-check mode key holds (null for unset). Every write is recorded.
function fakeKvClient({ mode = 'shadow', item = ITEM, setThrows = false } = {}) {
  const store = new Map([['content:' + item.id, item]]);
  if (mode !== null) store.set('vance:factcheck-mode', mode);
  const writes = [];
  return {
    writes,
    store,
    get: async key => (store.has(key) ? structuredClone(store.get(key)) : null),
    set: async (key, value) => {
      if (setThrows) throw new Error('KV write refused');
      writes.push([key, structuredClone(value)]);
      store.set(key, structuredClone(value));
      return 'OK';
    },
  };
}

function verifierStub(calls) {
  return async prompt => { calls.push(prompt); return ANSWER_OK; };
}

test('mode off writes nothing and never calls the verifier', async () => {
  const kvClient = fakeKvClient({ mode: 'off' });
  const calls = [];
  const report = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: Date.now(), kvClient, verify: verifierStub(calls) });
  assert.equal(report, null);
  assert.deepEqual(kvClient.writes, []);
  assert.deepEqual(calls, []);
});

test('mode shadow saves a factCheck report and keeps every other field of the item unchanged', async () => {
  const kvClient = fakeKvClient({ mode: 'shadow' });
  const report = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: Date.now(), kvClient, verify: verifierStub([]) });
  assert.equal(report.mode, 'shadow');
  assert.equal(kvClient.writes.length, 1);
  const [key, saved] = kvClient.writes[0];
  assert.equal(key, 'content:c1');
  const { factCheck, ...rest } = saved;
  assert.equal(factCheck.mode, 'shadow');
  assert.deepEqual(rest, ITEM);
});

test('a shadow run that passes saves a pass verdict', async () => {
  const kvClient = fakeKvClient({ mode: 'shadow' });
  const report = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: Date.now(), kvClient, verify: verifierStub([]) });
  assert.equal(report.verdict, 'pass');
});

test('a run that is already past the budget skips the verifier and saves a not_checked report', async () => {
  const kvClient = fakeKvClient({ mode: 'shadow' });
  const calls = [];
  const runStartedAt = Date.now() - (HARD_LIMIT_MS - RESERVE_MS - VERIFIER_TIMEOUT_MS + 1000);
  const report = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt, kvClient, env: FIXED_45S, verify: verifierStub(calls) });
  assert.deepEqual(calls, []);
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.areas.claims, 'not_checked');
  assert.equal(report.notes.includes('claims and title not checked: run time budget'), true);
  assert.equal(kvClient.store.get('content:c1').factCheck.areas.claims, 'not_checked');
});

test('the budget rule is elapsed + timeout + 110 s reserve <= 290 s', () => {
  // The reserve must cover the hero image step (up to 90 s) and the review notice after it.
  assert.ok(RESERVE_MS >= 100000, 'the reserve is shorter than the hero image step');
  assert.equal(RESERVE_MS, 110000);
  assert.equal(HARD_LIMIT_MS, 290000);
  const start = 1000000;
  // With the default 45 s timeout the last elapsed time that fits is 135 s.
  assert.equal(withinVerifierBudget(start, 45000, start + 135000), true);
  assert.equal(withinVerifierBudget(start, 45000, start + 135001), false);
  // A longer timeout leaves less room; a shorter one leaves more.
  assert.equal(withinVerifierBudget(start, 90000, start + 90000), true);
  assert.equal(withinVerifierBudget(start, 90000, start + 90001), false);
  assert.equal(withinVerifierBudget(start, 5000, start + 175000), true);
  assert.equal(withinVerifierBudget(start, 5000, start + 175001), false);
});

test('the budget rule says no for a start time or a timeout that is not a number', () => {
  assert.equal(withinVerifierBudget(undefined, 45000, 1000), false);
  assert.equal(withinVerifierBudget(1000, NaN, 1000), false);
  assert.equal(withinVerifierBudget(1000, 45000, NaN), false);
});

test('the verifier is skipped when the injected clock leaves no room, and runs when it does', async () => {
  const start = 5000000;
  const skipped = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: start, nowMs: start + 136000, kvClient: fakeKvClient(), env: FIXED_45S, verify: verifierStub([]) });
  assert.equal(skipped.areas.claims, 'not_checked');
  const ran = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: start, nowMs: start + 135000, kvClient: fakeKvClient(), env: FIXED_45S, verify: verifierStub([]) });
  assert.equal(ran.verdict, 'pass');
});

test('with no env value the wait scales with the article: a one-sentence item gets 20.8 s, so it still runs at 136 s', async () => {
  const start = 5000000;
  const ran = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: start, nowMs: start + 136000, kvClient: fakeKvClient(), env: {}, verify: verifierStub([]) });
  assert.equal(ran.verdict, 'pass');
  // 290 s - 110 s reserve - 20.8 s wait = 159.2 s: one millisecond more elapsed and it is skipped.
  const skipped = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: start, nowMs: start + 159201, kvClient: fakeKvClient(), env: {}, verify: verifierStub([]) });
  assert.equal(skipped.areas.claims, 'not_checked');
});

test('FACTCHECK_TIMEOUT_MS changes the budget: a 90 s timeout leaves less room than the default', async () => {
  const start = 5000000;
  const calls = [];
  const report = await runShadowFactCheck({
    content: ITEM, packet: PACKET, runStartedAt: start, nowMs: start + 150000, kvClient: fakeKvClient(),
    env: { FACTCHECK_TIMEOUT_MS: '90000' }, verify: verifierStub(calls),
  });
  assert.deepEqual(calls, []);
  assert.equal(report.areas.claims, 'not_checked');
});

test('verifierTimeoutMs defaults to 45 s, reads the env value, clamps it to 5..90 s, and ignores junk', () => {
  assert.equal(VERIFIER_TIMEOUT_MS, 45000);
  assert.equal(verifierTimeoutMs({}), 45000);
  assert.equal(verifierTimeoutMs({ FACTCHECK_TIMEOUT_MS: '30000' }), 30000);
  assert.equal(verifierTimeoutMs({ FACTCHECK_TIMEOUT_MS: '100' }), 5000);
  assert.equal(verifierTimeoutMs({ FACTCHECK_TIMEOUT_MS: '999999' }), 90000);
  assert.equal(verifierTimeoutMs({ FACTCHECK_TIMEOUT_MS: 'abc' }), 45000);
  assert.equal(verifierTimeoutMs({ FACTCHECK_TIMEOUT_MS: '' }), 45000);
});

test('verifierTimeoutMs clamps a value of 1 up to the 5 s minimum and keeps a value inside the range', () => {
  assert.equal(verifierTimeoutMs({ FACTCHECK_TIMEOUT_MS: '1' }), 5000);
  assert.equal(verifierTimeoutMs({ FACTCHECK_TIMEOUT_MS: '90000' }), 90000);
});

test('maxTokensFor is 800 plus 120 per sentence, capped at 16000', () => {
  assert.equal(maxTokensFor(0), 800);
  assert.equal(maxTokensFor(20), 3200);
  assert.equal(maxTokensFor(120), 15200);
  assert.equal(maxTokensFor(1000), 16000);
});

test('maxTokensFor treats a negative or missing count as zero sentences', () => {
  assert.equal(maxTokensFor(-5), 800);
  assert.equal(maxTokensFor(undefined), 800);
});

test('a run with no time left still writes the deterministic checks into the report', async () => {
  const kvClient = fakeKvClient({ mode: 'shadow' });
  const calls = [];
  const runStartedAt = Date.now() - (HARD_LIMIT_MS - RESERVE_MS - VERIFIER_TIMEOUT_MS + 1000);
  const report = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt, kvClient, env: FIXED_45S, verify: verifierStub(calls) });
  assert.deepEqual(calls, []);
  assert.equal(report.areas.citation, 'checked');
  assert.equal(report.areas.numbers, 'checked');
  assert.equal(report.checks.some(c => c.id === 'citation.author' && c.result === 'pass'), true);
  assert.equal(kvClient.store.get('content:c1').factCheck.areas.citation, 'checked');
});

test('an item that was deleted while the check ran is not re-created: no write, the report is still returned', async () => {
  const kvClient = fakeKvClient({ mode: 'shadow' });
  const verify = async () => { kvClient.store.delete('content:c1'); return ANSWER_OK; };
  const report = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: Date.now(), kvClient, verify });
  assert.ok(report);
  assert.deepEqual(kvClient.writes, []);
  assert.equal(kvClient.store.has('content:c1'), false);
});

test('a verifier that never answers gives a not_checked report after the 45 s timeout', { timeout: 5000 }, async () => {
  // The default verifier is used here (no verify override), so the 45 s timeout is the real one.
  // An OpenRouter key must be set, or the call fails at once with "no key" and never waits.
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalAnthropic = process.env.ANTHROPIC_API_KEY;
  const originalKv = { lpush: kv.lpush, ltrim: kv.ltrim };
  process.env.OPENROUTER_API_KEY = 'test-key';
  delete process.env.ANTHROPIC_API_KEY;
  kv.lpush = async () => 1;
  kv.ltrim = async () => 'OK';
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const kvClient = fakeKvClient({ mode: 'shadow' });
    const pending = runShadowFactCheck({
      content: ITEM, packet: PACKET, runStartedAt: Date.now(), kvClient, env: FIXED_45S,
      fetchFn: () => new Promise(() => {}),
    });
    // Let the verifier register its timer. setImmediate is not mocked and runs after the pending microtasks.
    await new Promise(resolve => setImmediate(resolve));
    mock.timers.tick(VERIFIER_TIMEOUT_MS);
    const report = await pending;
    assert.equal(report.verdict, 'blocked');
    assert.equal(report.areas.claims, 'not_checked');
    assert.equal(report.notes.some(n => n.includes('timed out after 45000 ms')), true, JSON.stringify(report.notes));
  } finally {
    mock.timers.reset();
    kv.lpush = originalKv.lpush;
    kv.ltrim = originalKv.ltrim;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
    if (originalAnthropic !== undefined) process.env.ANTHROPIC_API_KEY = originalAnthropic;
  }
});

test('a kv write that throws does not throw out of the shadow check', async () => {
  mock.method(console, 'warn', () => {});
  const kvClient = fakeKvClient({ mode: 'shadow', setThrows: true });
  const report = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: Date.now(), kvClient, verify: verifierStub([]) });
  assert.ok(report, 'the report is still returned');
  assert.equal(report.mode, 'shadow');
});

test('an item with no id writes nothing and returns null', async () => {
  const kvClient = fakeKvClient({ mode: 'shadow' });
  const report = await runShadowFactCheck({ content: { title: 'x', body: SENTENCE }, packet: PACKET, runStartedAt: Date.now(), kvClient, verify: verifierStub([]) });
  assert.equal(report, null);
  assert.deepEqual(kvClient.writes, []);
});

test('the saved report is put on the freshest stored copy, so a status change made meanwhile is kept', async () => {
  const kvClient = fakeKvClient({ mode: 'shadow', item: { ...ITEM, status: 'approved' } });
  const report = await runShadowFactCheck({ content: ITEM, packet: PACKET, runStartedAt: Date.now(), kvClient, verify: verifierStub([]) });
  assert.equal(report.verdict, 'pass');
  assert.equal(kvClient.store.get('content:c1').status, 'approved');
});
