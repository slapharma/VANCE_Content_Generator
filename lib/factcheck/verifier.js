// lib/factcheck/verifier.js
//
// The model call behind the claims and title checks. makeVerifier() returns verify(prompt),
// which resolves to the model's text or throws. gate.js turns a throw, a timeout or an empty
// answer into a "not checked" report, never into a pass.
//
// Model choice. FACTCHECK_MODEL when set. Otherwise anthropic/claude-sonnet-5.5: a different
// model from the generator's default (anthropic/claude-sonnet-5), so the checker does not
// share the generator's blind spots; it is a slug this repo already uses, it is on the
// direct-Anthropic path in llm-provider.js, and it is cheaper and faster than Opus, which
// matters inside the run's time budget. When the configured verifier is the generator's own
// model, pickVerifierModel moves to the next different one in VERIFIER_CHAIN and says so.

import { chatCompletion } from '../llm-provider.js';
import { recordLlmUsage, recordLlmFailure } from '../usage.js';

// Every anthropic/ slug here must be in ANTHROPIC_MODEL_IDS and map to an Anthropic ID that
// is still served. 4.5 slugs were retired by Anthropic (404 not_found_error), which turned every
// model check into "not checked". verifier.test.js fails when a slug has no mapping.
export const DEFAULT_VERIFIER_MODEL = 'anthropic/claude-sonnet-5.5';
export const VERIFIER_CHAIN = [DEFAULT_VERIFIER_MODEL, 'anthropic/claude-opus-5.5', 'google/gemini-2.5-pro'];
// The default wait for the model. Env FACTCHECK_TIMEOUT_MS overrides it, clamped to 5 s .. 90 s.
export const VERIFIER_TIMEOUT_MS = 45000;
export const MIN_TIMEOUT_MS = 5000;
export const MAX_TIMEOUT_MS = 90000;

/** The verifier timeout in ms: FACTCHECK_TIMEOUT_MS when it is a number (clamped), else the default. */
export function verifierTimeoutMs(env = process.env) {
  const raw = env?.FACTCHECK_TIMEOUT_MS;
  if (raw == null || String(raw).trim() === '') return VERIFIER_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return VERIFIER_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(n)));
}

/**
 * The wait for the model, sized to the article: 20 s + 0.8 s per sentence, clamped to
 * MIN_TIMEOUT_MS .. MAX_TIMEOUT_MS. The answer is one entry per sentence (50 to 90 tokens each),
 * so a long article needs more time than a short one. An explicit FACTCHECK_TIMEOUT_MS wins and
 * stays fixed. With no usable sentence count the default is kept.
 */
export function timeoutForSentences(sentenceCount, env = process.env) {
  const raw = env?.FACTCHECK_TIMEOUT_MS;
  if (raw != null && String(raw).trim() !== '') return verifierTimeoutMs(env);
  if (!Number.isFinite(sentenceCount) || sentenceCount <= 0) return VERIFIER_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(20000 + 800 * Math.floor(sentenceCount))));
}

/**
 * max_tokens for the answer: min(16000, 800 + 120 * N). One entry is {"i":12,"v":"supported",
 * "q":"<4 to 25 words copied from the source>","design":""}, which is 50 to 90 tokens; the old
 * 60 per sentence cut the JSON off mid-entry on a long article, and a cut-off object cannot be parsed.
 */
export function maxTokensFor(sentenceCount) {
  const n = Number.isFinite(sentenceCount) && sentenceCount > 0 ? Math.floor(sentenceCount) : 0;
  return Math.min(16000, 800 + 120 * n);
}

/**
 * @param {{generatorModel?: string, env?: object}} opts
 * @returns {{ model: string, substituted: boolean, note: string|null }}
 */
export function pickVerifierModel({ generatorModel, env = process.env } = {}) {
  const wanted = (env.FACTCHECK_MODEL || '').trim() || DEFAULT_VERIFIER_MODEL;
  if (!generatorModel || wanted !== generatorModel) return { model: wanted, substituted: false, note: null };
  const next = VERIFIER_CHAIN.find(m => m !== generatorModel) || null;
  if (!next) return { model: wanted, substituted: false, note: 'the verifier is the same model as the generator' };
  return { model: next, substituted: true, note: `the configured verifier (${wanted}) is the generator model, so ${next} was used` };
}

/**
 * @param {{model: string, fetchFn?: Function, timeoutMs?: number}} opts
 * @returns {(prompt: string, opts?: {sentenceCount?: number, meta?: {finishReason?: string|null}}) => Promise<string>}
 */
export function makeVerifier({ model, fetchFn = fetch, timeoutMs = VERIFIER_TIMEOUT_MS } = {}) {
  /** @param {string} prompt  @param {{sentenceCount?: number}} [opts] sizes max_tokens to the answer */
  return async function verify(prompt, { sentenceCount, meta } = {}) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error(`verifier timed out after ${timeoutMs} ms`)); }, timeoutMs);
    });
    // The abort reaches the network call; the race below is the hard limit if a fetch ignores it.
    const abortableFetch = (url, init = {}) => fetchFn(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal });
    try {
      const data = await Promise.race([
        chatCompletion({ model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokensFor(sentenceCount ?? 40), temperature: 0, fetchFn: abortableFetch }),
        timeout,
      ]);
      if (data?.usage) {
        recordLlmUsage({ model, usage: data.usage, source: 'factcheck', outcome: 'success', variant: null }).catch(() => {});
      } else if (data?.error) {
        recordLlmFailure({ model, source: 'factcheck', failureReason: data.error?.message || data.error?.code }).catch(() => {});
      }
      if (data?.error) throw new Error(`verifier error: ${String(data.error.message || data.error.code).slice(0, 200)}`);
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error('verifier returned no text');
      // The caller may pass a `meta` object to learn why the model stopped ("length" = cut off).
      if (meta && typeof meta === 'object') meta.finishReason = data?.choices?.[0]?.finish_reason ?? null;
      return text;
    } finally {
      clearTimeout(timer);
    }
  };
}
