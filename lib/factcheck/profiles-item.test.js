// The check level of a whole item (profileForItem), and the two fail-closed rules found in review:
//  - the level follows the WordPress destination, not only the category field;
//  - a run that could not be confirmed never saves a pass, even for a light or standard item.

import { test, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runFactCheck } from './gate.js';
import { evaluateFactCheck } from './enforce.js';
import { profileForItem, CATEGORY_WP_SLUGS, CATEGORY_PROFILES } from './profiles.js';
import { checkedItem, memoryKv } from './fixtures/enforce-helpers.js';
import { runShadowFactCheck } from './shadow.js';

const CLINICAL_SLUG = 'content-clinical-reviews';
const LIGHT_ITEM = { id: 'x1', title: 'Living with colitis', body: 'Sleep and diet matter for people with colitis.', excerpt: 'e', category: 'ibd-living' };

describe('profileForItem', () => {
  it('follows the category when there is no slug and no sub-category', () => {
    assert.equal(profileForItem({ category: 'ibd-living' }), 'light');
    assert.equal(profileForItem({ category: 'industry-news' }), 'standard');
    assert.equal(profileForItem({ category: 'clinical-reviews' }), 'strict');
    assert.equal(profileForItem({ category: 'ibd-living', wpCategorySlug: null, subCategory: null }), 'light');
    assert.equal(profileForItem({ category: 'ibd-living', wpCategorySlug: '', subCategory: '  ' }), 'light');
  });
  it('a light category with the clinical-reviews slug is strict (the attack path)', () => {
    assert.equal(profileForItem({ category: 'ibd-living', wpCategorySlug: CLINICAL_SLUG }), 'strict');
    assert.equal(profileForItem({ category: 'infographics', wpCategorySlug: 'content-white-papers' }), 'strict');
  });
  it('a light category with a standard slug is standard', () => {
    assert.equal(profileForItem({ category: 'ibd-living', wpCategorySlug: 'content-health-news' }), 'standard');
  });
  it('the own default slug of a category changes nothing', () => {
    for (const [cat, slug] of Object.entries(CATEGORY_WP_SLUGS)) {
      assert.equal(profileForItem({ category: cat, wpCategorySlug: slug }), CATEGORY_PROFILES[cat], cat);
    }
  });
  it('a slug that is not a known section gives strict (fail closed), also a slug that is not text', () => {
    for (const slug of ['my-custom-slug', 'CONTENT-GASTRO-LIVING', '__proto__', 'constructor', 5, {}, ['content-gastro-living'], true]) {
      assert.equal(profileForItem({ category: 'ibd-living', wpCategorySlug: slug }), 'strict', String(slug));
    }
  });
  it('a strict category stays strict with a light slug', () => {
    assert.equal(profileForItem({ category: 'clinical-reviews', wpCategorySlug: 'content-gastro-living' }), 'strict');
  });
  it('a sub-category that names a stricter section raises the level', () => {
    for (const sub of ['Clinical Reviews', 'clinical-reviews', 'content-clinical-reviews', ' White Papers ']) {
      assert.equal(profileForItem({ category: 'ibd-living', subCategory: sub }), 'strict', sub);
    }
    assert.equal(profileForItem({ category: 'ibd-living', subCategory: 'Health News' }), 'standard');
  });
  it('a free-form sub-category changes nothing', () => {
    assert.equal(profileForItem({ category: 'ibd-living', subCategory: 'Lifestyle & Wellbeing' }), 'light');
  });
  it('a missing item or category is strict', () => {
    assert.equal(profileForItem(undefined), 'strict');
    assert.equal(profileForItem(null), 'strict');
    assert.equal(profileForItem({}), 'strict');
  });
});

describe('CATEGORY_WP_SLUGS matches the publish step', () => {
  it('every category has the same WordPress slug as CATEGORY_SLUG_MAP in api/publish/index.js', () => {
    const src = readFileSync(new URL('../../api/publish/index.js', import.meta.url), 'utf8');
    const start = src.indexOf('const CATEGORY_SLUG_MAP = {');
    assert.ok(start >= 0, 'CATEGORY_SLUG_MAP not found: the source shape changed');
    const block = src.slice(start, src.indexOf('};', start));
    const lines = block.split('\n').filter(l => l.includes("':"));
    assert.equal(lines.length, Object.keys(CATEGORY_WP_SLUGS).length, 'a category was added or removed in one map only');
    for (const [cat, slug] of Object.entries(CATEGORY_WP_SLUGS)) {
      const line = lines.find(l => l.includes(`'${cat}':`));
      assert.ok(line, `no CATEGORY_SLUG_MAP line for ${cat}`);
      assert.ok(line.includes(`'${slug}'`), `${cat}: expected slug ${slug} in: ${line.trim()}`);
    }
  });
  it('every category in CATEGORY_PROFILES has a WordPress slug', () => {
    assert.deepEqual(Object.keys(CATEGORY_WP_SLUGS).sort(), Object.keys(CATEGORY_PROFILES).sort());
  });
});

describe('the report and enforce follow the item level', () => {
  it('runFactCheck records the item level, not only the category level', async () => {
    const item = { ...LIGHT_ITEM, wpCategorySlug: CLINICAL_SLUG };
    const r = await runFactCheck({ item, packet: null, verify: null });
    assert.equal(r.profile, 'strict');
    assert.equal(r.verdict, 'blocked');
  });
  it('control: the same item without the slug is light and passes with no source', async () => {
    const r = await runFactCheck({ item: LIGHT_ITEM, packet: null, verify: null });
    assert.equal(r.profile, 'light');
    assert.equal(r.verdict, 'pass');
  });
  it('a light report is refused as profile_changed after the slug is set to clinical reviews', () => {
    const item = checkedItem(LIGHT_ITEM);
    assert.deepEqual(evaluateFactCheck(item, { target: 'published' }), { ok: true, reason: null });
    const moved = { ...item, wpCategorySlug: CLINICAL_SLUG };
    assert.deepEqual(evaluateFactCheck(moved, { target: 'published' }), { ok: false, reason: 'profile_changed' });
  });
  it('a light report is refused as profile_changed after the sub-category is set to Clinical Reviews', () => {
    const item = checkedItem(LIGHT_ITEM);
    const moved = { ...item, subCategory: 'Clinical Reviews' };
    assert.deepEqual(evaluateFactCheck(moved, { target: 'published' }), { ok: false, reason: 'profile_changed' });
  });
});

describe('a late automation run (out of the run time budget)', () => {
  const LATE = { runStartedAt: 1000, nowMs: 1000 + 280000 };
  const PACKET = { kind: 'pubmed', pmid: '1', doi: null, citation: 'Title: T\nAuthors: A B\nJournal: J\nYear: 2024\nPMID: 1', abstract: 'a', rawText: null, fullText: null, fullTextStatus: 'no_pmcid', year: null };
  const shadow = (cat, packet) => runShadowFactCheck({
    content: { ...LIGHT_ITEM, category: cat }, packet, generatorModel: 'x', verify: async () => 'not json',
    kvClient: memoryKv({ 'content:x1': { ...LIGHT_ITEM, category: cat } }, { mode: 'shadow' }), ...LATE,
  });
  it('light and standard: no source still passes when the run is late', async () => {
    for (const cat of ['ibd-living', 'industry-news']) {
      assert.equal((await shadow(cat, null)).verdict, 'pass', cat);
    }
  });
  it('control: with a source, a late run skips the model and blocks', async () => {
    const r = await shadow('ibd-living', PACKET);
    assert.equal(r.verdict, 'blocked');
    assert.equal(r.areas.claims, 'not_checked');
  });
  it('strict: no source is blocked when the run is late', async () => {
    assert.equal((await shadow('clinical-reviews', null)).verdict, 'blocked');
  });
});

describe('a run that could not be confirmed never passes', () => {
  for (const cat of ['ibd-living', 'infographics', 'industry-news', 'op-eds']) {
    it(`${cat}: no packet plus a skip reason is blocked, not passed`, async () => {
      const item = { ...LIGHT_ITEM, category: cat };
      const r = await runFactCheck({ item, packet: null, verify: null, skipVerifierReason: 'the run was not confirmed' });
      assert.equal(r.verdict, 'blocked');
      assert.equal(r.reason, 'not_checked');
      assert.equal(r.areas.claims, 'not_checked');
    });
    it(`${cat}: control, no packet and no skip reason passes (no source needed)`, async () => {
      const r = await runFactCheck({ item: { ...LIGHT_ITEM, category: cat }, packet: null, verify: null });
      assert.equal(r.verdict, 'pass');
    });
  }
});
