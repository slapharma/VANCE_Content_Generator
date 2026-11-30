// lib/factcheck/vision.js
//
// The model call behind the hero image check (hero.js). makeVisionVerifier() returns
// verifyImage(prompt, { image }), which resolves to the model's text or throws. hero.js turns a
// throw, a timeout or an empty answer into "not checked", never into a pass.
//
// Model: env FACTCHECK_VISION_MODEL when set, else the same default as the text verifier
// (anthropic/claude-sonnet-4.5). It reads images, and it is not an image model the generator
// uses (Gemini or GPT image), so it does not share the generator's blind spots. The call is
// routed by chatCompletion in llm-provider.js: direct to Anthropic when ANTHROPIC_API_KEY is
// set, else through OpenRouter. The two paths take an image in different shapes, so the
// message is built for the path that will serve the model.

import { chatCompletion, usesAnthropicDirect } from '../llm-provider.js';
import { recordLlmUsage, recordLlmFailure } from '../usage.js';
import { DEFAULT_VERIFIER_MODEL } from './verifier.js';

export const DEFAULT_VISION_MODEL = DEFAULT_VERIFIER_MODEL;
// The wait for the model. Env FACTCHECK_VISION_TIMEOUT_MS overrides it, clamped to 5 s .. 60 s.
export const VISION_TIMEOUT_MS = 30000;
export const MIN_VISION_TIMEOUT_MS = 5000;
export const MAX_VISION_TIMEOUT_MS = 60000;
// One short entry for each of at most about ten rules.
export const VISION_MAX_TOKENS = 1500;

/** The vision timeout in ms: FACTCHECK_VISION_TIMEOUT_MS when it is a number (clamped), else the default. */
export function visionTimeoutMs(env = process.env) {
  const raw = env?.FACTCHECK_VISION_TIMEOUT_MS;
  if (raw == null || String(raw).trim() === '') return VISION_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return VISION_TIMEOUT_MS;
  return Math.min(MAX_VISION_TIMEOUT_MS, Math.max(MIN_VISION_TIMEOUT_MS, Math.round(n)));
}

/** FACTCHECK_VISION_MODEL when set, else the default. */
export function pickVisionModel(env = process.env) {
  return (env?.FACTCHECK_VISION_MODEL || '').trim() || DEFAULT_VISION_MODEL;
}

/**
 * The user message for one image and one prompt, in the shape the serving path expects.
 * @param {{model: string, prompt: string, image: {mediaType: string, base64: string}}} args
 */
export function buildVisionMessages({ model, prompt, image }) {
  if (usesAnthropicDirect(model)) {
    return [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } },
      { type: 'text', text: prompt },
    ] }];
  }
  return [{ role: 'user', content: [
    { type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.base64}` } },
    { type: 'text', text: prompt },
  ] }];
}

/**
 * @param {{model?: string, fetchFn?: Function, timeoutMs?: number}} opts
 * @returns {(prompt: string, opts: {image: {mediaType: string, base64: string}}) => Promise<string>}
 */
export function makeVisionVerifier({ model = pickVisionModel(), fetchFn = fetch, timeoutMs = VISION_TIMEOUT_MS } = {}) {
  return async function verifyImage(prompt, { image } = {}) {
    if (!image || typeof image.base64 !== 'string' || !image.base64 || typeof image.mediaType !== 'string') {
      throw new Error('no image to check');
    }
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error(`vision verifier timed out after ${timeoutMs} ms`)); }, timeoutMs);
    });
    const abortableFetch = (url, init = {}) => fetchFn(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal });
    try {
      const data = await Promise.race([
        chatCompletion({ model, messages: buildVisionMessages({ model, prompt, image }), max_tokens: VISION_MAX_TOKENS, temperature: 0, fetchFn: abortableFetch }),
        timeout,
      ]);
      if (data?.usage) {
        recordLlmUsage({ model, usage: data.usage, source: 'factcheck-hero', outcome: 'success', variant: null }).catch(() => {});
      } else if (data?.error) {
        recordLlmFailure({ model, source: 'factcheck-hero', failureReason: data.error?.message || data.error?.code }).catch(() => {});
      }
      if (data?.error) throw new Error(`vision verifier error: ${String(data.error.message || data.error.code).slice(0, 200)}`);
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error('vision verifier returned no text');
      return text;
    } finally {
      clearTimeout(timer);
    }
  };
}
