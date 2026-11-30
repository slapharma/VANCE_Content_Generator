import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeCorrector, pickCorrectorModel, correctorTimeoutMs, maxTokensForCorrection, CORRECTOR_TIMEOUT_MS } from './corrector.js';
import { DEFAULT_VERIFIER_MODEL, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS } from './verifier.js';
import { kv } from '../kv.js';

// The corrector writes usage rows through kv. These tests stub kv so nothing reaches a real store.
// They set OPENROUTER_API_KEY and clear ANTHROPIC_API_KEY, so chatCompletion goes to the stubbed
// OpenRouter fetch and never to Anthropic.

const REAL_KV = { ...kv };
const ORIGINAL_ENV = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };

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

test('pickCorrectorModel: FACTCHECK_CORRECTOR_MODEL first, then FACTCHECK_MODEL, then the verifier default', () => {
  assert.equal(pickCorrectorModel({}), DEFAULT_VERIFIER_MODEL);
  assert.equal(pickCorrectorModel({ FACTCHECK_MODEL: 'm/verifier' }), 'm/verifier');
  assert.equal(pickCorrectorModel({ FACTCHECK_MODEL: 'm/verifier', FACTCHECK_CORRECTOR_MODEL: ' m/corrector ' }), 'm/corrector');
  assert.equal(pickCorrectorModel({ FACTCHECK_CORRECTOR_MODEL: '   ' }), DEFAULT_VERIFIER_MODEL);
});

test('correctorTimeoutMs defaults to the verifier default and clamps to 5 s .. 90 s', () => {
  assert.equal(correctorTimeoutMs({}), CORRECTOR_TIMEOUT_MS);
  assert.equal(correctorTimeoutMs({ FACTCHECK_CORRECTOR_TIMEOUT_MS: '' }), CORRECTOR_TIMEOUT_MS);
  assert.equal(correctorTimeoutMs({ FACTCHECK_CORRECTOR_TIMEOUT_MS: 'soon' }), CORRECTOR_TIMEOUT_MS);
  assert.equal(correctorTimeoutMs({ FACTCHECK_CORRECTOR_TIMEOUT_MS: '1' }), MIN_TIMEOUT_MS);
  assert.equal(correctorTimeoutMs({ FACTCHECK_CORRECTOR_TIMEOUT_MS: '9999999' }), MAX_TIMEOUT_MS);
  assert.equal(correctorTimeoutMs({ FACTCHECK_CORRECTOR_TIMEOUT_MS: '30000' }), 30000);
});

test('maxTokensForCorrection is min(6000, 500 + 400 * count)', () => {
  assert.equal(maxTokensForCorrection(0), 500);
  assert.equal(maxTokensForCorrection(3), 1700);
  assert.equal(maxTokensForCorrection(99), 6000);
  assert.equal(maxTokensForCorrection(undefined), 500);
});

function okResponse(content) {
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
}

test('makeCorrector returns the model text and sends the prompt at temperature 0 with max_tokens sized to the count', async () => {
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return okResponse('{"c":[]}'); };
  const correct = makeCorrector({ model: 'm/x', fetchFn });
  assert.equal(await correct('the prompt', { count: 2 }), '{"c":[]}');
  assert.equal(sent[0].model, 'm/x');
  assert.equal(sent[0].temperature, 0);
  assert.equal(sent[0].messages[0].content, 'the prompt');
  assert.equal(sent[0].max_tokens, 1300);
});

test('makeCorrector rejects on a model error, an empty answer, a network error and a timeout (aborting the call)', async () => {
  await assert.rejects(makeCorrector({ model: 'm/x', fetchFn: async () => ({ ok: false, status: 502, json: async () => ({ error: { message: 'bad gateway' } }) }) })('p'), /corrector error: bad gateway/);
  await assert.rejects(makeCorrector({ model: 'm/x', fetchFn: async () => okResponse('  ') })('p'), /no text/);
  await assert.rejects(makeCorrector({ model: 'm/x', fetchFn: async () => { throw new Error('ECONNRESET'); } })('p'), /ECONNRESET/);
  let signal = null;
  await assert.rejects(makeCorrector({ model: 'm/x', fetchFn: (u, init) => { signal = init.signal; return new Promise(() => {}); }, timeoutMs: 20 })('p'), /timed out after 20 ms/);
  assert.equal(signal.aborted, true);
});
