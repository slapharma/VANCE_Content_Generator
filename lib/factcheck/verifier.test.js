import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { pickVerifierModel, makeVerifier, timeoutForSentences, DEFAULT_VERIFIER_MODEL, VERIFIER_CHAIN } from './verifier.js';
import { kv } from '../kv.js';
import { anthropicModelId } from '../llm-provider.js';

// The verifier writes usage rows through kv. These tests stub kv so nothing reaches a real store.
// They set OPENROUTER_API_KEY and clear ANTHROPIC_API_KEY, so chatCompletion goes to the stubbed
// OpenRouter fetch and never to Anthropic.

const REAL_KV = { ...kv };
const ORIGINAL_ENV = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };
const GENERATOR = 'anthropic/claude-sonnet-5';

beforeEach(() => {
  Object.assign(kv, { lpush: async () => 1, ltrim: async () => 'OK', get: async () => null, set: async () => 'OK' });
  delete process.env.ANTHROPIC_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test-key';
});

afterEach(() => {
  Object.assign(kv, REAL_KV);
  if (ORIGINAL_ENV.ANTHROPIC_API_KEY === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = ORIGINAL_ENV.ANTHROPIC_API_KEY;
  if (ORIGINAL_ENV.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = ORIGINAL_ENV.OPENROUTER_API_KEY;
});

// ── model slugs must be callable ────────────────────────────────────────────

// Anthropic retired the 4.5 family (404 not_found_error), which made every model check "not checked".
const RETIRED_ANTHROPIC_IDS = ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5'];

test('the default verifier is on the direct-Anthropic path with a live ID, and is not the generator', () => {
  const id = anthropicModelId(DEFAULT_VERIFIER_MODEL);
  assert.notEqual(id, null, `${DEFAULT_VERIFIER_MODEL} has no entry in ANTHROPIC_MODEL_IDS`);
  assert.ok(!RETIRED_ANTHROPIC_IDS.includes(id), `${id} is retired`);
  assert.notEqual(DEFAULT_VERIFIER_MODEL, GENERATOR);
});

test('every anthropic/ slug in VERIFIER_CHAIN maps to a live Anthropic ID', () => {
  for (const slug of VERIFIER_CHAIN.filter(s => s.startsWith('anthropic/'))) {
    const id = anthropicModelId(slug);
    assert.notEqual(id, null, `${slug} has no entry in ANTHROPIC_MODEL_IDS`);
    assert.ok(!RETIRED_ANTHROPIC_IDS.includes(id), `${slug} maps to retired ${id}`);
  }
});

// ── pickVerifierModel ───────────────────────────────────────────────────────

test('pickVerifierModel uses the default verifier when FACTCHECK_MODEL is unset', () => {
  const picked = pickVerifierModel({ generatorModel: GENERATOR, env: {} });
  assert.equal(picked.model, DEFAULT_VERIFIER_MODEL);
  assert.equal(picked.substituted, false);
  assert.equal(picked.note, null);
});

test('pickVerifierModel uses the default verifier when FACTCHECK_MODEL is only spaces', () => {
  const picked = pickVerifierModel({ generatorModel: GENERATOR, env: { FACTCHECK_MODEL: '   ' } });
  assert.equal(picked.model, DEFAULT_VERIFIER_MODEL);
});

test('pickVerifierModel honours FACTCHECK_MODEL when it differs from the generator', () => {
  const picked = pickVerifierModel({ generatorModel: GENERATOR, env: { FACTCHECK_MODEL: 'openai/gpt-x' } });
  assert.equal(picked.model, 'openai/gpt-x');
  assert.equal(picked.substituted, false);
});

test('pickVerifierModel never returns the generator model when FACTCHECK_MODEL is the generator', () => {
  const picked = pickVerifierModel({ generatorModel: GENERATOR, env: { FACTCHECK_MODEL: GENERATOR } });
  assert.notEqual(picked.model, GENERATOR);
  assert.equal(picked.substituted, true);
  assert.ok(picked.note.includes(picked.model), picked.note);
});

test('pickVerifierModel never returns the generator model when the default is the generator', () => {
  const picked = pickVerifierModel({ generatorModel: DEFAULT_VERIFIER_MODEL, env: {} });
  assert.notEqual(picked.model, DEFAULT_VERIFIER_MODEL);
  assert.equal(picked.model, VERIFIER_CHAIN[1]);
});

test('pickVerifierModel skips every chain entry equal to the generator', () => {
  const picked = pickVerifierModel({ generatorModel: VERIFIER_CHAIN[0], env: { FACTCHECK_MODEL: VERIFIER_CHAIN[0] } });
  assert.equal(picked.model, VERIFIER_CHAIN[1]);
});

test('pickVerifierModel with no generator model keeps the configured verifier', () => {
  const picked = pickVerifierModel({ generatorModel: undefined, env: {} });
  assert.equal(picked.model, DEFAULT_VERIFIER_MODEL);
  assert.equal(picked.substituted, false);
});

// ── makeVerifier ────────────────────────────────────────────────────────────

function okResponse(content) {
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
}

test('makeVerifier returns the text of the model answer', async () => {
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn: async () => okResponse('{"claims":[]}') });
  assert.equal(await verify('prompt'), '{"claims":[]}');
});

test('makeVerifier sends the prompt to the model it was given at temperature 0', async () => {
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return okResponse('ok'); };
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn });
  await verify('the prompt text');
  assert.equal(sent[0].model, DEFAULT_VERIFIER_MODEL);
  assert.equal(sent[0].temperature, 0);
  assert.equal(sent[0].messages[0].content, 'the prompt text');
});

test('makeVerifier rejects when the model answers with an error', async () => {
  const fetchFn = async () => ({ ok: false, status: 502, json: async () => ({ error: { message: 'bad gateway' } }) });
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn });
  await assert.rejects(verify('prompt'), /verifier error: bad gateway/);
});

test('makeVerifier rejects when the model answer has no text', async () => {
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn: async () => okResponse('   ') });
  await assert.rejects(verify('prompt'), /no text/);
});

test('makeVerifier rejects when the network call throws', async () => {
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn: async () => { throw new Error('ECONNRESET'); } });
  await assert.rejects(verify('prompt'), /ECONNRESET/);
});

test('makeVerifier rejects when the timeout fires before the model answers', async () => {
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn: () => new Promise(() => {}), timeoutMs: 20 });
  await assert.rejects(verify('prompt'), /timed out after 20 ms/);
});

test('makeVerifier aborts the network call when the timeout fires', async () => {
  let seenSignal = null;
  const fetchFn = (url, init) => { seenSignal = init.signal; return new Promise(() => {}); };
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn, timeoutMs: 20 });
  await assert.rejects(verify('prompt'));
  assert.equal(seenSignal.aborted, true);
});

test('maxTokensFor is min(16000, 800 + 120 * N)', async () => {
  const { maxTokensFor } = await import('./verifier.js');
  assert.equal(maxTokensFor(0), 800);
  assert.equal(maxTokensFor(10), 2000);
  assert.equal(maxTokensFor(120), 15200);
  assert.equal(maxTokensFor(500), 16000);
  assert.equal(maxTokensFor(undefined), 800);
});

test('maxTokensFor leaves room for a full entry (quote of 25 words) for every sentence', async () => {
  const { maxTokensFor } = await import('./verifier.js');
  // A worst-case entry is about 90 tokens. The old 60 per sentence cut a 40-sentence answer off.
  for (const n of [10, 40, 100, 120]) assert.ok(maxTokensFor(n) >= 90 * n + 300, `n=${n}`);
});

test('makeVerifier reports the finish reason through meta', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"s":[' }, finish_reason: 'length' }] }) });
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn });
  const meta = {};
  assert.equal(await verify('prompt', { meta }), '{"s":[');
  assert.equal(meta.finishReason, 'length');
});

test('makeVerifier sizes max_tokens to the number of sentences', async () => {
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return okResponse('ok'); };
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn });
  await verify('prompt', { sentenceCount: 50 });
  assert.equal(sent[0].max_tokens, 6800);
});

test('timeoutForSentences grows with the article and is clamped to 5 s .. 90 s', () => {
  assert.equal(timeoutForSentences(10, {}), 28000);
  assert.equal(timeoutForSentences(40, {}), 52000);
  assert.equal(timeoutForSentences(120, {}), 90000);
  assert.equal(timeoutForSentences(1, {}), 20800);
  assert.ok(timeoutForSentences(60, {}) > timeoutForSentences(30, {}));
});

test('timeoutForSentences keeps the default with no usable count and obeys an explicit env value', () => {
  assert.equal(timeoutForSentences(0, {}), 45000);
  assert.equal(timeoutForSentences(NaN, {}), 45000);
  assert.equal(timeoutForSentences(100, { FACTCHECK_TIMEOUT_MS: '30000' }), 30000);
  assert.equal(timeoutForSentences(5, { FACTCHECK_TIMEOUT_MS: '999999' }), 90000);
  assert.equal(timeoutForSentences(5, { FACTCHECK_TIMEOUT_MS: '  ' }), 24000);
});
