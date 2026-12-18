import { describe, it, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readEnforceMode, evaluateFactCheck, assertFactChecked, reportMatchesItem } from './enforce.js';
import { sha256 } from './gate.js';
import { goodReport, checkedItem, URL_HERO } from './fixtures/enforce-helpers.js';

// Edge cases for the pure gate: hostile or odd reports, changes to the item after a pass, and
// the mode value. Each test asserts the behaviour the gate promises ("fail closed").

const BASE = { id: 'c1', title: 'Calprotectin in colitis', body: 'Calprotectin fell by 35 percent in the active arm.', category: 'clinical-reviews', heroImageUrl: null };
const WITH_HERO = { ...BASE, heroImageUrl: URL_HERO };
const kvWith = value => ({ get: async () => value });

afterEach(() => mock.restoreAll());

describe('reports that are not objects or are missing parts', () => {
  it('refuses a report that is a number, a boolean or zero in place of an object', () => {
    for (const factCheck of [5, true, false, 0]) {
      assert.equal(evaluateFactCheck({ ...BASE, factCheck }, { target: 'approved' }).reason, 'no_report', String(factCheck));
    }
  });

  it('refuses a non-empty array in place of a report', () => {
    const item = { ...BASE, factCheck: [goodReport(BASE)] };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'no_report');
  });

  it('refuses areas that is a string, even one that names every area', () => {
    const item = checkedItem(BASE, { areas: 'checked' });
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_not_checked');
  });

  it('refuses areas that is an array, even one of checked values', () => {
    const item = checkedItem(BASE, { areas: ['checked', 'checked', 'checked', 'checked', 'checked'] });
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_not_checked');
  });

  it('refuses a text area with a value the gate does not know', () => {
    const item = checkedItem(BASE);
    item.factCheck.areas.claims = 'maybe';
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'area_not_checked');
  });

  it('refuses a report that has an unknown extra area holding a value other than checked or not_applicable', () => {
    const item = checkedItem(BASE);
    item.factCheck.areas.grammar = 'pending';
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'area_not_checked');
  });

  it('refuses a pass report with no counts object', () => {
    const item = checkedItem(BASE);
    delete item.factCheck.counts;
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).ok, false);
  });
});

describe('counts and checks that contradict a pass', () => {
  it('refuses when counts.fail is a string that is not a number (a fail the gate cannot read is a fail)', () => {
    const item = checkedItem(BASE, { counts: { pass: 3, fail: 'many', note: 0 } });
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'checks_failed');
  });

  it('refuses when counts.fail is a numeric string greater than zero', () => {
    const item = checkedItem(BASE, { counts: { pass: 3, fail: '2', note: 0 } });
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'checks_failed');
  });

  it('refuses when counts.fail is negative (a count that makes no sense is not a pass)', () => {
    const item = checkedItem(BASE, { counts: { pass: 3, fail: -1, note: 0 } });
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).ok, false);
  });

  it('refuses a pass whose own checks list holds a fail, even when counts.fail says 0', () => {
    const item = checkedItem(BASE, { checks: [{ id: 'numbers.x', area: 'numbers', result: 'fail', defect: 4, detail: 'x' }] });
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).ok, false);
  });
});

describe('hero fields with odd types', () => {
  it('refuses a checked hero whose pass is the string "true"', () => {
    const item = checkedItem(WITH_HERO);
    item.factCheck.hero.pass = 'true';
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_failed');
  });

  it('refuses a checked hero whose pass is the number 1', () => {
    const item = checkedItem(WITH_HERO);
    item.factCheck.hero.pass = 1;
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_failed');
  });

  it('refuses a checked hero that is missing its hero object', () => {
    const item = checkedItem(WITH_HERO);
    delete item.factCheck.hero;
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_not_checked');
  });

  it('refuses when the image address is not a string but is truthy', () => {
    const item = { ...checkedItem(WITH_HERO), heroImageUrl: { href: URL_HERO } };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_changed');
  });

  it('refuses a "no image" report once the image is an object (truthy, not a string)', () => {
    const item = { ...checkedItem(BASE), heroImageUrl: 42 };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_changed');
  });

  it('accepts a "no image" report when the image address is the empty string (no image)', () => {
    const item = { ...checkedItem(BASE), heroImageUrl: '' };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).ok, true);
  });
});

describe('prototype keys and very long values', () => {
  it('a __proto__ own key on the report does not change the verdict and does not pollute Object.prototype', () => {
    const report = goodReport(BASE);
    Object.defineProperty(report, '__proto__', { value: { polluted: 'yes' }, enumerable: true, writable: true, configurable: true });
    const r = evaluateFactCheck({ ...BASE, factCheck: report }, { target: 'approved' });
    assert.deepEqual(r, { ok: true, reason: null });
    assert.equal({}.polluted, undefined);
  });

  it('an own __proto__ key inside areas that holds an unknown value is refused', () => {
    const report = goodReport(BASE);
    Object.defineProperty(report.areas, '__proto__', { value: 'pending', enumerable: true, writable: true, configurable: true });
    assert.equal(evaluateFactCheck({ ...BASE, factCheck: report }, { target: 'approved' }).reason, 'area_not_checked');
  });

  it('a report parsed from JSON with a "constructor" key is read as data and does not throw', () => {
    const report = JSON.parse(JSON.stringify({ ...goodReport(BASE), constructor: { prototype: 'x' } }));
    assert.equal(evaluateFactCheck({ ...BASE, factCheck: report }, { target: 'approved' }).ok, true);
  });

  it('a 1 MB body with the matching body hash is accepted, and a stored hash of a different length is refused', () => {
    const big = 'a'.repeat(1_000_000);
    const item = { ...BASE, body: big };
    assert.equal(evaluateFactCheck(checkedItem(item), { target: 'approved' }).ok, true);
    const wrong = checkedItem(item);
    wrong.factCheck.bodyHash = 'b'.repeat(64);
    assert.equal(evaluateFactCheck(wrong, { target: 'approved' }).reason, 'body_changed');
  });

  it('a 1 MB title is hashed and compared without throwing', () => {
    const item = { ...BASE, title: 'T'.repeat(1_000_000) };
    assert.equal(reportMatchesItem(checkedItem(item)).ok, true);
  });
});

describe('the item changes after a pass', () => {
  it('refuses when the body gains a trailing newline', () => {
    const item = { ...checkedItem(BASE), body: `${BASE.body}\n` };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'body_changed');
  });

  it('refuses when the title changes only in case', () => {
    const item = { ...checkedItem(BASE), title: 'calprotectin in colitis' };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'title_changed');
  });

  it('refuses when the title changes only in white space', () => {
    const item = { ...checkedItem(BASE), title: ` ${BASE.title} ` };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'title_changed');
  });

  it('refuses when the body changes from a string to a number with the same digits', () => {
    const body = '12345';
    const item = { ...checkedItem({ ...BASE, body }), body: 12345 };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'body_changed');
  });

  it('refuses when the hero address gains a query string', () => {
    const item = { ...checkedItem(WITH_HERO), heroImageUrl: `${URL_HERO}?v=2` };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_changed');
  });

  it('refuses when the hero address gains a trailing space', () => {
    const item = { ...checkedItem(WITH_HERO), heroImageUrl: `${URL_HERO} ` };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'hero_changed');
  });

  it('refuses when only the excerpt changes (the excerpt is published with the article)', () => {
    const item = { ...checkedItem(BASE), excerpt: 'A new excerpt' };
    assert.equal(evaluateFactCheck(item, { target: 'approved' }).reason, 'excerpt_changed');
  });
});

describe('readEnforceMode with odd values', () => {
  it('gives enforce for a value with a leading or trailing space', async () => {
    assert.equal((await readEnforceMode(kvWith(' enforce '))).mode, 'enforce');
    assert.equal((await readEnforceMode(kvWith('off '))).mode, 'enforce');
  });

  it('gives enforce for the upper-case word OFF (the mode is case sensitive: fail closed)', async () => {
    assert.equal((await readEnforceMode(kvWith('OFF'))).mode, 'enforce');
  });

  it('gives enforce for false and for zero', async () => {
    assert.equal((await readEnforceMode(kvWith(false))).mode, 'enforce');
    assert.equal((await readEnforceMode(kvWith(0))).mode, 'enforce');
  });

  it('gives enforce for a value with a trailing newline', async () => {
    assert.equal((await readEnforceMode(kvWith('shadow\n'))).mode, 'enforce');
  });
});

describe('assertFactChecked: what is logged and what is not', () => {
  it('shadow with a null item logs the id as "-" and does not throw', async () => {
    const log = mock.method(console, 'log', () => {});
    const r = await assertFactChecked(null, { target: 'approved', kvClient: kvWith('shadow') });
    assert.equal(r.ok, true);
    assert.equal(r.wouldBlock, true);
    assert.match(String(log.mock.calls[0].arguments[0]), /id=- target=approved reason=no_report/);
  });

  it('shadow cuts a very long id to 40 characters in the log line', async () => {
    const log = mock.method(console, 'log', () => {});
    const longId = 'x'.repeat(200);
    await assertFactChecked({ ...BASE, id: longId }, { target: 'approved', kvClient: kvWith('shadow') });
    const line = String(log.mock.calls[0].arguments[0]);
    assert.ok(line.includes(`id=${'x'.repeat(40)} `), line);
    assert.ok(!line.includes('x'.repeat(41)), 'no more than 40 characters of id');
  });

  it('shadow never writes the article body into the log line', async () => {
    const log = mock.method(console, 'log', () => {});
    const item = { ...BASE, body: 'SECRET ARTICLE TEXT 35 percent', factCheck: { version: 1, verdict: 'pass', bodyHash: 'bad' } };
    await assertFactChecked(item, { target: 'approved', kvClient: kvWith('shadow') });
    assert.ok(!String(log.mock.calls[0].arguments[0]).includes('SECRET'));
  });

  it('enforce refuses an item whose factCheck getter throws, with the reason "malformed"', async () => {
    const item = { ...BASE };
    Object.defineProperty(item, 'factCheck', { get() { throw new Error('boom'); }, enumerable: true });
    const r = await assertFactChecked(item, { target: 'approved', kvClient: kvWith('enforce') });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'malformed');
  });

  it('enforce refuses a target that is not a status (for example a typo), and does not treat it as allowed', async () => {
    const r = await assertFactChecked(checkedItem(BASE), { target: 'publish', kvClient: kvWith('enforce') });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad_target');
  });
});
