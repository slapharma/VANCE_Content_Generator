// Check levels (profiles.js): the map, the text gate, the hero merge and the enforce check.
//
// Rule table under test (source = the article has a source packet):
//                               strict    standard  light
//   no source                   blocked   pass      pass
//   contradicted claim          blocked   blocked   blocked
//   unsupported claim           blocked   pass      pass   (note)
//   number mismatch             blocked   pass      pass   (note)
//   wrong citation              blocked   blocked   blocked
//   title overstated            blocked   pass      pass   (note)
//   title wrong_paper           blocked   blocked   blocked
//   study-design wording        blocked   pass      pass   (note)
//   hero not_checked            blocked   blocked   pass
//   hero violated               blocked   blocked   pass   (note)

import { test, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runFactCheck, REPORT_VERSION, applyVerdict } from './gate.js';
import { applyHeroToReport, heroNotApplicable, checkHero } from './hero.js';
import { evaluateFactCheck, reportMatchesItem } from './enforce.js';
import { profileFor, CATEGORY_PROFILES, softenChecks, isAreaIgnored } from './profiles.js';
import { goodReport, checkedItem, URL_HERO } from './fixtures/enforce-helpers.js';
import { sha256 } from './gate.js';

const STRICT = 'clinical-reviews';
const STANDARD = 'industry-news';
const LIGHT = 'ibd-living';
const CATS = { strict: STRICT, standard: STANDARD, light: LIGHT };

const SENTENCE = 'Calprotectin fell by 35 percent in the active arm.';
const CITATION = [
  'Title: Calprotectin in a trial', 'Authors: Karlowicz K, Smith J, Lee A', 'Journal: Journal of Test Medicine',
  'Year: 2024', 'Volume: 15', 'PMID: 98765',
].join('\n');
const REFERENCE = 'Karlowicz K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';
const WRONG_REFERENCE = 'Zimmermann Z, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';
const bodyOf = (sentence = SENTENCE, ref = REFERENCE) => sentence + '\n\n## References\n\n' + ref;
const PACKET = { kind: 'pubmed', pmid: '98765', doi: null, citation: CITATION, abstract: 'Results: ' + SENTENCE, rawText: null, fullText: null, fullTextStatus: 'no_pmcid', year: null };

const TITLE_OK = { v: 'ok', q: '', detail: 'Fits the source.' };
const answer = (entry, title = TITLE_OK) => JSON.stringify({ s: [{ i: 1, design: '', q: '', ...entry }], title });
const SUPPORTED = { v: 'supported', q: SENTENCE };

async function run(cat, { body = bodyOf(), verifyAnswer = answer(SUPPORTED), packet = PACKET } = {}) {
  const item = { title: 'Calprotectin trial', body, category: cat };
  return runFactCheck({ item, packet, verify: async () => verifyAnswer });
}

describe('profileFor', () => {
  it('maps every known category', () => {
    assert.equal(profileFor('clinical-reviews'), 'strict');
    assert.equal(profileFor('white-papers'), 'strict');
    assert.equal(profileFor('industry-news'), 'standard');
    assert.equal(profileFor('op-eds'), 'standard');
    assert.equal(profileFor('ibd-living'), 'light');
    assert.equal(profileFor('infographics'), 'light');
  });
  it('gives strict for an unknown category (fail closed)', () => {
    for (const c of ['blog', 'uncategorised', 'IBD-LIVING', ' ibd-living', '', 'constructor', '__proto__', 'toString']) {
      assert.equal(profileFor(c), 'strict', String(c));
    }
  });
  it('gives strict for a missing category or one that is not text', () => {
    for (const c of [undefined, null, 5, {}, ['ibd-living'], true]) assert.equal(profileFor(c), 'strict');
  });
  it('the map cannot be changed', () => {
    assert.ok(Object.isFrozen(CATEGORY_PROFILES));
    assert.throws(() => { 'use strict'; CATEGORY_PROFILES['ibd-living'] = 'strict'; });
  });
});

describe('the report records the profile', () => {
  it('runFactCheck writes version 2 and the profile for each category', async () => {
    assert.equal(REPORT_VERSION, 2);
    for (const [p, cat] of Object.entries(CATS)) {
      const r = await run(cat);
      assert.equal(r.version, 2);
      assert.equal(r.profile, p);
      assert.equal(r.category, cat);
    }
  });
  it('an unknown and a missing category are recorded as strict', async () => {
    assert.equal((await run('mystery')).profile, 'strict');
    assert.equal((await run(undefined)).profile, 'strict');
  });
});

describe('no source packet', () => {
  for (const [label, packet] of [['null packet', null], ['kind none', { kind: 'none', reason: 'no_source_text' }]]) {
    it(`strict stays blocked (${label})`, async () => {
      const r = await run(STRICT, { packet });
      assert.equal(r.verdict, 'blocked');
      assert.equal(r.reason, packet ? 'no_source' : 'not_checked');
      assert.equal(r.areas.claims, 'not_checked');
    });
    for (const p of ['standard', 'light']) {
      it(`${p} passes with the four text areas not applicable, and does not call the model (${label})`, async () => {
        let calls = 0;
        const item = { title: 'T', body: 'A blog about eating well.', category: CATS[p] };
        const r = await runFactCheck({ item, packet, verify: async () => { calls++; return '{}'; } });
        assert.equal(calls, 0);
        assert.deepEqual(r.areas, { citation: 'not_applicable', numbers: 'not_applicable', claims: 'not_applicable', title: 'not_applicable' });
        assert.equal(r.verdict, 'pass');
        assert.equal(r.reason, null);
        assert.ok(r.notes.includes(`no source required for this category (profile ${p})`));
      });
    }
  }
  it('unknown and undefined category with no source stay blocked', async () => {
    for (const cat of ['mystery', undefined]) {
      const r = await run(cat, { packet: null });
      assert.equal(r.verdict, 'blocked', String(cat));
    }
  });
  it('an article with no body text is never passed, in any profile', async () => {
    for (const cat of Object.values(CATS)) {
      const r = await runFactCheck({ item: { title: 'T', body: '   ', category: cat }, packet: null, verify: null });
      assert.equal(r.verdict, 'blocked', cat);
    }
  });
});

// Each row: what the verifier says or what the article holds, and the expected verdict per profile.
const ROWS = [
  { name: 'contradicted claim', opts: { verifyAnswer: answer({ v: 'contradicted', q: SENTENCE }) }, strict: 'blocked', standard: 'blocked', light: 'blocked', area: 'claims', soft: false },
  { name: 'unsupported claim', opts: { verifyAnswer: answer({ v: 'unsupported' }) }, strict: 'blocked', standard: 'pass', light: 'pass', area: 'claims', soft: true },
  { name: 'number mismatch', opts: { body: bodyOf('Calprotectin fell by 55 percent in the active arm.'), verifyAnswer: answer(SUPPORTED) }, strict: 'blocked', standard: 'pass', light: 'pass', area: 'numbers', soft: true },
  { name: 'wrong citation', opts: { body: bodyOf(SENTENCE, WRONG_REFERENCE) }, strict: 'blocked', standard: 'blocked', light: 'blocked', area: 'citation', soft: false },
  { name: 'title overstated', opts: { verifyAnswer: answer(SUPPORTED, { v: 'overstated', q: SENTENCE, detail: 'Too strong.' }) }, strict: 'blocked', standard: 'pass', light: 'pass', area: 'title', soft: true },
  { name: 'title wrong_paper', opts: { verifyAnswer: answer(SUPPORTED, { v: 'wrong_paper', q: SENTENCE, detail: 'Other paper.' }) }, strict: 'blocked', standard: 'blocked', light: 'blocked', area: 'title', soft: false },
  { name: 'study-design wording', opts: { verifyAnswer: answer({ ...SUPPORTED, design: 'says cohort for a randomised trial' }) }, strict: 'blocked', standard: 'pass', light: 'pass', area: 'claims', soft: true },
];

describe('with a source', () => {
  for (const row of ROWS) {
    for (const p of ['strict', 'standard', 'light']) {
      it(`${row.name} under ${p}: ${row[p]}`, async () => {
        const r = await run(CATS[p], row.opts);
        assert.equal(r.verdict, row[p], JSON.stringify(r.checks.filter(c => c.result !== 'pass').map(c => [c.id, c.result])));
        const bad = r.checks.filter(c => c.area === row.area && c.result !== 'pass');
        assert.ok(bad.length > 0, 'the problem must still be in the report');
        const expected = row[p] === 'pass' ? 'note' : 'fail';
        assert.ok(bad.every(c => c.result === expected), `${row.area} checks must be ${expected}`);
        assert.equal(r.counts.fail > 0, row[p] === 'blocked');
        // A text-only report with a soft problem is still all checked: the verdict is 'pass', reason null.
        if (row[p] === 'pass') assert.equal(r.reason, null);
      });
    }
  }
  it('unknown and undefined category judge an unsupported claim like strict', async () => {
    for (const cat of ['mystery', undefined]) {
      const r = await run(cat, { verifyAnswer: answer({ v: 'unsupported' }) });
      assert.equal(r.verdict, 'blocked', String(cat));
      assert.equal(r.profile, 'strict');
    }
  });
  it('a verifier that fails still blocks every profile (claims not checked)', async () => {
    for (const cat of Object.values(CATS)) {
      const r = await run(cat, { verifyAnswer: 'not json' });
      assert.equal(r.verdict, 'blocked', cat);
    }
  });
});

// --- hero ---------------------------------------------------------------------------------------

const heroViolated = () => ({
  status: 'checked', pass: false, applicable: true, style: 'lifestyle', heroHash: 'a'.repeat(64), reason: null, failedDefects: [8], rulesChecked: 1,
  checks: [{ id: 'hero.text', area: 'hero', result: 'fail', defect: 8, detail: 'readable text', quote: null, excerpt: null }],
});
const heroNotChecked = () => checkHero({ image: URL_HERO, category: 'ibd-living', verifier: null, skipReason: 'test' });

async function withHero(cat, hero) {
  const r = await run(cat);
  assert.equal(r.verdict, 'pass');
  return applyHeroToReport(r, await hero(), { srcHash: sha256(URL_HERO), category: cat });
}

describe('hero', () => {
  for (const p of ['strict', 'standard', 'light']) {
    it(`hero not_checked under ${p}: ${p === 'light' ? 'pass' : 'blocked'}`, async () => {
      const r = await withHero(CATS[p], heroNotChecked);
      assert.equal(r.areas.hero, 'not_checked');
      assert.equal(r.verdict, p === 'light' ? 'pass' : 'blocked');
    });
    it(`hero violated under ${p}: ${p === 'light' ? 'pass (note)' : 'blocked'}`, async () => {
      const r = await withHero(CATS[p], async () => heroViolated());
      assert.equal(r.verdict, p === 'light' ? 'pass' : 'blocked');
      assert.equal(r.counts.fail, p === 'light' ? 0 : 1);
      assert.equal(r.checks.find(c => c.area === 'hero').result, p === 'light' ? 'note' : 'fail');
      // The report keeps what the model said.
      assert.equal(r.hero.pass, false);
      assert.deepEqual(r.hero.failedDefects, [8]);
    });
  }
  it('unknown and undefined category treat a hero that was not checked like strict', async () => {
    for (const cat of ['mystery', undefined]) {
      const r = await withHero(cat, heroNotChecked);
      assert.equal(r.verdict, 'blocked', String(cat));
    }
  });
  it('a contradicted claim still blocks a light item whose hero is fine', async () => {
    const r = await run(LIGHT, { verifyAnswer: answer({ v: 'contradicted', q: SENTENCE }) });
    applyHeroToReport(r, heroNotApplicable('none'), { srcHash: null, category: LIGHT });
    assert.equal(r.verdict, 'blocked');
    assert.equal(r.reason, 'checks_failed');
  });
});

// --- enforce ------------------------------------------------------------------------------------

const ITEM = (category, extra = {}) => ({ id: 'c1', title: 'A title', body: 'Some body text.', category, heroImageUrl: null, ...extra });
const ok = item => evaluateFactCheck(item, { target: 'approved' });

describe('enforce and profiles', () => {
  it('refuses a stored report whose profile differs from the item category (profile_changed)', () => {
    const item = checkedItem(ITEM(LIGHT), { profile: 'strict' });
    assert.deepEqual(reportMatchesItem(item), { ok: false, reason: 'profile_changed' });
    assert.equal(ok(item).reason, 'profile_changed');
    assert.equal(ok(checkedItem(ITEM(STRICT), { profile: 'light' })).reason, 'profile_changed');
  });
  it('refuses a report with no profile (profile_missing)', () => {
    assert.equal(ok(checkedItem(ITEM(STRICT), { profile: undefined })).reason, 'profile_missing');
    assert.equal(ok(checkedItem(ITEM(STRICT), { profile: '' })).reason, 'profile_missing');
  });
  it('a version 1 report is refused', () => {
    assert.equal(ok(checkedItem(ITEM(STRICT), { version: 1 })).reason, 'report_version');
  });
  it('a category that is unknown needs a strict report', () => {
    assert.equal(ok(checkedItem(ITEM('mystery'))).ok, true);
    assert.equal(ok(checkedItem(ITEM('mystery'), { profile: 'light' })).reason, 'profile_changed');
    assert.equal(ok(checkedItem(ITEM(undefined), { profile: 'light' })).reason, 'profile_changed');
  });

  const noSourceAreas = hero => ({ citation: 'not_applicable', numbers: 'not_applicable', claims: 'not_applicable', title: 'not_applicable', hero });
  it('light and standard accept a no-source report; strict refuses the same areas', () => {
    for (const cat of [LIGHT, STANDARD]) assert.equal(ok(checkedItem(ITEM(cat), { areas: noSourceAreas('not_applicable') })).ok, true, cat);
    assert.equal(ok(checkedItem(ITEM(STRICT), { areas: noSourceAreas('not_applicable') })).reason, 'area_not_checked');
    assert.equal(ok(checkedItem(ITEM('mystery'), { areas: noSourceAreas('not_applicable') })).reason, 'area_not_checked');
  });
  it('light accepts a hero that was not checked; standard and strict refuse it', () => {
    const over = { areas: noSourceAreas('not_checked'), hero: { status: 'not_checked', pass: false, style: 'lifestyle', source: null, model: null, checkedAt: 'x', reason: 'unsure', failedDefects: [], counts: { pass: 0, fail: 0, note: 1 }, category: LIGHT } };
    const light = ITEM(LIGHT, { heroImageUrl: URL_HERO });
    assert.equal(ok(checkedItem(light, { ...over, heroHash: 'a'.repeat(64) })).ok, true);
    for (const cat of [STANDARD, STRICT]) {
      const item = ITEM(cat, { heroImageUrl: URL_HERO });
      assert.equal(ok(checkedItem(item, { ...over, hero: { ...over.hero, category: cat }, heroHash: 'a'.repeat(64) })).reason, 'hero_not_checked', cat);
    }
  });
  it('light accepts a checked hero that did not pass; standard and strict refuse it', () => {
    for (const [cat, want] of [[LIGHT, true], [STANDARD, false], [STRICT, false]]) {
      const item = ITEM(cat, { heroImageUrl: URL_HERO });
      const base = goodReport(item);
      const r = ok({ ...item, factCheck: { ...base, hero: { ...base.hero, pass: false } } });
      assert.equal(r.ok, want, cat);
      if (!want) assert.equal(r.reason, 'hero_failed');
    }
  });
  it('a fail in the counts refuses in every profile', () => {
    for (const cat of [LIGHT, STANDARD, STRICT]) assert.equal(ok(checkedItem(ITEM(cat), { counts: { pass: 1, fail: 1, note: 0 } })).reason, 'checks_failed', cat);
  });
  it('an unchecked text area still refuses a light report', () => {
    const areas = { citation: 'checked', numbers: 'checked', claims: 'not_checked', title: 'checked', hero: 'not_applicable' };
    assert.equal(ok(checkedItem(ITEM(LIGHT), { areas })).reason, 'area_not_checked');
  });
  it('end to end: a light item with no source and no image passes the gate and the enforce check', async () => {
    const item = { id: 'c9', title: 'Eat well', body: 'A blog about eating well.', category: LIGHT, heroImageUrl: null };
    const report = await runFactCheck({ item, packet: null, verify: null, mode: 'enforce' });
    applyHeroToReport(report, heroNotApplicable('no hero image'), { srcHash: null, category: LIGHT });
    assert.equal(report.verdict, 'pass');
    assert.equal(ok({ ...item, factCheck: report }).ok, true);
    // Same article as clinical-reviews: blocked.
    const strict = await runFactCheck({ item: { ...item, category: STRICT }, packet: null, verify: null, mode: 'enforce' });
    applyHeroToReport(strict, heroNotApplicable('no hero image'), { srcHash: null, category: STRICT });
    assert.equal(strict.verdict, 'blocked');
    assert.equal(ok({ ...item, category: STRICT, factCheck: strict }).ok, false);
  });
});

describe('softenChecks and isAreaIgnored', () => {
  const c = (area, defect, result = 'fail') => ({ id: 'x', area, defect, result });
  it('strict returns the same list', () => {
    const list = [c('claims', 3)];
    assert.equal(softenChecks('strict', list), list);
    assert.equal(softenChecks(undefined, list), list);
  });
  it('keeps contradicted, citation and wrong_paper as fails in standard and light', () => {
    for (const p of ['standard', 'light']) {
      const out = softenChecks(p, [c('claims', 2), c('citation', 1), c('title', 1)]);
      assert.ok(out.every(x => x.result === 'fail'), p);
    }
  });
  it('turns the rest into notes; hero only in light', () => {
    const rest = [c('claims', 3), c('claims', 5), c('numbers', 6), c('title', 2)];
    for (const p of ['standard', 'light']) assert.ok(softenChecks(p, rest).every(x => x.result === 'note'), p);
    assert.equal(softenChecks('standard', [c('hero', 8)])[0].result, 'fail');
    assert.equal(softenChecks('light', [c('hero', 8)])[0].result, 'note');
  });
  it('isAreaIgnored: not_applicable always; hero not_checked only for light', () => {
    assert.equal(isAreaIgnored('strict', 'claims', 'not_applicable'), true);
    assert.equal(isAreaIgnored('light', 'hero', 'not_checked'), true);
    assert.equal(isAreaIgnored('standard', 'hero', 'not_checked'), false);
    assert.equal(isAreaIgnored('light', 'claims', 'not_checked'), false);
    assert.equal(isAreaIgnored(undefined, 'hero', 'not_checked'), false);
  });
  it('applyVerdict with no applicable area: pass for light, blocked for strict', () => {
    const mk = profile => ({ profile, counts: { fail: 0 }, areas: { citation: 'not_applicable' }, reason: 'not_checked' });
    assert.equal(applyVerdict(mk('light')).verdict, 'pass');
    assert.equal(applyVerdict(mk('strict')).verdict, 'blocked');
    assert.equal(applyVerdict(mk(undefined)).verdict, 'blocked');
  });
});
