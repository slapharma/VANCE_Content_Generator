import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handler } from './[id].js';
import { memoryKv, checkedItem, contentWrites, fakeRes } from '../../lib/factcheck/fixtures/enforce-helpers.js';

// Phase 5a: PUT /api/content/:id and the fact-check gate. The store is injected, so the same
// in-memory store holds the item and the mode key.

const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });
const DRAFT = { id: 'c1', status: 'draft', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null };
const APPROVED = { ...DRAFT, status: 'approved' };

async function put(base, mode, body) {
  const store = memoryKv({ 'content:c1': base }, { mode });
  const res = fakeRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body }, res, { store, currentUser: editor });
  return { store, out: res.out, saved: store.values.get('content:c1') };
}

describe('PUT status change in enforce mode', () => {
  for (const [from, to] of [['draft', 'in_review'], ['draft', 'approved'], ['approved', 'scheduled'], ['approved', 'published']]) {
    const base = { ...DRAFT, status: from };

    it(`(a) ${from} -> ${to} with no report is refused with 409 and nothing is written`, async () => {
      const { store, out } = await put(base, 'enforce', { status: to });
      assert.equal(out.code, 409);
      assert.deepEqual(out.body, { error: 'fact_check_required', reason: 'no_report' });
      assert.deepEqual(store.writes, []);
    });

    it(`(b) ${from} -> ${to} with a pass report for an older body is refused and nothing is written`, async () => {
      const stale = { ...checkedItem(base), body: 'Edited after the check.' };
      const { store, out } = await put(stale, 'enforce', { status: to });
      assert.equal(out.code, 409);
      assert.equal(out.body.reason, 'body_changed');
      assert.deepEqual(store.writes, []);
    });

    it(`(c) ${from} -> ${to} with a current passing report is saved`, async () => {
      const { out, saved } = await put(checkedItem(base), 'enforce', { status: to });
      assert.equal(out.code, 200);
      assert.equal(saved.status, to);
    });

    it(`(d) ${from} -> ${to} in shadow mode with no report is saved exactly as before`, async () => {
      const { out, saved } = await put(base, 'shadow', { status: to });
      assert.equal(out.code, 200);
      assert.equal(saved.status, to);
      assert.equal(out.body.status, to);
      assert.equal('factCheck' in saved, false);
    });
  }

  it('a request that changes the body and the status together is checked against the NEW body', async () => {
    const { out, store } = await put(checkedItem(DRAFT), 'enforce', { status: 'in_review', body: 'A new body that was never checked.' });
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'body_changed');
    assert.deepEqual(store.writes, []);
  });

  it('a client cannot send its own passing report to get through (factCheck is dropped from the update)', async () => {
    const forged = checkedItem(DRAFT).factCheck;
    const { out, store } = await put(DRAFT, 'enforce', { status: 'in_review', factCheck: forged });
    assert.equal(out.code, 409);
    assert.deepEqual(store.writes, []);
  });

  it('a hero image changed in the same request makes the report stale', async () => {
    const withHero = { ...DRAFT, heroImageUrl: 'https://img.example/a.png' };
    const { out } = await put(checkedItem(withHero), 'enforce', { status: 'in_review', heroImageUrl: 'https://img.example/b.png' });
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'hero_changed');
  });

  it('a move that is not forward (to draft or trash) needs no report', async () => {
    for (const to of ['draft', 'trash']) {
      const { out, saved } = await put(APPROVED, 'enforce', { status: to });
      assert.equal(out.code, 200, to);
      assert.equal(saved.status, to);
    }
  });

  it('an edit with no status change needs no report', async () => {
    const { out, saved } = await put(DRAFT, 'enforce', { title: 'New title' });
    assert.equal(out.code, 200);
    assert.equal(saved.title, 'New title');
  });

  it('an invalid transition is still a 400, not a 409', async () => {
    const { out } = await put(DRAFT, 'enforce', { status: 'published' });
    assert.equal(out.code, 400);
  });

  it('mode off lets a move through with no report', async () => {
    const { out, saved } = await put(DRAFT, 'off', { status: 'in_review' });
    assert.equal(out.code, 200);
    assert.equal(saved.status, 'in_review');
  });

  it('a mode key that is set to a wrong word is enforce, so the move is refused', async () => {
    const { out, store } = await put(DRAFT, 'enforcement', { status: 'in_review' });
    assert.equal(out.code, 409);
    assert.deepEqual(contentWrites(store), []);
  });
});
