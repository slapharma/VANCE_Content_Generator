// lib/factcheck/enforce.js
//
// Phase 5a: the enforcement check. Every place that moves a content item forward calls
// assertFactChecked(item, { target }) BEFORE it writes, sends an email or calls WordPress.
//
//   mode 'off'      no check, no effect.
//   mode 'shadow'   the check runs and is only logged (one "[factcheck] would_block" line). The
//                   caller goes on exactly as before. Phase 6 reads these lines.
//   mode 'enforce'  a failed check refuses the move.
//
// FAIL CLOSED. The mode is read here, not with getFactCheckMode: that function turns a KV read
// error into 'shadow', which is right while shadow changes nothing and wrong here. A read error
// and a value that is set but not valid both give 'enforce'. Only an unset key gives 'shadow'.
// "No report on the item" is "not pass". A malformed report is "not pass". Nothing here throws.

import { kv } from '../kv.js';
import { FACTCHECK_MODE_KEY, FACTCHECK_MODES } from './mode.js';
import { REPORT_VERSION, sha256, categoryOf } from './gate.js';
import { profileForItem, isAreaIgnored } from './profiles.js';

// Where the item is going. 'auto_publish' is the unattended path of an automation rule that needs
// no reviewer: only a clean 'pass' may go that way. A 'corrected' article needs a human.
export const ENFORCE_TARGETS = ['in_review', 'approved', 'scheduled', 'published', 'auto_publish'];

/**
 * Read the fact-check mode for enforcement.
 * @returns {Promise<{ mode: 'off'|'shadow'|'enforce', readFailed: boolean }>}
 */
export async function readEnforceMode(kvClient = kv) {
  let value;
  try {
    value = await kvClient.get(FACTCHECK_MODE_KEY);
  } catch {
    return { mode: 'enforce', readFailed: true };
  }
  if (value === null || value === undefined) return { mode: 'shadow', readFailed: false };
  if (typeof value === 'string' && FACTCHECK_MODES.includes(value)) return { mode: value, readFailed: false };
  // Set, but not a mode we know: the operator meant something. Do not open the gate.
  return { mode: 'enforce', readFailed: false };
}

const refuse = reason => ({ ok: false, reason });

/**
 * Is the stored report a report for the item as it is NOW? Pure. It checks the report version,
 * the body hash, the title hash and the hero image address. It does not look at the verdict.
 * A hash that is missing from the report is a failure, never a skip.
 * @returns {{ ok: boolean, reason: string|null }}
 */
export function reportMatchesItem(item) {
  try {
    const fc = item?.factCheck;
    if (!fc || typeof fc !== 'object' || Array.isArray(fc)) return refuse('no_report');
    if (fc.version !== REPORT_VERSION) return refuse('report_version');
    if (typeof fc.bodyHash !== 'string' || !fc.bodyHash) return refuse('body_hash_missing');
    if (typeof fc.titleHash !== 'string' || !fc.titleHash) return refuse('title_hash_missing');
    // sha256 turns its input into text, so a number 12345 hashes like the text "12345". Only text counts.
    // The report was made for text, so a value of another type is a changed body or title.
    if (typeof item.body !== 'string') return refuse('body_changed');
    if (typeof item.title !== 'string') return refuse('title_changed');
    if (fc.bodyHash !== sha256(item.body)) return refuse('body_changed');
    if (fc.titleHash !== sha256(item.title)) return refuse('title_changed');
    // The excerpt is published with the article. An item with no excerpt hashes like ''.
    if (typeof fc.excerptHash !== 'string' || !fc.excerptHash) return refuse('excerpt_hash_missing');
    if (item.excerpt != null && typeof item.excerpt !== 'string') return refuse('excerpt_changed');
    if (fc.excerptHash !== sha256(item.excerpt)) return refuse('excerpt_changed');

    // The category decides which rules the checks apply, so the report must be for this category.
    if (typeof fc.category !== 'string' || !fc.category) return refuse('category_missing');
    if (fc.category !== categoryOf(item.category)) return refuse('category_changed');
    // The check level decides how strict the verdict was. The report must have been made at this level.
    // The level follows the category, the WordPress slug and the sub-category (see profileForItem).
    if (typeof fc.profile !== 'string' || !fc.profile) return refuse('profile_missing');
    if (fc.profile !== profileForItem(item)) return refuse('profile_changed');

    // A report made by the text gate alone has no hero part. It does not cover the image.
    const heroArea = fc.areas && typeof fc.areas === 'object' ? fc.areas.hero : undefined;
    if (typeof heroArea !== 'string' || !fc.hero || typeof fc.hero !== 'object') return refuse('hero_not_checked');

    const hasHero = !!item.heroImageUrl;
    if (heroArea === 'not_applicable') {
      // The report says "there was no image". An image now means the report is old.
      if (hasHero) return refuse('hero_changed');
    } else {
      if (typeof fc.heroSrcHash !== 'string' || !fc.heroSrcHash) return refuse('hero_hash_missing');
      if (!hasHero || typeof item.heroImageUrl !== 'string' || fc.heroSrcHash !== sha256(item.heroImageUrl)) return refuse('hero_changed');
      // The hero rules came from the category the hero check was run with. It must be this one.
      if (typeof fc.hero.category !== 'string' || !fc.hero.category) return refuse('hero_category_changed');
      if (fc.hero.category !== categoryOf(item.category)) return refuse('hero_category_changed');
    }
    return { ok: true, reason: null };
  } catch {
    return refuse('malformed');
  }
}

/**
 * Pure check of one item. `ok` is true only when the item has a current report that passed.
 * `reason` is a short fixed code and never holds source text.
 * @param {object} item  the content item as it will be after the move (with its stored factCheck)
 * @param {{ target: string }} opts
 * @returns {{ ok: boolean, reason: string|null }}
 */
export function evaluateFactCheck(item, { target } = {}) {
  try {
    if (!ENFORCE_TARGETS.includes(target)) return refuse('bad_target');
    const fc = item?.factCheck;
    if (!fc || typeof fc !== 'object' || Array.isArray(fc)) return refuse('no_report');
    if (fc.version !== REPORT_VERSION) return refuse('report_version');
    if (fc.verdict !== 'pass' && fc.verdict !== 'corrected') return refuse(fc.verdict === 'blocked' ? 'blocked' : 'bad_verdict');

    const match = reportMatchesItem(item);
    if (!match.ok) return match;

    // The hero part must be complete: checked, or "no image". A hero that exists and was not
    // checked, and a hero that was checked and failed, are both a refusal.
    // The light profile accepts a hero that could not be judged, and a hero problem is only a note.
    const profile = profileForItem(item);
    const heroArea = fc.areas.hero;
    if (heroArea !== 'checked' && heroArea !== 'not_applicable' && !isAreaIgnored(profile, 'hero', heroArea)) return refuse('hero_not_checked');
    if (heroArea === 'checked') {
      if (typeof fc.heroHash !== 'string' || !fc.heroHash) return refuse('hero_hash_missing');
      if (fc.hero.pass !== true && profile !== 'light') return refuse('hero_failed');
    }

    // The verdict is a stored claim. Check it against the report's own counts and areas.
    // counts must be a plain object whose numbers are whole and not negative. fail is required and
    // must be exactly 0; a value that is not a number is not "no fail".
    const counts = fc.counts;
    if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return refuse('counts_invalid');
    const wholeCount = n => typeof n === 'number' && Number.isInteger(n) && n >= 0;
    if (!wholeCount(counts.fail) || counts.fail !== 0) return refuse('checks_failed');
    for (const k of ['pass', 'note']) {
      if (counts[k] !== undefined && !wholeCount(counts[k])) return refuse('counts_invalid');
    }
    // The checks list must agree with counts: if it is there it is an array with no failed entry.
    if (fc.checks !== undefined) {
      if (!Array.isArray(fc.checks)) return refuse('checks_invalid');
      if (fc.checks.some(c => !c || typeof c !== 'object' || c.result === 'fail')) return refuse('checks_failed');
    }
    const applicable = Object.entries(fc.areas).filter(([a, st]) => !isAreaIgnored(profile, a, st)).map(([, st]) => st);
    // Only a standard or light report may have no applicable area (an article with no source).
    if ((applicable.length === 0 && profile === 'strict') || !applicable.every(a => a === 'checked')) return refuse('area_not_checked');

    if (target === 'auto_publish' && fc.verdict !== 'pass') return refuse('needs_human_review');
    return { ok: true, reason: null };
  } catch {
    return refuse('malformed');
  }
}

/**
 * The call every forward move makes before it writes.
 * @param {object} item  the item as it will be after the move
 * @param {{ target: string, kvClient?: object }} opts
 * @returns {Promise<{ ok: boolean, enforced: boolean, mode: string, reason: string|null, wouldBlock: boolean }>}
 */
export async function assertFactChecked(item, { target, kvClient = kv } = {}) {
  const { mode } = await readEnforceMode(kvClient);
  if (mode === 'off') return { ok: true, enforced: false, mode, reason: null, wouldBlock: false };

  let result;
  try {
    result = evaluateFactCheck(item, { target });
  } catch {
    result = refuse('check_error');
  }

  if (mode === 'shadow') {
    const wouldBlock = !result.ok;
    if (wouldBlock) {
      console.log(`[factcheck] would_block id=${String(item?.id ?? '-').slice(0, 40)} target=${target} reason=${result.reason}`);
    }
    return { ok: true, enforced: false, mode, reason: wouldBlock ? result.reason : null, wouldBlock };
  }

  return { ok: result.ok, enforced: true, mode, reason: result.ok ? null : result.reason, wouldBlock: !result.ok };
}
