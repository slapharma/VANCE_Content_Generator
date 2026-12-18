import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import handler from './index.js';
import { kv } from '../../lib/kv.js';
import { memoryKv, installKv, checkedItem, fakeRes } from '../../lib/factcheck/fixtures/enforce-helpers.js';

// Phase 5a: /api/publish, the last stop. The WordPress call and the carousel step are injected,
// so a test can see whether the outside call was made.

const APPROVED = { id: 'c1', status: 'approved', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null };

let restore;
afterEach(() => restore?.());

async function publish(item, mode, body = {}) {
  const store = memoryKv({ 'content:c1': item }, { mode });
  restore = installKv(kv, store);
  const calls = [];
  const publisher = async (it, opts) => { calls.push(['wordpress', opts]); return { id: 77, link: 'https://wp.example/p/77', _taxonomy: null }; };
  const afterPublish = async () => { calls.push(['carousel']); };
  const res = fakeRes();
  await handler({ method: 'POST', body: { contentId: 'c1', ...body } }, res, { publisher, afterPublish });
  return { store, calls, out: res.out, saved: store.values.get('content:c1') };
}

describe('POST /api/publish in enforce mode', () => {
  it('(a) an item with no report is refused with 409: WordPress is not called and nothing is written', async () => {
    const { store, calls, out } = await publish(APPROVED, 'enforce');
    assert.equal(out.code, 409);
    assert.deepEqual(out.body, { error: 'fact_check_required', reason: 'no_report' });
    assert.deepEqual(calls, []);
    assert.deepEqual(store.writes, []);
  });

  it('(b) a pass report for an older body is refused: WordPress is not called', async () => {
    const { store, calls, out } = await publish({ ...checkedItem(APPROVED), body: 'Edited after the check.' }, 'enforce');
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'body_changed');
    assert.deepEqual(calls, []);
    assert.deepEqual(store.writes, []);
  });

  it('(c) a current passing report is published: WordPress is called once and the item is published', async () => {
    const { calls, out, saved } = await publish(checkedItem(APPROVED), 'enforce');
    assert.equal(out.code, 200);
    assert.deepEqual(out.body, { wpPostId: 77, wpPostUrl: 'https://wp.example/p/77', taxonomy: null });
    assert.equal(calls.filter(c => c[0] === 'wordpress').length, 1);
    assert.equal(saved.status, 'published');
  });

  it('(d) in shadow mode an item with no report is published exactly as before', async () => {
    const { calls, out, saved } = await publish(APPROVED, 'shadow');
    assert.equal(out.code, 200);
    assert.equal(out.body.wpPostId, 77);
    assert.equal(calls.filter(c => c[0] === 'wordpress').length, 1);
    assert.equal(saved.status, 'published');
    assert.equal('factCheck' in saved, false);
  });

  it('a corrected report may be published (a human saw it before it was approved)', async () => {
    const { out } = await publish(checkedItem(APPROVED, { verdict: 'corrected' }), 'enforce');
    assert.equal(out.code, 200);
  });

  it('a hero image that was changed after the check is refused', async () => {
    const withHero = { ...APPROVED, heroImageUrl: 'https://img.example/a.png' };
    const { calls, out } = await publish({ ...checkedItem(withHero), heroImageUrl: 'https://img.example/b.png' }, 'enforce');
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'hero_changed');
    assert.deepEqual(calls, []);
  });

  it('a fallback image from the caller is not accepted for an item with no hero image of its own', async () => {
    const { calls, out } = await publish(checkedItem(APPROVED), 'enforce', { fallbackHeroImageUrl: 'https://img.example/fallback.png' });
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'hero_unchecked_fallback');
    assert.deepEqual(calls, []);
  });

  it('in shadow mode the same fallback image is passed to WordPress as before', async () => {
    const { calls, out } = await publish(APPROVED, 'shadow', { fallbackHeroImageUrl: 'https://img.example/fallback.png' });
    assert.equal(out.code, 200);
    assert.deepEqual(calls[0], ['wordpress', { fallbackHeroImageUrl: 'https://img.example/fallback.png' }]);
  });

  it('a status error is still a 400 before the gate', async () => {
    const { out, calls } = await publish({ ...APPROVED, status: 'draft' }, 'enforce');
    assert.equal(out.code, 400);
    assert.deepEqual(calls, []);
  });
});
