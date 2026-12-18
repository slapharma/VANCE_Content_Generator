import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';

process.env.JWT_SECRET = 'test-secret-32-chars-minimum-length!!';
const { default: handler } = await import('./send.js');
const { kv } = await import('../../lib/kv.js');
const { memoryKv, installKv, checkedItem, contentWrites, fakeRes } = await import('../../lib/factcheck/fixtures/enforce-helpers.js');

// Phase 5a: /api/review/send and the fact-check gate. The email client is injected.

const DRAFT = { id: 'c1', status: 'draft', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', excerpt: 'x', heroImageUrl: null };
const REVIEWERS = [{ id: 'r1', name: 'Rev One', email: 'r1@example.com' }];

let restore;
afterEach(() => restore?.());

function fakeResend() {
  const sent = [];
  return { sent, emails: { send: async msg => { sent.push(msg); return { data: { id: `e${sent.length}` }, error: null }; } } };
}

async function send(item, mode, body = {}) {
  const store = memoryKv({ 'content:c1': item, reviewers: REVIEWERS }, { mode });
  restore = installKv(kv, store);
  const resend = fakeResend();
  const res = fakeRes();
  await handler({ method: 'POST', body: { contentId: 'c1', ...body } }, res, { resend });
  return { store, resend, out: res.out, saved: store.values.get('content:c1') };
}

describe('POST /api/review/send in enforce mode', () => {
  it('(a) an item with no report is refused with 409: no email, nothing written', async () => {
    const { store, resend, out } = await send(DRAFT, 'enforce');
    assert.equal(out.code, 409);
    assert.deepEqual(out.body, { error: 'fact_check_required', reason: 'no_report' });
    assert.equal(resend.sent.length, 0);
    assert.deepEqual(store.writes, []);
  });

  it('(b) a pass report for an older body is refused: no email, nothing written', async () => {
    const { store, resend, out } = await send({ ...checkedItem(DRAFT), body: 'Edited after the check.' }, 'enforce');
    assert.equal(out.code, 409);
    assert.equal(out.body.reason, 'body_changed');
    assert.equal(resend.sent.length, 0);
    assert.deepEqual(store.writes, []);
  });

  it('(c) a current passing report goes through: the email is sent and the item is in_review', async () => {
    const { resend, out, saved } = await send(checkedItem(DRAFT), 'enforce');
    assert.equal(out.code, 200);
    assert.equal(out.body.sent, 1);
    assert.equal(out.body.status, 'in_review');
    assert.equal(resend.sent.length, 1);
    assert.equal(saved.status, 'in_review');
  });

  it('(d) in shadow mode an item with no report goes through exactly as before', async () => {
    const { resend, out, saved } = await send(DRAFT, 'shadow');
    assert.equal(out.code, 200);
    assert.deepEqual(Object.keys(out.body).sort(), ['failed', 'sent', 'status', 'urgent']);
    assert.equal(resend.sent.length, 1);
    assert.equal(saved.status, 'in_review');
    assert.equal('factCheck' in saved, false);
  });

  it('an urgent reminder is a move to in_review too: no report, no reminder email', async () => {
    const { resend, out } = await send({ ...DRAFT, status: 'in_review' }, 'enforce', { urgent: true });
    assert.equal(out.code, 409);
    assert.equal(resend.sent.length, 0);
  });

  it('an archived post that goes to review is not archived any more', async () => {
    const { saved } = await send({ ...DRAFT, status: 'published', archived: true, archivedAt: '2026-12-16T10:00:00.000Z' }, 'off');
    assert.equal(saved.status, 'in_review');
    assert.equal(saved.archived, false);
    assert.equal(saved.archivedAt, null);
  });

  it('with mode off an item with no report goes through', async () => {
    const { out, resend } = await send(DRAFT, 'off');
    assert.equal(out.code, 200);
    assert.equal(resend.sent.length, 1);
  });

  it('a refused request writes no content item even when the mode key holds a wrong word', async () => {
    const { store, out } = await send(DRAFT, 'enfroce');
    assert.equal(out.code, 409);
    assert.deepEqual(contentWrites(store), []);
  });
});
