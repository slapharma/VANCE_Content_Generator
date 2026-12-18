// lib/factcheck/corrector.js
//
// The model call behind the correction loop (correct.js). makeCorrector() returns
// correct(prompt, { count }), which resolves to the model's text or throws. correct.js turns a
// throw, a timeout or an answer that does not validate into "blocked", never into a pass.
//
// Model choice: FACTCHECK_CORRECTOR_MODEL when set, else the same route as the text verifier
// (FACTCHECK_MODEL, else DEFAULT_VERIFIER_MODEL). The corrector can only propose. correct.js
// controls every proposal, and the full check runs again on the edited text.

import { chatCompletion } from '../llm-provider.js';
import { recordLlmUsage, recordLlmFailure } from '../usage.js';
import { DEFAULT_VERIFIER_MODEL, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, VERIFIER_TIMEOUT_MS } from './verifier.js';

// The default wait for the model. Env FACTCHECK_CORRECTOR_TIMEOUT_MS overrides it, clamped to 5 s .. 90 s.
export const CORRECTOR_TIMEOUT_MS = VERIFIER_TIMEOUT_MS;

/** The corrector timeout in ms: the env value when it is a number (clamped), else the default. */
export function correctorTimeoutMs(env = process.env) {
  const raw = env?.FACTCHECK_CORRECTOR_TIMEOUT_MS;
  if (raw == null || String(raw).trim() === '') return CORRECTOR_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return CORRECTOR_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(n)));
}

/** The model for the corrector: FACTCHECK_CORRECTOR_MODEL, else FACTCHECK_MODEL, else the verifier default. */
export function pickCorrectorModel(env = process.env) {
  return (env?.FACTCHECK_CORRECTOR_MODEL || '').trim() || (env?.FACTCHECK_MODEL || '').trim() || DEFAULT_VERIFIER_MODEL;
}

/** max_tokens for an answer with one entry per target: min(6000, 500 + 400 * count). */
export function maxTokensForCorrection(count) {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  return Math.min(6000, 500 + 400 * n);
}

/**
 * @param {{model: string, fetchFn?: Function, timeoutMs?: number}} opts
 * @returns {(prompt: string, opts?: {count?: number}) => Promise<string>}
 */
export function makeCorrector({ model, fetchFn = fetch, timeoutMs = CORRECTOR_TIMEOUT_MS } = {}) {
  return async function correct(prompt, { count } = {}) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error(`corrector timed out after ${timeoutMs} ms`)); }, timeoutMs);
    });
    const abortableFetch = (url, init = {}) => fetchFn(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal });
    try {
      const data = await Promise.race([
        chatCompletion({ model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokensForCorrection(count ?? 5), temperature: 0, fetchFn: abortableFetch }),
        timeout,
      ]);
      if (data?.usage) {
        recordLlmUsage({ model, usage: data.usage, source: 'factcheck-correct', outcome: 'success', variant: null }).catch(() => {});
      } else if (data?.error) {
        recordLlmFailure({ model, source: 'factcheck-correct', failureReason: data.error?.message || data.error?.code }).catch(() => {});
      }
      if (data?.error) throw new Error(`corrector error: ${String(data.error.message || data.error.code).slice(0, 200)}`);
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error('corrector returned no text');
      return text;
    } finally {
      clearTimeout(timer);
    }
  };
}
