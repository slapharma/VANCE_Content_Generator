import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { pickVerifierModel, makeVerifier, DEFAULT_VERIFIER_MODEL, VERIFIER_CHAIN } from './verifier.js';
import { kv } from '../kv.js';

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

test('maxTokensFor is min(8000, 600 + 60 * N)', async () => {
  const { maxTokensFor } = await import('./verifier.js');
  assert.equal(maxTokensFor(0), 600);
  assert.equal(maxTokensFor(10), 1200);
  assert.equal(maxTokensFor(120), 7800);
  assert.equal(maxTokensFor(500), 8000);
  assert.equal(maxTokensFor(undefined), 600);
});

test('makeVerifier sizes max_tokens to the number of sentences', async () => {
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return okResponse('ok'); };
  const verify = makeVerifier({ model: DEFAULT_VERIFIER_MODEL, fetchFn });
  await verify('prompt', { sentenceCount: 50 });
  assert.equal(sent[0].max_tokens, 3600);
});
