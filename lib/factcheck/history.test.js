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
