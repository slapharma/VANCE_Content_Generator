// Phase 5b: the fact-check helpers in index.html (refusal text, badge state, stale hint).
//
// index.html has no module exports, so this test cuts the pure block out of the page between the
// two FACTCHECK-UI markers and runs it with a small escapeHtml. The block must use no other page
// global; if it does, this test fails with a ReferenceError.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sha256 } from './gate.js';
import { loopStatus } from './history.js';

const html = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');
const enforceSrc = readFileSync(fileURLToPath(new URL('./enforce.js', import.meta.url)), 'utf8');
const publishSrc = readFileSync(fileURLToPath(new URL('../../api/publish/index.js', import.meta.url)), 'utf8');

const BEGIN = '// FACTCHECK-UI-BEGIN';
const END = '// FACTCHECK-UI-END';

function loadHelpers() {
  const a = html.indexOf(BEGIN);
  const b = html.indexOf(END);
  assert.ok(a >= 0 && b > a, 'FACTCHECK-UI markers not found in index.html');
  const block = html.slice(a, b);
  const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return new Function('escapeHtml', `${block}
    return { FACT_CHECK_REASON_TEXT, describeFactCheckRefusal, describeFactCheckRunError, factCheckBadgeState, factCheckBadgeHtml, factCheckStaleReason, factCheckProfileText,
      FC_LOOP_TEXT, FC_FIX_ERROR_TEXT, factCheckLoopStatus, factCheckFixBlocker, describeFactCheckFixError, factCheckHistoryLine, factCheckTimelineHtml };`)(escapeHtml);
}

const H = loadHelpers();
const refusal = reason => ({ error: 'fact_check_required', reason });

test('every reason code the server can send has its own sentence', () => {
  const codes = new Set();
  for (const m of enforceSrc.matchAll(/refuse\('([a-z_]+)'\)/g)) codes.add(m[1]);
  for (const m of publishSrc.matchAll(/reason: '([a-z_]+)'/g)) codes.add(m[1]);
  // A sanity floor: a changed regex must not pass this test with an empty set.
  assert.ok(codes.size >= 20, `found only ${codes.size} reason codes`);
  assert.ok(codes.has('hero_unchecked_fallback'), 'publish reason code not found');
  for (const code of codes) {
    assert.ok(H.FACT_CHECK_REASON_TEXT[code], `no sentence for reason code ${code}`);
    const text = H.describeFactCheckRefusal(409, refusal(code));
    assert.ok(text.includes(`(code: ${code})`), `${code}: the code is not shown`);
    assert.ok(!text.includes('did not pass.'), `${code}: fell back to the generic sentence`);
  }
});

test('describeFactCheckRefusal: a refusal gives readable text with the code', () => {
  const t = H.describeFactCheckRefusal(409, refusal('body_changed'));
  assert.equal(t, 'Fact check required. The text changed after the fact check. Run the fact check again. (code: body_changed)');
});

test('describeFactCheckRefusal: an unknown code gets the generic sentence and still shows the code', () => {
  const t = H.describeFactCheckRefusal(409, refusal('brand_new_reason'));
  assert.match(t, /^Fact check required\. The fact check did not pass\. \(code: brand_new_reason\)$/);
});

test('describeFactCheckRefusal: anything that is not a fact-check refusal gives null', () => {
  assert.equal(H.describeFactCheckRefusal(400, refusal('blocked')), null);
  assert.equal(H.describeFactCheckRefusal(500, refusal('blocked')), null);
  assert.equal(H.describeFactCheckRefusal(409, { error: 'Job already approved' }), null);
  assert.equal(H.describeFactCheckRefusal(409, null), null);
  assert.equal(H.describeFactCheckRefusal(409, 'text'), null);
  assert.equal(H.describeFactCheckRefusal(undefined, undefined), null);
});

test('describeFactCheckRefusal: a missing reason still gives a sentence', () => {
  const t = H.describeFactCheckRefusal(409, { error: 'fact_check_required' });
  assert.equal(t, 'Fact check required. The fact check did not pass.');
});

test('describeFactCheckRefusal: markup in a reason is not passed on', () => {
  const t = H.describeFactCheckRefusal(409, refusal('<img src=x onerror=alert(1)>'));
  assert.ok(!t.includes('<') && !t.includes('>') && !t.includes('='), t);
});

test('describeFactCheckRefusal: fact_check_off has its own sentence', () => {
  assert.match(H.describeFactCheckRefusal(409, { error: 'fact_check_off' }), /switched off/);
});

test('describeFactCheckRunError: refusal, missing item, role, save failure, default', () => {
  assert.match(H.describeFactCheckRunError(409, { error: 'fact_check_off' }), /switched off/);
  assert.equal(H.describeFactCheckRunError(404, { error: 'Not found' }), 'The article was not found.');
  assert.match(H.describeFactCheckRunError(403, null), /role cannot/);
  assert.match(H.describeFactCheckRunError(401, null), /Sign in/);
  assert.match(H.describeFactCheckRunError(503, { error: 'fact_check_not_saved' }), /could not be saved/);
  assert.equal(H.describeFactCheckRunError(500, null), 'The fact check did not run. Try again.');
});

test('factCheckBadgeState: the four states', () => {
  assert.equal(H.factCheckBadgeState({ verdict: 'pass', reason: null }).state, 'pass');
  assert.equal(H.factCheckBadgeState({ verdict: 'corrected', reason: null }).state, 'corrected');
  assert.equal(H.factCheckBadgeState({ verdict: 'blocked', reason: 'checks_failed' }).state, 'blocked');
  assert.equal(H.factCheckBadgeState({ verdict: 'blocked', reason: 'no_source' }).state, 'blocked');
  assert.equal(H.factCheckBadgeState({ verdict: 'blocked', reason: 'not_checked' }).state, 'none');
  assert.equal(H.factCheckBadgeState({ verdict: 'blocked', reason: 'not_checked' }).label, 'not checked');
});

test('factCheckBadgeState: no report, a bad report and an unknown verdict are "not checked"', () => {
  for (const fc of [undefined, null, 'pass', 42, [], {}, { verdict: 'maybe' }, { verdict: null }]) {
    const s = H.factCheckBadgeState(fc);
    assert.equal(s.state, 'none', JSON.stringify(fc));
    assert.equal(s.label, 'not checked');
  }
});

test('factCheckBadgeState: the slim form (as the list sends it) works', () => {
  const slim = { verdict: 'pass', reason: null, mode: 'enforce', checkedAt: '2026-12-01T10:00:00.000Z', counts: { pass: 3, fail: 0, note: 0 } };
  assert.equal(H.factCheckBadgeState(slim).state, 'pass');
});

test('factCheckBadgeState: a stale report never shows pass', () => {
  for (const verdict of ['pass', 'corrected', 'blocked']) {
    const s = H.factCheckBadgeState({ verdict, reason: null }, true);
    assert.equal(s.state, 'none', verdict);
    assert.notEqual(s.label, 'pass');
  }
});

test('factCheckBadgeHtml: escapes the label and gives a class for each state', () => {
  const out = H.factCheckBadgeHtml({ factCheck: { verdict: 'pass' } });
  assert.match(out, /class="fc-badge fc-pass"/);
  assert.match(out, />Fact check: pass</);
  assert.match(H.factCheckBadgeHtml({}), /class="fc-badge fc-none"/);
  assert.match(H.factCheckBadgeHtml(null), />Fact check: not checked</);
  // A reason that is not in the table must not reach the title unescaped.
  const odd = H.factCheckBadgeHtml({ factCheck: { verdict: 'blocked', reason: '"><b>' } });
  assert.ok(!odd.includes('<b>'), odd);
});

// --- the stale hint ----------------------------------------------------------------------------

const hashFn = async s => sha256(s);
function fullItem(over = {}) {
  const item = { id: 'a1', title: 'A title', body: 'Some body text.', excerpt: 'An excerpt', category: 'gastro-living', heroImageUrl: 'https://img.example/h.png' };
  item.factCheck = {
    verdict: 'pass',
    bodyHash: sha256(item.body), titleHash: sha256(item.title), excerptHash: sha256(item.excerpt),
    category: item.category, heroSrcHash: sha256(item.heroImageUrl), areas: { hero: 'checked' },
  };
  return { ...item, ...over };
}

test('factCheckStaleReason: an item that matches its report is not stale', async () => {
  assert.equal(await H.factCheckStaleReason(fullItem(), hashFn), null);
});

test('factCheckStaleReason: each changed field is found', async () => {
  assert.equal(await H.factCheckStaleReason(fullItem({ body: 'Changed.' }), hashFn), 'body_changed');
  assert.equal(await H.factCheckStaleReason(fullItem({ title: 'Other' }), hashFn), 'title_changed');
  assert.equal(await H.factCheckStaleReason(fullItem({ excerpt: 'Other' }), hashFn), 'excerpt_changed');
  assert.equal(await H.factCheckStaleReason(fullItem({ category: 'clinical-review' }), hashFn), 'category_changed');
  assert.equal(await H.factCheckStaleReason(fullItem({ heroImageUrl: 'https://img.example/other.png' }), hashFn), 'hero_changed');
  assert.equal(await H.factCheckStaleReason(fullItem({ heroImageUrl: null }), hashFn), 'hero_changed');
});

test('factCheckStaleReason: a report for "no hero" is stale when an image is now set', async () => {
  const item = fullItem({ heroImageUrl: null });
  item.factCheck.areas = { hero: 'not_applicable' };
  delete item.factCheck.heroSrcHash;
  assert.equal(await H.factCheckStaleReason(item, hashFn), null);
  assert.equal(await H.factCheckStaleReason({ ...item, heroImageUrl: 'https://img.example/new.png' }, hashFn), 'hero_changed');
});

test('factCheckStaleReason: a missing excerpt and a missing category match the server defaults', async () => {
  const item = { id: 'b', title: 'T', body: 'B' };
  item.factCheck = { bodyHash: sha256('B'), titleHash: sha256('T'), excerptHash: sha256(''), category: 'uncategorised', areas: { hero: 'not_applicable' } };
  assert.equal(await H.factCheckStaleReason(item, hashFn), null);
});

test('factCheckStaleReason: the slim form, no report, no body and a failing hash all give null (unknown)', async () => {
  assert.equal(await H.factCheckStaleReason({ id: 'c', body: 'x', factCheck: { verdict: 'pass', counts: {} } }, hashFn), null);
  assert.equal(await H.factCheckStaleReason({ id: 'c', body: 'x' }, hashFn), null);
  assert.equal(await H.factCheckStaleReason(null, hashFn), null);
  const noBody = fullItem(); delete noBody.body;
  assert.equal(await H.factCheckStaleReason(noBody, hashFn), null);
  assert.equal(await H.factCheckStaleReason(fullItem(), async () => { throw new Error('no crypto'); }), null);
});

// --- the page calls the helper where the UI moves an item forward -------------------------------

test('index.html calls surfaceFactCheckRefusal at every forward move', () => {
  const calls = html.split('surfaceFactCheckRefusal(').length - 1;
  // contentApi.update, approveFromToolbar, approveCurrentArticle (job and direct publish),
  // approveDirect, reviewPopupApprove, approveAutoJob, sendForReview, publishNow, confirmSchedule,
  // plus the definition itself.
  assert.ok(calls >= 11, `only ${calls} references`);
  const update = html.split('\n').find(l => l.includes('async update(id, d)'));
  assert.ok(update && update.includes('surfaceFactCheckRefusal('), 'contentApi.update does not surface a refusal');
});

test('factCheckProfileText: one plain line for a known profile, empty otherwise', () => {
  assert.equal(H.factCheckProfileText({ profile: 'strict' }), 'Check level: strict');
  assert.equal(H.factCheckProfileText({ profile: 'standard' }), 'Check level: standard');
  assert.equal(H.factCheckProfileText({ profile: 'light' }), 'Check level: light');
  for (const bad of [null, undefined, {}, { profile: 'heavy' }, { profile: 5 }, 'light', []]) assert.equal(H.factCheckProfileText(bad), '');
});

// --- the fix loop: the screen and the server must agree --------------------------------------

const NOW = Date.parse('2026-12-16T12:00:00Z');
const chk = (verdict, bodyHash, extra = {}) => ({ type: 'check', verdict, bodyHash, failed: verdict === 'blocked' ? [{ id: 'claims.unsupported', area: 'claims', defect: 3 }] : [], ...extra });
const proposed = expiresAt => ({ type: 'fix_proposed', edits: 1, removals: 0, expiresAt });
const LOOP_CASES = {
  empty: [],
  notAnArray: null,
  passedFirst: [chk('pass', 'h1')],
  problems: [chk('blocked', 'h1')],
  proposedLive: [chk('blocked', 'h1'), proposed('2026-12-17T12:00:00Z')],
  proposedExpired: [chk('blocked', 'h1'), proposed('2026-12-15T12:00:00Z')],
  proposedNoDate: [chk('blocked', 'h1'), proposed(undefined)],
  fixed: [chk('blocked', 'h1'), proposed('2026-12-17T12:00:00Z'), { type: 'fix_applied' }, chk('pass', 'h2')],
  handEdit: [chk('blocked', 'h1'), chk('pass', 'h2')],
  passSameText: [chk('blocked', 'h1'), chk('pass', 'h1')],
  rejectedThenProblems: [chk('blocked', 'h1'), proposed('2026-12-17T12:00:00Z'), { type: 'fix_rejected' }],
  failedAgain: [chk('pass', 'h1'), chk('blocked', 'h2')],
  junk: [null, 5, { type: 'unknown' }, chk('pass', 'h1')],
};

test('the screen computes the same loop status as the server, on every case', () => {
  const seen = new Set();
  for (const [name, history] of Object.entries(LOOP_CASES)) {
    const server = loopStatus(history, NOW);
    assert.equal(H.factCheckLoopStatus(history, NOW), server, name);
    seen.add(server);
  }
  // Every state is reached, so a change that makes both functions return one word cannot pass.
  assert.deepEqual([...seen].sort(), ['fix_proposed', 'fixed_and_passed', 'not_checked', 'passed_first', 'problems_found']);
  for (const s of seen) assert.ok(H.FC_LOOP_TEXT[s], `no text for ${s}`);
});

test('loop status: a pass on the SAME text that failed is not a fix, and an expired proposal is not shown', () => {
  assert.equal(H.factCheckLoopStatus(LOOP_CASES.passSameText, NOW), 'passed_first');
  assert.equal(H.factCheckLoopStatus(LOOP_CASES.proposedExpired, NOW), 'problems_found');
});

test('factCheckFixBlocker: says when a person must act, and stays quiet when the fixer may try', () => {
  const blocked = (checks, extra = {}) => ({ verdict: 'blocked', checks, ...extra });
  const fail = (id, area, defect) => ({ id, area, defect, result: 'fail' });
  assert.ok(H.factCheckFixBlocker(blocked([], { reason: 'not_checked' })).includes('did not finish'));
  assert.ok(H.factCheckFixBlocker(blocked([], { reason: 'no_source' })).includes('no source'));
  assert.ok(H.factCheckFixBlocker(blocked([fail('hero.rules', 'hero', 8)])).includes('hero'));
  assert.ok(H.factCheckFixBlocker(blocked([fail('title.wrong_paper', 'title', 1)])).includes('different paper'));
  assert.ok(H.factCheckFixBlocker(blocked([fail('citation.author', 'citation', 1)])).includes('different paper'));
  // The fixer may try these:
  assert.equal(H.factCheckFixBlocker(blocked([fail('claims.unsupported', 'claims', 3)])), '');
  assert.equal(H.factCheckFixBlocker(blocked([fail('numbers.mismatch', 'numbers', 4)])), '');
  // Nothing to fix, or no report:
  for (const x of [null, undefined, { verdict: 'pass' }, { verdict: 'corrected' }, 'blocked']) assert.equal(H.factCheckFixBlocker(x), '');
});

test('every error code the fix route can send has its own sentence', () => {
  const src = readFileSync(fileURLToPath(new URL('../../api/content/[id]/fact-check-correct.js', import.meta.url)), 'utf8');
  const codes = new Set();
  for (const m of src.matchAll(/error: '([a-z_]+)'/g)) codes.add(m[1]);
  assert.ok(codes.size >= 10, `found only ${codes.size} error codes`);
  for (const code of codes) {
    if (code === 'Method not allowed' || code === 'Invalid id' || code === 'Invalid action' || code === 'Not found') continue;
    assert.ok(H.FC_FIX_ERROR_TEXT[code], `no sentence for error code ${code}`);
  }
  // text_changed comes from applyCorrection through `out.reason`; it must have a sentence too.
  assert.ok(H.FC_FIX_ERROR_TEXT.text_changed && H.FC_FIX_ERROR_TEXT.item_gone);
  assert.equal(H.describeFactCheckFixError(409, { error: 'text_changed' }), H.FC_FIX_ERROR_TEXT.text_changed);
  assert.ok(H.describeFactCheckFixError(500, { error: 'surprise' }).includes('did not work'));
  assert.ok(H.describeFactCheckFixError(401, null).includes('session'));
});

test('the timeline shows each step in words and never raw markup', () => {
  const html = H.factCheckTimelineHtml([
    chk('blocked', 'h1', { actor: '<img src=x>', at: '2026-12-16T10:00:00Z' }),
    proposed('2026-12-17T12:00:00Z'),
    { type: 'fix_applied', edits: 2, removals: 1, actor: 'Ana' },
    chk('pass', 'h2'),
  ]);
  assert.ok(html.includes('Check found 1 problem'));
  assert.ok(html.includes('Fix approved and applied: 2 edit(s), 1 removal(s)'));
  assert.ok(html.includes('Check passed'));
  assert.ok(!html.includes('<img'), 'an actor name was not escaped');
  assert.equal(H.factCheckTimelineHtml([]), '');
  assert.equal(H.factCheckTimelineHtml([{ type: 'unknown' }]), '');
});

test('the refusal codes for the check level have plain sentences', () => {
  assert.ok(H.describeFactCheckRefusal(409, { error: 'fact_check_required', reason: 'profile_changed' }).includes('check level'));
  assert.ok(!H.describeFactCheckRefusal(409, { error: 'fact_check_required', reason: 'profile_missing' }).includes('did not pass.'));
});
