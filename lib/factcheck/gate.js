// lib/factcheck/gate.js
//
// runFactCheck: runs every check on one article and returns a report. Phase 2 is SHADOW mode:
// the caller saves the report on the item and changes nothing else.
//
// FAIL CLOSED. A missing packet, a packet with no source, a verifier error, timeout or answer
// that does not validate, and any thrown error all give verdict 'blocked'. None gives 'pass'.
// runFactCheck itself never throws.

import { createHash } from 'node:crypto';
import { checkCitation } from './citation.js';
import { checkNumbers } from './numbers.js';
import { checkReferences } from './references.js';
import { buildVerifierPrompt, parseVerifierResponse, verifierSourceText } from './prompt.js';
import { controlTitle } from './quotes.js';
import { judgeSentences } from './claims.js';
import { titleToChecks } from './title.js';
import { clip, words, normaliseQuoteText } from './text.js';
import { cleanLine } from './numbers.js';
import { profileForItem, normaliseProfile, isAreaIgnored, softenChecks } from './profiles.js';

// 2: the report records its check level (profile), and the verdict rules depend on it.
export const REPORT_VERSION = 2;
export const MAX_CHECKS = 60;
// A fail or note keeps up to 220 characters in each text field; a pass keeps 100. 60 checks
// then stay near 40 kB, so the item does not grow by more than that.
const FIELD_MAX = 220;
const PASS_FIELD_MAX = 100;

// Exported so that enforce.js compares with the exact function that wrote bodyHash and titleHash.
export const sha256 = s => createHash('sha256').update(String(s ?? ''), 'utf8').digest('hex');

// The category an item is checked under. A stored item always has one (api/content/index.js
// defaults it to 'uncategorised'); the same default here keeps the stored and the compared value equal.
export const categoryOf = c => c ?? 'uncategorised';

function toIso(now) {
  const d = now instanceof Date ? now : new Date(now ?? Date.now());
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function trimCheck(c) {
  const max = c.result === 'pass' ? PASS_FIELD_MAX : FIELD_MAX;
  return {
    id: String(c.id), area: c.area, result: c.result, defect: c.defect ?? null,
    detail: clip(c.detail, max),
    quote: c.quote ? clip(c.quote, max) : null,
    excerpt: c.excerpt ? clip(c.excerpt, max) : null,
    // The number of the article sentence a claims check is about (the server's numbering).
    ...(Number.isInteger(c.index) ? { index: c.index } : {}),
  };
}

// --- How the claims area is trusted (fail closed) --------------------------------------------
// There is no coverage heuristic any more. The server numbers the article's checkable sentences
// (sentences.js) and the verifier must give a verdict for EVERY number. The claims area is
// "checked" only when the answer holds exactly one valid entry per number (claims.js). Anything
// else, and an article with no sentence or too many, leaves the claims area "not_checked".

// Phrases aimed at a model. A source that holds one is a note for a human reviewer, never a block.
const INSTRUCTION_PHRASES = [
  'ignore previous', 'ignore all previous', 'ignore the above', 'mark every claim', 'mark all claims',
  'you are an ai', 'system prompt', 'disregard previous', 'disregard the above',
];

/**
 * A note check when a source that is not a PubMed record holds an instruction aimed at a model.
 * @returns {object|null}
 */
export function sourceInstructionCheck(packet) {
  if (!packet || packet.kind === 'pubmed') return null;
  const text = normaliseQuoteText(verifierSourceText(packet).slice(0, 700000)).toLowerCase();
  const hit = INSTRUCTION_PHRASES.find(p => text.includes(p));
  if (!hit) return null;
  return {
    id: 'source_instruction_text', area: 'claims', result: 'note', defect: null,
    detail: `The source text holds an instruction aimed at a model ("${hit}"). The verifier was told to treat source text as data. A reviewer should read the source.`,
    quote: null, excerpt: null,
  };
}

/**
 * A defect 6 number fail on a sentence the verifier labelled "background" (and that has no study
 * cue, see claims.js) is probably a general figure, not a figure from the source. It STAYS a
 * failure, and only its detail changes, so the reviewer knows what to confirm. It was a note at
 * first, and that failed open: a study result that the verifier called "background" (for example
 * "fell by 35 percent", which has no study cue) then passed. A figure that nothing confirms
 * cannot give a pass.
 * Changes the check objects in place. Call it only when the claims area was checked.
 * The number check holds the full sentence; the match is on the words of the sentence, so list
 * marks and markup do not matter, and a very short sentence is never matched.
 */
export function markBackgroundNumbers(numberChecks, backgroundNoCue) {
  const keys = backgroundNoCue.map(t => words(cleanLine(t)));
  for (const c of numberChecks) {
    if (c.area !== 'numbers' || c.result !== 'fail' || c.defect !== 6 || !c.sentence) continue;
    const k = words(cleanLine(c.sentence));
    if (k.trim().length < 12) continue;
    if (keys.some(b => b.includes(k))) {
      c.detail = 'The verifier calls this sentence general background. The figure is not in the source: a reviewer must confirm it.';
    }
  }
}

/** All fails first, then notes, then passes; at most MAX_CHECKS kept. */
export function capChecks(checks) {
  const order = { fail: 0, note: 1, pass: 2 };
  const sorted = [...checks].sort((a, b) => order[a.result] - order[b.result]);
  return sorted.slice(0, MAX_CHECKS).map(trimCheck);
}

function emptyReport({ item, packet, model, mode, now }) {
  return {
    version: REPORT_VERSION,
    verdict: 'blocked',
    mode: mode || 'shadow',
    reason: 'not_checked',
    checkedAt: toIso(now),
    model: model || null,
    sourceRef: {
      kind: packet?.kind ?? null,
      pmid: packet?.pmid ?? null,
      doi: packet?.doi ?? null,
      fullTextStatus: packet?.fullTextStatus ?? null,
      hasFullText: !!(packet && typeof packet.fullText === 'string' && packet.fullText.trim()),
    },
    bodyHash: sha256(item?.body),
    titleHash: sha256(item?.title),
    // The excerpt goes to WordPress with the article. The text checks do not read it, so this
    // hash proves only that the excerpt is the one the item had at check time.
    excerptHash: sha256(item?.excerpt),
    // The category the text checks ran with (numbers.js and the clinical-review rule read it).
    category: categoryOf(item?.category),
    // The check level for that category (profiles.js). enforce.js compares it with the item.
    profile: profileForItem(item),
    heroHash: null,
    checks: [],
    edits: [],
    counts: { pass: 0, fail: 0, note: 0 },
    areas: { citation: 'not_checked', numbers: 'not_checked', claims: 'not_checked', title: 'not_checked' },
    notes: [],
    tookMs: 0,
  };
}

/**
 * @param {object} args
 * @param {{title?: string, body?: string, category?: string}} args.item  the article
 * @param {object|null} args.packet  the source packet
 * @param {((prompt: string, opts?: {sentenceCount?: number}) => Promise<string>)|null} args.verify  the model call; null skips the model checks
 * @param {Date|string|number} [args.now]
 * @param {string} [args.model]  the verifier model name, recorded in the report
 * @param {string} [args.mode]  recorded in the report; Phase 2 treats 'enforce' like 'shadow'
 * @param {string[]} [args.notes]  extra notes for the report (for example a model substitution)
 * @param {string} [args.skipVerifierReason]  when set, the verifier is not called and the model areas are not checked
 * @param {Function} [args.fetchFn]  fetch for the light level's PubMed lookups (injectable for tests)
 */
export async function runFactCheck({ item, packet, verify, now, model, mode, notes = [], skipVerifierReason = null, fetchFn = fetch } = {}) {
  const started = Date.now();
  let report;
  try {
    report = emptyReport({ item, packet, model, mode, now });
    report.notes.push(...notes.filter(n => typeof n === 'string').map(n => clip(n, 200)));

    // A standard or light category needs no source. With no source there is nothing to compare,
    // so the four text areas do not apply. An article with no text is still never passed.
    // A skip reason means the run could not be confirmed (a fallback report): never pass then,
    // because the source may exist and only the read or the run failed.
    const noSource = !packet || typeof packet !== 'object' || packet.kind === 'none';
    if (noSource && !skipVerifierReason && report.profile !== 'strict' && typeof item?.body === 'string' && item.body.trim()) {
      for (const a of ['citation', 'numbers', 'claims', 'title']) report.areas[a] = 'not_applicable';
      report.notes.push(`no source required for this category (profile ${report.profile})`);
      // The light level still looks up the article's own references in PubMed. checkReferences never throws.
      const refChecks = [];
      if (report.profile === 'light') {
        const refs = await checkReferences({ title: item.title, body: item.body }, { fetchFn });
        refChecks.push(...refs.checks);
        report.areas.citation = refs.area;
        if (refs.area === 'checked') report.notes.push('references looked up in PubMed (profile light)');
      }
      return finish(report, started, refChecks);
    }

    if (!packet || typeof packet !== 'object') {
      report.notes.push('no source packet was saved for this article');
      return finish(report, started, []);
    }
    if (packet.kind === 'none') {
      report.reason = 'no_source';
      report.notes.push(`the article has no source (${clip(packet.reason || 'no_source_text', 60)})`);
      return finish(report, started, []);
    }

    // An article with no text has nothing to check: never pass it, never call the verifier.
    if (typeof item?.body !== 'string' || !item.body.trim()) {
      report.notes.push('the article has no body text');
      return finish(report, started, []);
    }
    const article = { title: item?.title ?? '', body: item.body, category: item?.category };
    const checks = [];

    // Deterministic checks: they always run.
    try {
      const citationChecks = checkCitation(article, packet);
      checks.push(...citationChecks);
      // "checked" only when a real comparison ran (see withComparisonFlag in citation.js).
      report.areas.citation = packet.kind !== 'pubmed' ? 'not_applicable'
        : citationChecks.some(c => c.id === 'citation.not_compared') ? 'not_checked' : 'checked';
    } catch (err) {
      report.notes.push(`citation check failed: ${clip(err?.message, 100)}`);
    }
    let numberChecks = [];
    try {
      numberChecks = checkNumbers(article, packet);
      checks.push(...numberChecks);
      report.areas.numbers = numberChecks.some(c => c.id === 'numbers.no_source') ? 'not_checked' : 'checked';
    } catch (err) {
      report.notes.push(`numbers check failed: ${clip(err?.message, 100)}`);
    }
    try {
      const instruction = sourceInstructionCheck(packet);
      if (instruction) checks.push(instruction);
    } catch { /* a note only: never stops the gate */ }

    // Model checks: one request for the claims and the title.
    if (skipVerifierReason) {
      report.notes.push(`claims and title not checked: ${clip(skipVerifierReason, 100)}`);
    } else if (typeof verify !== 'function') {
      report.notes.push('claims and title not checked: no verifier');
    } else {
      try {
        const built = buildVerifierPrompt({ title: article.title, body: article.body, packet });
        const count = built.sentences.length;
        report.sentenceCount = count;
        if (built.problem) {
          // No checkable sentence, too many, or too long: nothing is cut and passed.
          report.notes.push(`claims and title not checked: ${clip(built.problem, 100)}`);
        } else {
          if (built.truncated) report.notes.push('the source was cut to fit the verifier request');
          const meta = {};
          const text = await verify(built.prompt, { sentenceCount: count, meta });
          const parsed = parseVerifierResponse(text, count);
          if (!parsed.ok) {
            // Show how the model stopped and the start of what it sent, so the next failure can be read.
            const stop = meta.finishReason ? `, stop_reason ${clip(String(meta.finishReason), 30)}` : '';
            const cut = meta.finishReason === 'length' ? ' (the answer hit max_tokens and was cut off)' : '';
            const raw = clip(String(text ?? '').split(/\s+/).join(' ').trim(), 200);
            report.notes.push(`claims and title not checked: the verifier answer was not valid (${clip(parsed.reason, 100)}${stop})${cut}. Start of the reply: ${raw}`);
          } else {
            // The quotes are searched in exactly the text the verifier was shown.
            const sourceText = built.sourceText;
            const judged = judgeSentences({ sentences: built.sentences, entries: parsed.entries, sourceText });
            checks.push(...judged.checks);
            checks.push(...titleToChecks(controlTitle(parsed.title, { sourceText }), article.title));
            report.areas.claims = 'checked';
            report.areas.title = 'checked';
            // Only now, with the claims checked, may a number fail on background text be softened.
            markBackgroundNumbers(numberChecks, judged.backgroundNoCue);
          }
        }
      } catch (err) {
        report.notes.push(`claims and title not checked: ${clip(err?.message || 'verifier error', 150)}`);
      }
    }
    return finish(report, started, checks);
  } catch (err) {
    // Last resort: never throw, never pass.
    const safe = report || emptyReport({ item, packet, model, mode, now });
    safe.verdict = 'blocked';
    safe.reason = 'not_checked';
    safe.notes.push(`the gate failed: ${clip(err?.message, 150)}`);
    safe.tookMs = Date.now() - started;
    return safe;
  }
}

function finish(report, started, rawChecks) {
  // A profile turns some fails into notes. The counts and the verdict then use the softened list.
  const checks = softenChecks(report.profile, rawChecks);
  const counts = { pass: 0, fail: 0, note: 0 };
  for (const c of checks) counts[c.result] = (counts[c.result] || 0) + 1;
  report.counts = counts;
  report.checks = capChecks(checks);
  if (checks.length > MAX_CHECKS) report.checksOmitted = checks.length - MAX_CHECKS;
  applyVerdict(report);
  report.tookMs = Date.now() - started;
  return report;
}

/**
 * Set report.verdict and report.reason from report.counts and report.areas. One rule for the
 * text gate and for the hero merge (hero.js): any fail blocks; any area that is not checked
 * blocks; only a fully checked report with no fail passes.
 */
export function applyVerdict(report) {
  const counts = report.counts || {};
  const profile = normaliseProfile(report.profile);
  const applicable = Object.entries(report.areas || {}).filter(([a, st]) => !isAreaIgnored(profile, a, st)).map(([, st]) => st);
  // Only a standard or light report may have no applicable area: that is an article with no source.
  const allChecked = (applicable.length > 0 || profile !== 'strict') && applicable.every(a => a === 'checked');
  if ((counts.fail || 0) > 0) {
    report.verdict = 'blocked';
    report.reason = 'checks_failed';
  } else if (!allChecked) {
    report.verdict = 'blocked';
    if (report.reason !== 'no_source') report.reason = 'not_checked';
  } else {
    report.verdict = 'pass';
    report.reason = null;
  }
  return report;
}
