// lib/factcheck/shadow.js
//
// The fact-check gate as the automation run uses it, in SHADOW mode (Phase 2): run the checks
// on a stored article and save the report on the content item as `factCheck`. Nothing else
// changes: no status, no block, no edit of the article, no notification, no publishing.
//
// It never throws and never takes the run past its limit. The automation function has a 300 s
// limit and the hero image, the review notice and auto-publish still follow the gate, so:
//  - the verifier call has a hard timeout (45 s by default, env FACTCHECK_TIMEOUT_MS, 5..90 s),
//  - the verifier runs only when elapsed + timeout + RESERVE_MS fits inside HARD_LIMIT_MS. Else
//    it is skipped, the deterministic checks still run, and the report says "not checked" with
//    the reason "run time budget".
//  - a report is never written for an item that no longer exists (a deleted item is not re-created).

import { kv } from '../kv.js';
import { getFactCheckMode } from './mode.js';
import { runFactCheck, sha256, categoryOf } from './gate.js';
import { makeVerifier, pickVerifierModel, timeoutForSentences, VERIFIER_TIMEOUT_MS } from './verifier.js';
import { checkableSentences } from './sentences.js';
import { checkHero, applyHeroToReport, heroNotApplicable, HERO_FETCH_TIMEOUT_MS } from './hero.js';
import { makeVisionVerifier, pickVisionModel, visionTimeoutMs, VISION_TIMEOUT_MS } from './vision.js';

// The function limit, less a safety margin (ms).
export const HARD_LIMIT_MS = 290000;
// Time the run still needs after the gate (ms): the hero image step can take 90 s, and the
// review notice and auto-publish come after it.
export const RESERVE_MS = 110000;

/**
 * True when a run that started at `startedAtMs` still has time for the verifier call:
 * elapsed + timeout + RESERVE_MS <= HARD_LIMIT_MS. Pure; `nowMs` can be injected.
 */
export function withinVerifierBudget(startedAtMs, timeoutMs = VERIFIER_TIMEOUT_MS, nowMs = Date.now()) {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(timeoutMs) || !Number.isFinite(nowMs)) return false;
  const elapsedMs = nowMs - startedAtMs;
  return elapsedMs + timeoutMs + RESERVE_MS <= HARD_LIMIT_MS;
}

/**
 * Save the report on the freshest copy of the item. When the item no longer exists, nothing is
 * written. @returns {Promise<boolean>} true when the report was written
 */
async function saveReport(kvClient, id, report) {
  const live = await kvClient.get(`content:${id}`);
  if (!live) return false;
  await kvClient.set(`content:${id}`, { ...live, factCheck: report });
  return true;
}

/**
 * @param {object} args
 * @param {object} args.content  the stored content item (has id, title, body, category)
 * @param {object|null} args.packet  the source packet, as held in memory by the run
 * @param {string} [args.generatorModel]  the model that wrote the article
 * @param {number} args.runStartedAt  Date.now() at the start of the run
 * @param {Function} [args.fetchFn]
 * @param {object} [args.kvClient]
 * @param {Function} [args.verify]  overrides the model call (tests)
 * @param {object} [args.env]  overrides process.env for the timeout (tests)
 * @param {number} [args.nowMs]  overrides Date.now() for the budget (tests)
 * @returns {Promise<object|null>} the report, or null when the gate is off or has nothing to check
 */
export async function runShadowFactCheck({ content, packet, generatorModel, runStartedAt, fetchFn = fetch, kvClient = kv, verify, env = process.env, nowMs = Date.now() } = {}) {
  let report = null;
  try {
    if (!content?.id) return null;
    const mode = await getFactCheckMode(kvClient);
    if (mode === 'off') return null;

    const picked = pickVerifierModel({ generatorModel: String(generatorModel || '').split(' (')[0] });
    // The wait grows with the article (more sentences, a longer answer). The run budget uses the same value.
    let sentenceCount = 0;
    try { sentenceCount = checkableSentences(content.body || '').sentences.length; } catch { /* keep the default wait */ }
    const timeoutMs = timeoutForSentences(sentenceCount, env);
    // The budget skips the model call. It matters only when a source exists: with no source the gate
    // makes no model call anyway, and a skip reason would block a standard or light item for nothing.
    const hasSource = !!packet && typeof packet === 'object' && packet.kind !== 'none';
    const inBudget = !hasSource || withinVerifierBudget(runStartedAt, timeoutMs, nowMs);
    report = await runFactCheck({
      item: content,
      packet,
      verify: verify || makeVerifier({ model: picked.model, fetchFn, timeoutMs }),
      model: picked.model,
      mode, // recorded on the report; this file never refuses anything (enforce.js does)
      notes: picked.note ? [picked.note] : [],
      skipVerifierReason: inBudget ? null : 'run time budget',
    });

    const saved = await saveReport(kvClient, content.id, report);
    const c = report.counts || {};
    console.log(`[factcheck] ${content.id.slice(0, 8)} mode=${mode} verdict=${report.verdict}${report.reason ? `(${report.reason})` : ''} pass=${c.pass || 0} fail=${c.fail || 0} note=${c.note || 0} ${report.tookMs}ms${saved ? '' : ' (item gone, report not saved)'}`);
    return report;
  } catch (err) {
    // The article is already stored and the run goes on. Try to leave a blocked report.
    console.warn(`[factcheck] shadow check failed: ${String(err?.message || err).slice(0, 150)}`);
    try {
      if (!report && content?.id) {
        report = await runFactCheck({ item: content, packet, verify: null, skipVerifierReason: 'the gate failed before it could run', notes: [], mode: 'shadow' });
      }
      if (report && content?.id) {
        await saveReport(kvClient, content.id, report);
        return report;
      }
    } catch { /* nothing more to do */ }
    return report;
  }
}

// --- The hero image check, SHADOW mode (Phase 3) ----------------------------------------------
// Runs AFTER the hero step of the run. It adds the hero checks and `heroHash` to the report the
// text gate saved on the item. It never makes, replaces or removes an image, and it never throws.

// Time the run still needs after the hero check (ms): the review notice and auto-publish.
export const HERO_RESERVE_MS = 40000;

/**
 * True when a run that started at `startedAtMs` still has time for the hero check: the image
 * fetch (a URL image), the vision call and HERO_RESERVE_MS must fit inside HARD_LIMIT_MS. Pure.
 */
export function withinHeroBudget(startedAtMs, visionTimeoutMsValue = VISION_TIMEOUT_MS, nowMs = Date.now(), fetchTimeoutMs = HERO_FETCH_TIMEOUT_MS) {
  if (![startedAtMs, visionTimeoutMsValue, nowMs, fetchTimeoutMs].every(Number.isFinite)) return false;
  return (nowMs - startedAtMs) + visionTimeoutMsValue + fetchTimeoutMs + HERO_RESERVE_MS <= HARD_LIMIT_MS;
}

/**
 * @param {object} args
 * @param {object} args.content  the content item as the run holds it (id, category, heroImageUrl, heroImageType)
 * @param {string} [args.category]  the rule's category; defaults to content.category
 * @param {number} args.runStartedAt  Date.now() at the start of the run
 * @param {Function} [args.verify]  overrides the vision model call (tests)
 * @returns {Promise<object|null>} the updated report, or null when the gate is off, the item or its report is gone, or nothing could be saved
 */
export async function runShadowHeroCheck({ content, category, runStartedAt, fetchFn = fetch, kvClient = kv, verify, env = process.env, nowMs = Date.now(), resolveHost } = {}) {
  const image = content?.heroImageUrl || null;
  const cat = category ?? content?.category;
  const model = pickVisionModel(env);
  const source = content?.heroImageType || null;
  const save = async hero => {
    const live = await kvClient.get(`content:${content.id}`);
    if (!live) return null; // a deleted item is not re-created
    const base = live.factCheck || content.factCheck;
    if (!base) return null; // the text gate left no report: nothing to add to
    // heroSrcHash lets enforce.js tell that the image address changed after this check.
    const srcHash = typeof image === 'string' ? sha256(image) : null;
    const report = applyHeroToReport(structuredClone(base), hero, { model, source, srcHash, category: categoryOf(cat) });
    await kvClient.set(`content:${content.id}`, { ...live, factCheck: report });
    const h = report.hero;
    console.log(`[factcheck] ${content.id.slice(0, 8)} hero status=${h.status} pass=${h.pass} defects=${h.failedDefects.join(',') || '-'}${h.reason ? ` (${h.reason})` : ''} verdict=${report.verdict}`);
    return report;
  };
  try {
    if (!content?.id) return null;
    const mode = await getFactCheckMode(kvClient);
    if (mode === 'off') return null;
    if (!image) return await save(heroNotApplicable('no hero image'));

    const timeoutMs = visionTimeoutMs(env);
    const inBudget = withinHeroBudget(runStartedAt, timeoutMs, nowMs);
    const hero = await checkHero({
      image, category: cat,
      verifier: verify || makeVisionVerifier({ model, fetchFn, timeoutMs }),
      fetchFn, resolveHost,
      skipReason: inBudget ? null : 'run time budget',
    });
    return await save(hero);
  } catch (err) {
    console.warn(`[factcheck] hero check failed: ${String(err?.message || err).slice(0, 150)}`);
    try {
      if (content?.id && image) return await save(await checkHero({ image, category: cat, verifier: null, skipReason: 'the hero check failed before it could run' }));
    } catch { /* nothing more to do */ }
    return null;
  }
}
