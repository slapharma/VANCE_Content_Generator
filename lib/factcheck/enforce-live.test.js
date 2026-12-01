import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runShadowFactCheck, runShadowHeroCheck } from './shadow.js';
import { evaluateFactCheck, reportMatchesItem } from './enforce.js';
import { memoryKv } from './fixtures/enforce-helpers.js';

// These tests use the REAL writers of the report (the live run's shadow functions), not a
// hand-made report, so a change in how a hash is written turns them red.

// A 1x1 PNG as a data URI: the hero check reads it with no network call.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ITEM = { id: 'live-1', title: 'A title', body: 'Calprotectin fell by 35 percent in the trial.', category: 'clinical-reviews', status: 'draft', heroImageUrl: PNG, heroImageType: 'ai' };
const NO_SOURCE = { kind: 'none', reason: 'not_supplied' };

async function liveReport(item) {
  const store = memoryKv({ [`content:${item.id}`]: item }, { mode: 'shadow' });
  await runShadowFactCheck({ content: item, packet: NO_SOURCE, runStartedAt: Date.now(), kvClient: store });
  await runShadowHeroCheck({
    content: item, runStartedAt: Date.now(), kvClient: store,
    verify: async () => { throw new Error('no vision model in a test'); },
  });
  return await store.get(`content:${item.id}`);
}

describe('the report written by the live run, read by enforce.js', () => {
  it('matches the item it was made for, and records the image address hash', async () => {
    const stored = await liveReport(ITEM);
    assert.equal(stored.factCheck.areas.hero, 'not_checked');
    assert.equal(typeof stored.factCheck.heroSrcHash, 'string');
    assert.deepEqual(reportMatchesItem(stored), { ok: true, reason: null });
  });

  it('stops matching when the body, the title or the hero image changes', async () => {
    const stored = await liveReport(ITEM);
    assert.equal(reportMatchesItem({ ...stored, body: `${stored.body} more` }).reason, 'body_changed');
    assert.equal(reportMatchesItem({ ...stored, title: 'Another title' }).reason, 'title_changed');
    assert.equal(reportMatchesItem({ ...stored, heroImageUrl: `${PNG}AA` }).reason, 'hero_changed');
  });

  it('is refused: a blocked report from the live run never passes enforce', async () => {
    const stored = await liveReport(ITEM);
    assert.equal(stored.factCheck.verdict, 'blocked');
    for (const target of ['in_review', 'approved', 'scheduled', 'published', 'auto_publish']) {
      assert.equal(evaluateFactCheck(stored, { target }).ok, false, target);
    }
  });

  it('with no hero image the live report says not_applicable and matches an item that still has none', async () => {
    const noHero = { ...ITEM, heroImageUrl: null, heroImageType: null };
    const stored = await liveReport(noHero);
    assert.equal(stored.factCheck.areas.hero, 'not_applicable');
    assert.deepEqual(reportMatchesItem(stored), { ok: true, reason: null });
    assert.equal(reportMatchesItem({ ...stored, heroImageUrl: PNG }).reason, 'hero_changed');
  });

  it('a report written before Phase 5a has no heroSrcHash, so it never matches an item with a hero image', async () => {
    const stored = await liveReport(ITEM);
    delete stored.factCheck.heroSrcHash;
    assert.equal(reportMatchesItem(stored).reason, 'hero_hash_missing');
  });
});
