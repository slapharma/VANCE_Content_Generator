import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeVisionVerifier, buildVisionMessages, visionTimeoutMs, pickVisionModel,
  DEFAULT_VISION_MODEL, VISION_TIMEOUT_MS, MIN_VISION_TIMEOUT_MS, MAX_VISION_TIMEOUT_MS,
} from './vision.js';
import { DEFAULT_VERIFIER_MODEL } from './verifier.js';
import { kv } from '../kv.js';

// kv is stubbed so the usage rows reach no real store. OPENROUTER_API_KEY is set and
// ANTHROPIC_API_KEY cleared, so chatCompletion goes to the stubbed fetch.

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

const okResponse = content => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });

test('the default vision model is the text verifier default, and FACTCHECK_VISION_MODEL overrides it', () => {
  assert.equal(DEFAULT_VISION_MODEL, DEFAULT_VERIFIER_MODEL);
  assert.equal(pickVisionModel({}), DEFAULT_VISION_MODEL);
  assert.equal(pickVisionModel({ FACTCHECK_VISION_MODEL: '   ' }), DEFAULT_VISION_MODEL);
  assert.equal(pickVisionModel({ FACTCHECK_VISION_MODEL: ' google/gemini-2.5-pro ' }), 'google/gemini-2.5-pro');
});

test('visionTimeoutMs defaults, reads FACTCHECK_VISION_TIMEOUT_MS and clamps it to 5 s .. 60 s', () => {
  assert.equal(visionTimeoutMs({}), VISION_TIMEOUT_MS);
  assert.equal(visionTimeoutMs({ FACTCHECK_VISION_TIMEOUT_MS: '' }), VISION_TIMEOUT_MS);
  assert.equal(visionTimeoutMs({ FACTCHECK_VISION_TIMEOUT_MS: 'abc' }), VISION_TIMEOUT_MS);
  assert.equal(visionTimeoutMs({ FACTCHECK_VISION_TIMEOUT_MS: '20000' }), 20000);
  assert.equal(visionTimeoutMs({ FACTCHECK_VISION_TIMEOUT_MS: '1' }), MIN_VISION_TIMEOUT_MS);
  assert.equal(visionTimeoutMs({ FACTCHECK_VISION_TIMEOUT_MS: '9999999' }), MAX_VISION_TIMEOUT_MS);
  assert.equal(visionTimeoutMs({ FACTCHECK_VISION_TIMEOUT_MS: '-5' }), MIN_VISION_TIMEOUT_MS);
});

test('the message is in the OpenRouter shape without an Anthropic key and in the Anthropic shape with one', () => {
  const or = buildVisionMessages({ model: DEFAULT_VISION_MODEL, prompt: 'P', image: IMAGE });
  assert.equal(or[0].content[0].type, 'image_url');
  assert.equal(or[0].content[0].image_url.url, 'data:image/jpeg;base64,AAAA');
  assert.deepEqual(or[0].content[1], { type: 'text', text: 'P' });
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  const an = buildVisionMessages({ model: DEFAULT_VISION_MODEL, prompt: 'P', image: IMAGE });
  assert.deepEqual(an[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } });
  // A model Anthropic does not serve stays in the OpenRouter shape even with the key set.
  const other = buildVisionMessages({ model: 'google/gemini-2.5-pro', prompt: 'P', image: IMAGE });
  assert.equal(other[0].content[0].type, 'image_url');
});

test('makeVisionVerifier sends the image and the prompt at temperature 0 and returns the answer text', async () => {
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return okResponse('{"rules":[]}'); };
  const verify = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn });
  assert.equal(await verify('the prompt', { image: IMAGE }), '{"rules":[]}');
  assert.equal(sent[0].model, DEFAULT_VISION_MODEL);
  assert.equal(sent[0].temperature, 0);
  assert.equal(sent[0].messages[0].content[0].image_url.url, 'data:image/jpeg;base64,AAAA');
  assert.equal(sent[0].messages[0].content[1].text, 'the prompt');
});

test('makeVisionVerifier rejects with no image, an error body, an empty answer, a network error and a timeout', async () => {
  const good = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: async () => okResponse('x') });
  await assert.rejects(good('p', {}), /no image/);
  await assert.rejects(good('p', { image: { mediaType: 'image/jpeg', base64: '' } }), /no image/);
  const err = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: async () => ({ ok: false, status: 502, json: async () => ({ error: { message: 'bad gateway' } }) }) });
  await assert.rejects(err('p', { image: IMAGE }), /vision verifier error: bad gateway/);
  const empty = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: async () => okResponse('  ') });
  await assert.rejects(empty('p', { image: IMAGE }), /no text/);
  const net = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: async () => { throw new Error('ECONNRESET'); } });
  await assert.rejects(net('p', { image: IMAGE }), /ECONNRESET/);
  let signal;
  const slow = makeVisionVerifier({ model: DEFAULT_VISION_MODEL, fetchFn: (u, init) => { signal = init.signal; return new Promise(() => {}); }, timeoutMs: 20 });
  await assert.rejects(slow('p', { image: IMAGE }), /timed out after 20 ms/);
  assert.equal(signal.aborted, true);
});
