import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HISTORY_MAX, failedChecks, makeEntry, appendHistory, recordHistory, loopStatus } from './history.js';
import { memoryKv } from './fixtures/enforce-helpers.js';

// lib/factcheck/history.js: the found, fixed, rechecked record of one article.
// Pure functions are called directly. The store is the in-memory fake from the fixtures.

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

const BLOCKED = (bodyHash, at = '2026-12-16T10:00:00.000Z') => makeEntry('check', { at, report: { verdict: 'blocked', bodyHash, checks: [] } });
const PASS = (bodyHash, at = '2026-12-16T11:00:00.000Z') => makeEntry('check', { at, report: { verdict: 'pass', bodyHash, checks: [] } });
const PROPOSED = expiresAt => makeEntry('fix_proposed', { at: '2026-12-16T10:30:00.000Z', edits: 1, removals: 1, proposalExpiresAt: expiresAt });
const APPLIED = makeEntry('fix_applied', { at: '2026-12-16T10:45:00.000Z', edits: 1, removals: 1, bodyHashBefore: 'A', bodyHashAfter: 'B' });

describe('appendHistory keeps the newest HISTORY_MAX entries', () => {
  it('keeps the newest 20 of 25 entries, in order, and drops the oldest 5', () => {
    assert.equal(HISTORY_MAX, 20);
    const item = { factCheckHistory: Array.from({ length: 24 }, (_, i) => ({ type: 'fix_rejected', at: `t${i}` })) };
    appendHistory(item, { type: 'fix_rejected', at: 't24' });
    assert.equal(item.factCheckHistory.length, 20);
    assert.equal(item.factCheckHistory[0].at, 't5');
    assert.equal(item.factCheckHistory[19].at, 't24');
  });

  it('keeps all 20 when the list reaches exactly HISTORY_MAX (nothing dropped at the boundary)', () => {
    const item = { factCheckHistory: Array.from({ length: 19 }, (_, i) => ({ type: 'fix_rejected', at: `t${i}` })) };
    appendHistory(item, { type: 'fix_rejected', at: 't19' });
    assert.equal(item.factCheckHistory.length, 20);
    assert.equal(item.factCheckHistory[0].at, 't0');
  });

  it('starts a list when the item has no history yet', () => {
    const item = { id: 'c1' };
    appendHistory(item, { type: 'fix_rejected', at: 't0' });
    assert.deepEqual(item.factCheckHistory, [{ type: 'fix_rejected', at: 't0' }]);
  });
});

describe('makeEntry', () => {
  it('returns null for a type that is not one of the five', () => {
    assert.equal(makeEntry('fix_published', {}), null);
    assert.equal(makeEntry('', {}), null);
    assert.equal(makeEntry(undefined, {}), null);
    assert.equal(makeEntry('constructor', {}), null);
  });

  it('a check entry keeps its verdict, profile, body hash and reason', () => {
    const e = makeEntry('check', {
      at: '2026-12-16T10:00:00.000Z', actor: 'Editor',
      report: { verdict: 'blocked', profile: 'strict', bodyHash: 'abc123', reason: 'checks_failed', checks: [] },
    });
    assert.deepEqual(e, {
      type: 'check', at: '2026-12-16T10:00:00.000Z', actor: 'Editor',
      verdict: 'blocked', profile: 'strict', bodyHash: 'abc123', reason: 'checks_failed', failed: [],
    });
  });

  it('never stores article text, quotes, excerpts or messages from a long report', () => {
    const report = {
      verdict: 'blocked', profile: 'strict', bodyHash: 'h', reason: 'R'.repeat(500),
      message: 'SECRET-MESSAGE', notes: ['SECRET-NOTE'],
      checks: [{ id: 'claims.unsupported', area: 'claims', result: 'fail', defect: 3, excerpt: 'SECRET-EXCERPT', quote: 'SECRET-QUOTE', detail: 'SECRET-DETAIL' }],
    };
    const e = makeEntry('check', { at: 't', actor: 'Editor', report });
    const text = JSON.stringify(e);
    assert.equal(text.includes('SECRET'), false, text);
    assert.equal(e.reason.length, 60, 'the reason is cut to 60 characters');
  });

  it('a fix_applied entry holds counts and hashes only, and no reason or text field', () => {
    const e = makeEntry('fix_applied', { at: 't', actor: 'Editor', edits: 2, removals: 1, bodyHashBefore: 'A', bodyHashAfter: 'B', reason: 'SECRET', report: { checks: [] } });
    assert.deepEqual(Object.keys(e).sort(), ['actor', 'at', 'bodyHashAfter', 'bodyHashBefore', 'edits', 'removals', 'type']);
    assert.equal(e.edits, 2);
    assert.equal(e.removals, 1);
  });

  it('a fix_blocked entry cuts its reason to 200 characters', () => {
    const e = makeEntry('fix_blocked', { at: 't', actor: 'Fact check', reason: 'x'.repeat(500) });
    assert.equal(e.reason.length, 200);
  });

  it('a fix_blocked entry keeps its open checks as id, area and defect', () => {
    const e = makeEntry('fix_blocked', { at: 't', actor: 'Fact check', reason: 'r', open: [{ id: 'claims.unsupported', area: 'claims', defect: 3 }] });
    assert.deepEqual(e.open, [{ id: 'claims.unsupported', area: 'claims', defect: 3 }]);
  });

  it('a fix_blocked entry drops any extra key on an open check, such as a detail or an excerpt', () => {
    const e = makeEntry('fix_blocked', { at: 't', open: [{ id: 'a', area: 'claims', defect: 3, detail: 'SECRET-DETAIL', excerpt: 'SECRET-EXCERPT' }] });
    assert.deepEqual(e.open, [{ id: 'a', area: 'claims', defect: 3 }]);
  });

  it('a fix_blocked entry gives an empty open list when open is not an array', () => {
    assert.deepEqual(makeEntry('fix_blocked', { at: 't', open: 'SECRET' }).open, []);
    assert.deepEqual(makeEntry('fix_blocked', { at: 't', open: { id: 'a', area: 'claims', defect: 3 } }).open, []);
    assert.deepEqual(makeEntry('fix_blocked', { at: 't' }).open, []);
  });

  it('a fix_blocked entry skips null and non-object entries in open', () => {
    const e = makeEntry('fix_blocked', { at: 't', open: [null, 'x', 7, { id: 'a', area: 'numbers', defect: 6 }] });
    assert.deepEqual(e.open, [{ id: 'a', area: 'numbers', defect: 6 }]);
  });

  it('a fix_blocked entry sets the defect to null when it is not an integer', () => {
    const e = makeEntry('fix_blocked', { at: 't', open: [{ id: 'a', area: 'claims', defect: '3' }] });
    assert.deepEqual(e.open, [{ id: 'a', area: 'claims', defect: null }]);
  });

  it('a fix_blocked entry clips a long id to 80 characters and a long area to 40', () => {
    const e = makeEntry('fix_blocked', { at: 't', open: [{ id: 'i'.repeat(200), area: 'a'.repeat(100), defect: 3 }] });
    assert.equal(e.open[0].id.length, 80);
    assert.equal(e.open[0].area.length, 40);
  });

  it('a fix_blocked entry keeps at most 30 open checks, the first 30', () => {
    const open = Array.from({ length: 40 }, (_, k) => ({ id: `c${k}`, area: 'claims', defect: 3 }));
    const e = makeEntry('fix_blocked', { at: 't', open });
    assert.equal(e.open.length, 30);
    assert.equal(e.open[0].id, 'c0');
    assert.equal(e.open[29].id, 'c29');
  });

  it('a fix_proposed entry holds the edit counts and the expiry, not the proposal', () => {
    const e = makeEntry('fix_proposed', { at: 't', actor: 'Editor', edits: 1, removals: 1, proposalExpiresAt: '2026-12-17T00:00:00.000Z', reason: 'SECRET' });
    assert.deepEqual(e, { type: 'fix_proposed', at: 't', actor: 'Editor', edits: 1, removals: 1, expiresAt: '2026-12-17T00:00:00.000Z' });
  });
});

describe('failedChecks', () => {
  it('lists each failed check as id, area and defect, with no excerpt or detail', () => {
    const report = {
      checks: [
        { id: 'claims.unsupported', area: 'claims', result: 'fail', defect: 3, excerpt: 'SECRET-EXCERPT', detail: 'SECRET-DETAIL' },
        { id: 'claims.supported', area: 'claims', result: 'pass', defect: null },
      ],
    };
    assert.deepEqual(failedChecks(report), [{ id: 'claims.unsupported', area: 'claims', defect: 3 }]);
  });

  it('returns an empty list when the report is missing or has no checks', () => {
    assert.deepEqual(failedChecks(undefined), []);
    assert.deepEqual(failedChecks({ checks: [] }), []);
  });
});

describe('loopStatus', () => {
  it('is not_checked when there is no check in the history', () => {
    assert.equal(loopStatus([], NOW), 'not_checked');
    assert.equal(loopStatus(undefined, NOW), 'not_checked');
    assert.equal(loopStatus([makeEntry('fix_rejected', { at: 't' })], NOW), 'not_checked');
  });

  it('is passed_first when the first check passed', () => {
    assert.equal(loopStatus([PASS('A')], NOW), 'passed_first');
  });

  it('is problems_found when the last check failed and no proposal is live', () => {
    assert.equal(loopStatus([BLOCKED('A')], NOW), 'problems_found');
  });

  it('is fix_proposed while the proposal has not expired', () => {
    const history = [BLOCKED('A'), PROPOSED(new Date(NOW + HOUR).toISOString())];
    assert.equal(loopStatus(history, NOW), 'fix_proposed');
  });

  it('is problems_found once the proposal has expired', () => {
    const history = [BLOCKED('A'), PROPOSED(new Date(NOW - HOUR).toISOString())];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });

  it('is fixed_and_passed when a check failed, a fix was applied, and the next check passed on a different body hash', () => {
    const history = [BLOCKED('A'), APPLIED, PASS('B')];
    assert.equal(loopStatus(history, NOW), 'fixed_and_passed');
  });

  it('does not count a pass on the SAME body hash as a fix', () => {
    const history = [BLOCKED('A'), APPLIED, PASS('A')];
    assert.notEqual(loopStatus(history, NOW), 'fixed_and_passed');
  });
});

// --- text_fixed_image_open: the text was fixed and only the hero image is still open ---------------

const TEXT_FAIL = { id: 'claims.unsupported', area: 'claims', result: 'fail', defect: 3, detail: 'x' };
const HERO_FAIL = { id: 'hero.person', area: 'hero', result: 'fail', defect: 8, detail: 'x' };
const HERO_NOTE = { id: 'hero.not_checked', area: 'hero', result: 'note', defect: null, detail: 'x' };
const BLOCKED_WITH = (bodyHash, checks) => makeEntry('check', { at: '2026-12-16T10:00:00.000Z', report: { verdict: 'blocked', bodyHash, checks } });

describe('loopStatus: text fixed, image still open', () => {
  it('is text_fixed_image_open when the last check failed only on the hero, after a text failure on another body', () => {
    const history = [BLOCKED_WITH('A', [TEXT_FAIL]), APPLIED, BLOCKED_WITH('B', [HERO_FAIL])];
    assert.equal(loopStatus(history, NOW), 'text_fixed_image_open');
  });

  it('is problems_found when the only failure is on the hero and no earlier check failed on text', () => {
    assert.equal(loopStatus([BLOCKED_WITH('A', [HERO_FAIL])], NOW), 'problems_found');
  });

  it('is problems_found when the earlier text failure was on the SAME body hash', () => {
    const history = [BLOCKED_WITH('A', [TEXT_FAIL]), BLOCKED_WITH('A', [HERO_FAIL])];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });

  it('is problems_found when the last check failed on the hero AND on a text area', () => {
    const history = [BLOCKED_WITH('A', [TEXT_FAIL]), BLOCKED_WITH('B', [HERO_FAIL, TEXT_FAIL])];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });

  it('is problems_found when the earlier failure was on the hero too (no text was ever failed)', () => {
    const history = [BLOCKED_WITH('A', [HERO_FAIL]), BLOCKED_WITH('B', [HERO_FAIL])];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });

  it('is fixed_and_passed when the last check passed on other text after an earlier hero-only failure', () => {
    // The rule is unchanged: any earlier blocked check on a DIFFERENT text counts as found-then-fixed.
    // Known limit: if only the image was replaced, the text hash is the same, so the result is passed_first.
    const history = [BLOCKED_WITH('A', [HERO_FAIL]), PASS('B')];
    assert.equal(loopStatus(history, NOW), 'fixed_and_passed');
    assert.equal(loopStatus([BLOCKED_WITH('A', [HERO_FAIL]), PASS('A')], NOW), 'passed_first');
  });

  it('is problems_found, and does not throw, when the last check has no failed list', () => {
    const history = [BLOCKED_WITH('A', [TEXT_FAIL]), { type: 'check', verdict: 'blocked', bodyHash: 'B' }];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });

  it('is problems_found, and does not throw, when the last check has a failed value that is not a list', () => {
    const history = [BLOCKED_WITH('A', [TEXT_FAIL]), { type: 'check', verdict: 'blocked', bodyHash: 'B', failed: 'hero' }];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });

  it('is problems_found when an earlier check has no failed list, so it cannot count as a text failure', () => {
    const history = [{ type: 'check', verdict: 'blocked', bodyHash: 'A' }, BLOCKED_WITH('B', [HERO_FAIL])];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });

  it('is problems_found when the last check has a null entry in its failed list', () => {
    const history = [BLOCKED_WITH('A', [TEXT_FAIL]), { type: 'check', verdict: 'blocked', bodyHash: 'B', failed: [null, HERO_FAIL] }];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });

  it('is problems_found when the last check has no failed check at all (a hero note is not a failure)', () => {
    const history = [BLOCKED_WITH('A', [TEXT_FAIL]), BLOCKED_WITH('B', [HERO_NOTE])];
    assert.equal(loopStatus(history, NOW), 'problems_found');
  });
});

describe('recordHistory', () => {
  it('appends the entries to the stored item and returns true', async () => {
    const store = memoryKv({ 'content:c1': { id: 'c1', body: 'x' } });
    const ok = await recordHistory(store, 'c1', [makeEntry('fix_rejected', { at: 'T', actor: 'Editor' })]);
    assert.equal(ok, true);
    assert.deepEqual(store.values.get('content:c1').factCheckHistory, [{ type: 'fix_rejected', at: 'T', actor: 'Editor', reason: null }]);
    assert.equal(store.values.get('content:c1').body, 'x', 'the rest of the item is kept');
  });

  it('returns false and writes nothing when the item is gone', async () => {
    const store = memoryKv({});
    const ok = await recordHistory(store, 'c1', [makeEntry('fix_rejected', { at: 'T' })]);
    assert.equal(ok, false);
    assert.deepEqual(store.writes, []);
  });

  it('returns false and does not throw when the store read throws', async () => {
    const store = memoryKv({ 'content:c1': { id: 'c1' } });
    store.get = async () => { throw new Error('KV down SECRET-KV'); };
    const ok = await recordHistory(store, 'c1', [makeEntry('fix_rejected', { at: 'T' })]);
    assert.equal(ok, false);
  });

  it('returns false and does not throw when the store write throws', async () => {
    const store = memoryKv({ 'content:c1': { id: 'c1' } });
    store.set = async () => { throw new Error('KV write failed'); };
    const ok = await recordHistory(store, 'c1', [makeEntry('fix_rejected', { at: 'T' })]);
    assert.equal(ok, false);
  });
});
