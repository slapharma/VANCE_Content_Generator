import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeVisionVerifier, visionTimeoutMs, DEFAULT_VISION_MODEL, VISION_TIMEOUT_MS } from './vision.js';
import { kv } from '../kv.js';

// kv is stubbed so usage rows reach no real store. OPENROUTER_API_KEY is set and ANTHROPIC_API_KEY
// cleared, so chatCompletion goes to the stubbed fetch. Same setup as vision.test.js.

const REAL_KV = { ...kv };
const ORIGINAL_ENV = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };
const IMAGE = { mediaType: 'image/jpeg', base64: 'AAAA' };

beforeEach(() => {
  Object.assign(kv, { lpush: async () => 1, ltrim: async () => 'OK', get: async () => null, set: async () => 'OK' });
  delete process.env.ANTHROPIC_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test-key';
});

afterEach(() => {
  Object.assign(kv, REAL_KV);
  for (const k of Object.keys(ORIGINAL_ENV)) {
    if (ORIGINAL_ENV[k] === undefined) delete process.env[k]; else process.env[k] = ORIGINAL_ENV[k];
  }
});

const replyWith = body => ({ ok: true, status: 200, json: async () => body });

test('an answer whose content is a list of parts, not text, is refused', async () => {
  const verify = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: async () => replyWith({ choices: [{ message: { content: [{ type: 'text', text: '{"rules":[]}' }] } }] }) });
  await assert.rejects(verify('p', { image: IMAGE }), /no text/);
});

test('a response with no choices is refused', async () => {
  const verify = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: async () => replyWith({}) });
  await assert.rejects(verify('p', { image: IMAGE }), /no text/);
});

test('an error object with only a code reports that code and returns no text', async () => {
  const verify = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: async () => ({ ok: false, status: 429, json: async () => ({ error: { code: 'rate_limit' } }) }) });
  await assert.rejects(verify('p', { image: IMAGE }), /vision verifier error: rate_limit/);
});

test('an error object with neither a message nor a code is still refused, not read as text', async () => {
  const verify = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: async () => ({ ok: false, status: 500, json: async () => ({ error: {} }) }) });
  await assert.rejects(verify('p', { image: IMAGE }), /vision verifier error/);
});

test('a timeout value with spaces around the number is read as that number', () => {
  assert.equal(visionTimeoutMs({ FACTCHECK_VISION_TIMEOUT_MS: '  12000  ' }), 12000);
  assert.equal(visionTimeoutMs({ FACTCHECK_VISION_TIMEOUT_MS: '  ' }), VISION_TIMEOUT_MS);
});
