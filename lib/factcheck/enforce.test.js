import { describe, it, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readEnforceMode, evaluateFactCheck, assertFactChecked, reportMatchesItem, ENFORCE_TARGETS } from './enforce.js';
import { FACTCHECK_MODE_KEY } from './mode.js';
import { sha256 } from './gate.js';
import { goodReport, checkedItem, URL_HERO } from './fixtures/enforce-helpers.js';

const BASE = { id: 'c1', title: 'Calprotectin in colitis', body: 'Calprotectin fell by 35 percent in the active arm.', category: 'clinical-reviews', heroImageUrl: null };
const WITH_HERO = { ...BASE, heroImageUrl: URL_HERO };

const kvWith = (value) => ({ get: async key => { assert.equal(key, FACTCHECK_MODE_KEY); return value; } });
const kvThatThrows = { get: async () => { throw new Error('KV is down'); } };

afterEach(() => mock.restoreAll());

describe('readEnforceMode', () => {
  it('gives shadow when the key is unset (null or undefined)', async () => {
    assert.deepEqual(await readEnforceMode(kvWith(null)), { mode: 'shadow', readFailed: false });
    assert.deepEqual(await readEnforceMode(kvWith(undefined)), { mode: 'shadow', readFailed: false });
  });

  it('gives each valid value as it is', async () => {
    for (const mode of ['off', 'shadow', 'enforce']) {
      assert.deepEqual(await readEnforceMode(kvWith(mode)), { mode, readFailed: false });
    }
  });

  it('gives enforce for a value that is set but not a valid mode', async () => {
    for (const bad of ['ENFORCE', 'enforce ', 'on', 'true', '', 5, true, {}, ['enforce']]) {
      assert.deepEqual(await readEnforceMode(kvWith(bad)), { mode: 'enforce', readFailed: false }, `value ${JSON.stringify(bad)}`);
    }
  });

  it('gives enforce with readFailed when the KV read throws', async () => {
    assert.deepEqual(await readEnforceMode(kvThatThrows), { mode: 'enforce', readFailed: true });
  });
});

describe('evaluateFactCheck', () => {
  it('control: a current passing report with no hero image is accepted for every target', () => {
    for (const target of ENFORCE_TARGETS) {
      assert.deepEqual(evaluateFactCheck(checkedItem(BASE), { target }), { ok: true, reason: null }, target);
    }
  });

  it('control: a current passing report with a checked hero image is accepted', () => {
    assert.deepEqual(evaluateFactCheck(checkedItem(WITH_HERO), { target: 'published' }), { ok: true, reason: null });
  });

  const refused = (item, reason, target = 'approved') => {
    const r = evaluateFactCheck(item, { target });
    assert.equal(r.ok, false, `expected a refusal for ${reason}`);
    assert.equal(r.reason, reason);
  };

  it('refuses an item with no report', () => {
    refused(BASE, 'no_report');
    refused({ ...BASE, factCheck: null }, 'no_report');
    refused({ ...BASE, factCheck: 'pass' }, 'no_report');
    refused({ ...BASE, factCheck: [] }, 'no_report');
  });

  it('refuses a report of another version, or with no version', () => {
    refused(checkedItem(BASE, { version: 1 }), 'report_version');
    refused(checkedItem(BASE, { version: undefined }), 'report_version');
  });

  it('refuses a blocked verdict, and any verdict that is not pass or corrected', () => {
    refused(checkedItem(BASE, { verdict: 'blocked', reason: 'not_checked' }), 'blocked');
    refused(checkedItem(BASE, { verdict: 'PASS' }), 'bad_verdict');
    refused(checkedItem(BASE, { verdict: undefined }), 'bad_verdict');
  });

  it('refuses when the body changed after the check', () => {
    refused({ ...checkedItem(BASE), body: `${BASE.body} A new sentence.` }, 'body_changed');
  });

  it('refuses when the title changed after the check', () => {
    refused({ ...checkedItem(BASE), title: 'A different title' }, 'title_changed');
  });

  it('refuses a report with no body hash, and one with no title hash (a missing hash is never a skip)', () => {
    refused(checkedItem(BASE, { bodyHash: undefined }), 'body_hash_missing');
    refused(checkedItem(BASE, { bodyHash: '' }), 'body_hash_missing');
    refused(checkedItem(BASE, { titleHash: null }), 'title_hash_missing');
  });

  it('refuses a text-only report that has no hero part', () => {
    const item = checkedItem(BASE);
    delete item.factCheck.areas.hero;
    delete item.factCheck.hero;
    refused(item, 'hero_not_checked');
    const noHeroObject = checkedItem(BASE);
    delete noHeroObject.factCheck.hero;
    refused(noHeroObject, 'hero_not_checked');
  });

  it('refuses a hero image that exists and was not checked', () => {
    const item = checkedItem(WITH_HERO);
    item.factCheck.areas.hero = 'not_checked';
    item.factCheck.hero.status = 'not_checked';
    refused(item, 'hero_not_checked');
  });

  it('refuses a hero image that was checked and failed', () => {
    const item = checkedItem(WITH_HERO);
    item.factCheck.hero.pass = false;
    refused(item, 'hero_failed');
  });

  it('refuses a checked hero with no heroHash, and one with no heroSrcHash', () => {
    const noHash = checkedItem(WITH_HERO);
    noHash.factCheck.heroHash = null;
    refused(noHash, 'hero_hash_missing');
    const noSrc = checkedItem(WITH_HERO);
    delete noSrc.factCheck.heroSrcHash;
    refused(noSrc, 'hero_hash_missing');
  });

  it('refuses when the hero image address changed after the check', () => {
    refused({ ...checkedItem(WITH_HERO), heroImageUrl: 'https://img.example/other.png' }, 'hero_changed');
  });

  it('refuses when a hero image was removed after the check', () => {
    refused({ ...checkedItem(WITH_HERO), heroImageUrl: null }, 'hero_changed');
  });

  it('refuses when a hero image was added after a "no image" report', () => {
    refused({ ...checkedItem(BASE), heroImageUrl: URL_HERO }, 'hero_changed');
  });

  it('refuses a pass verdict that its own counts or areas contradict', () => {
    refused(checkedItem(BASE, { counts: { pass: 1, fail: 1, note: 0 } }), 'checks_failed');
    const unchecked = checkedItem(BASE);
    unchecked.factCheck.areas.claims = 'not_checked';
    refused(unchecked, 'area_not_checked');
    const noAreas = checkedItem(BASE);
    noAreas.factCheck.areas = { hero: 'not_applicable' };
    refused(noAreas, 'area_not_checked');
  });

  it('refuses an unknown target, and does not treat a missing target as allowed', () => {
    assert.equal(evaluateFactCheck(checkedItem(BASE), { target: 'trash' }).reason, 'bad_target');
    assert.equal(evaluateFactCheck(checkedItem(BASE)).reason, 'bad_target');
    assert.equal(evaluateFactCheck(checkedItem(BASE), undefined).ok, false);
  });

  it('accepts a corrected verdict for every target except auto_publish', () => {
    const item = checkedItem(BASE, { verdict: 'corrected' });
    for (const target of ['in_review', 'approved', 'scheduled', 'published']) {
      assert.equal(evaluateFactCheck(item, { target }).ok, true, target);
    }
    refused(item, 'needs_human_review', 'auto_publish');
  });

  it('auto_publish accepts a pass verdict', () => {
    assert.equal(evaluateFactCheck(checkedItem(BASE), { target: 'auto_publish' }).ok, true);
  });

  it('never throws on a malformed report or item: it refuses', () => {
    const odd = [null, undefined, 5, 'x', {}, { factCheck: { version: 1, verdict: 'pass' } },
      { ...BASE, factCheck: { version: 1, verdict: 'pass', bodyHash: sha256(BASE.body), titleHash: sha256(BASE.title), areas: null, hero: null } },
      { ...BASE, factCheck: { version: 1, verdict: 'pass', bodyHash: 5, titleHash: {} } }];
    for (const item of odd) {
      let r;
      assert.doesNotThrow(() => { r = evaluateFactCheck(item, { target: 'approved' }); });
      assert.equal(r.ok, false);
      assert.equal(typeof r.reason, 'string');
    }
  });

  it('the reason is a short code and never holds source text', () => {
    const item = checkedItem(BASE, { checks: [{ id: 'x', quote: 'SECRET SOURCE QUOTE', detail: 'SECRET DETAIL' }], bodyHash: 'bad' });
    const r = evaluateFactCheck(item, { target: 'approved' });
    assert.match(r.reason, /^[a-z_]+$/);
    assert.ok(!JSON.stringify(r).includes('SECRET'));
  });
});

describe('reportMatchesItem', () => {
  it('is true for a report made for this item, and false once the body changes', () => {
    assert.equal(reportMatchesItem(checkedItem(BASE)).ok, true);
    assert.equal(reportMatchesItem({ ...checkedItem(BASE), body: 'changed' }).ok, false);
  });

  it('does not look at the verdict: a blocked report for this item still matches', () => {
    assert.equal(reportMatchesItem(checkedItem(BASE, { verdict: 'blocked', reason: 'checks_failed' })).ok, true);
  });

  it('goodReport matches the hash functions of the gate', () => {
    const r = goodReport(WITH_HERO);
    assert.equal(r.bodyHash, sha256(WITH_HERO.body));
    assert.equal(r.titleHash, sha256(WITH_HERO.title));
    assert.equal(r.heroSrcHash, sha256(WITH_HERO.heroImageUrl));
  });
});

describe('assertFactChecked', () => {
  const noReport = BASE;
  const good = checkedItem(BASE);

  it('mode off: ok, not enforced, nothing logged, even with no report', async () => {
    const log = mock.method(console, 'log', () => {});
    const r = await assertFactChecked(noReport, { target: 'approved', kvClient: kvWith('off') });
    assert.deepEqual(r, { ok: true, enforced: false, mode: 'off', reason: null, wouldBlock: false });
    assert.equal(log.mock.callCount(), 0);
  });

  it('mode shadow with no report: ok, wouldBlock true, one log line with id, target and reason', async () => {
    const log = mock.method(console, 'log', () => {});
    const r = await assertFactChecked(noReport, { target: 'approved', kvClient: kvWith('shadow') });
    assert.equal(r.ok, true);
    assert.equal(r.enforced, false);
    assert.equal(r.mode, 'shadow');
    assert.equal(r.wouldBlock, true);
    assert.equal(r.reason, 'no_report');
    assert.equal(log.mock.callCount(), 1);
    const line = String(log.mock.calls[0].arguments[0]);
    assert.ok(line.includes('would_block') && line.includes('id=c1') && line.includes('target=approved') && line.includes('reason=no_report'), line);
  });

  it('mode shadow with a good report: ok, wouldBlock false, nothing logged', async () => {
    const log = mock.method(console, 'log', () => {});
    const r = await assertFactChecked(good, { target: 'published', kvClient: kvWith('shadow') });
    assert.deepEqual(r, { ok: true, enforced: false, mode: 'shadow', reason: null, wouldBlock: false });
    assert.equal(log.mock.callCount(), 0);
  });

  it('an unset mode key behaves as shadow: never refuses', async () => {
    mock.method(console, 'log', () => {});
    const r = await assertFactChecked(noReport, { target: 'approved', kvClient: kvWith(null) });
    assert.equal(r.ok, true);
    assert.equal(r.mode, 'shadow');
    assert.equal(r.wouldBlock, true);
  });

  it('mode enforce with no report: refused, enforced, with the reason', async () => {
    const r = await assertFactChecked(noReport, { target: 'approved', kvClient: kvWith('enforce') });
    assert.deepEqual(r, { ok: false, enforced: true, mode: 'enforce', reason: 'no_report', wouldBlock: true });
  });

  it('mode enforce with a stale report: refused', async () => {
    const r = await assertFactChecked({ ...good, body: 'edited after the check' }, { target: 'approved', kvClient: kvWith('enforce') });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'body_changed');
  });

  it('mode enforce with a good report: ok, enforced', async () => {
    const r = await assertFactChecked(good, { target: 'approved', kvClient: kvWith('enforce') });
    assert.deepEqual(r, { ok: true, enforced: true, mode: 'enforce', reason: null, wouldBlock: false });
  });

  it('a KV read error fails closed: enforce', async () => {
    const r = await assertFactChecked(noReport, { target: 'approved', kvClient: kvThatThrows });
    assert.equal(r.ok, false);
    assert.equal(r.enforced, true);
    assert.equal(r.mode, 'enforce');
  });

  it('an invalid stored mode fails closed: enforce', async () => {
    const r = await assertFactChecked(noReport, { target: 'approved', kvClient: kvWith('Enforcing') });
    assert.equal(r.ok, false);
    assert.equal(r.enforced, true);
  });

  it('enforce: a corrected item is refused for auto_publish and accepted for in_review', async () => {
    const corrected = checkedItem(BASE, { verdict: 'corrected' });
    const auto = await assertFactChecked(corrected, { target: 'auto_publish', kvClient: kvWith('enforce') });
    assert.equal(auto.ok, false);
    assert.equal(auto.reason, 'needs_human_review');
    const review = await assertFactChecked(corrected, { target: 'in_review', kvClient: kvWith('enforce') });
    assert.equal(review.ok, true);
  });

  it('enforce with no item at all is refused and does not throw', async () => {
    const r = await assertFactChecked(null, { target: 'approved', kvClient: kvWith('enforce') });
    assert.equal(r.ok, false);
  });
});
