import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyStatusTransition, handler } from './[id].js';

test('draft -> in_review is valid', () => {
  assert.equal(applyStatusTransition('draft', 'in_review'), 'in_review');
});

test('draft -> published is invalid', () => {
  assert.throws(() => applyStatusTransition('draft', 'published'), /invalid/i);
});

test('approved -> scheduled is valid', () => {
  assert.equal(applyStatusTransition('approved', 'scheduled'), 'scheduled');
});

// ── Auth guards on the write methods ─────────────────────────────────────────
//
// Until 2026-08-18 PUT and DELETE on this route had no auth at all: getCurrentUser
// was called only to label the audit entry, falling back to 'Content team' when
// there was no session. An anonymous caller could retitle, rewrite or trash any
// article, including a published one.
//
// These assert the SIDE EFFECT never happens, not just the status code — a 401
// that still wrote to KV would pass a status-only check. The last two cases are
// controls: they fail if the guards are too broad, which is the other way to get
// this wrong.

function mockRes() {
  const out = { code: null, body: null, ended: false };
  const res = {
    status(c) { out.code = c; return res; },
    json(b)   { out.body = b; return res; },
    end()     { out.ended = true; return res; },
  };
  return { res, out };
}

// Records every write so a test can assert none happened.
function mockStore(item) {
  const writes = [];
  return {
    writes,
    get: async () => item,
    set: async (...a) => { writes.push(['set', ...a]); },
    del: async (...a) => { writes.push(['del', ...a]); },
    lrange: async () => [],
    rpush: async (...a) => { writes.push(['rpush', ...a]); },
  };
}

const ITEM = { id: 'c1', status: 'published', title: 'Live article', body: 'x' };
const anon  = async () => null;
const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });
const admin  = async () => ({ id: 'u2', name: 'Admin',  appRole: 'admin'   });
const reader = async () => ({ id: 'u3', name: 'Reader', appRole: 'user'    });

test('PUT without a session is refused and writes nothing', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { status: 'trash' } },
                res, { store, currentUser: anon });
  assert.equal(out.code, 401);
  assert.deepEqual(store.writes, [], 'anonymous PUT must not reach kv.set');
});

test('DELETE without a session is refused and writes nothing', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'DELETE', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: anon });
  assert.equal(out.code, 401);
  assert.deepEqual(store.writes, [], 'anonymous DELETE must not reach kv.del');
});

test('DELETE as a non-admin is refused and writes nothing', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'DELETE', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: editor });
  assert.equal(out.code, 403);
  assert.deepEqual(store.writes, [], 'a content-role DELETE must not reach kv.del');
});

test('PUT as the plain user role is refused and writes nothing', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { status: 'trash' } },
                res, { store, currentUser: reader });
  assert.equal(out.code, 403);
  assert.deepEqual(store.writes, [], 'a user-role PUT must not reach kv.set');
});

// Controls — these fail if the guards are too broad rather than too narrow.
test('control: an admin can DELETE', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'DELETE', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: admin });
  assert.equal(out.code, 204);
  assert.ok(store.writes.some(w => w[0] === 'del' && w[1] === 'content:c1'), 'an admin delete must reach kv.del');
});

test('control: a signed-in editor can still PUT', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { status: 'trash' } },
                res, { store, currentUser: editor });
  assert.notEqual(out.code, 401);
  assert.equal(store.writes.filter(w => w[0] === 'set').length, 1, 'a legitimate edit must still be written');
});

test('control: GET is not gated', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: anon });
  assert.equal(out.body.title, 'Live article');
});

// ── Source packet lifecycle ─────────────────────────────────────────────────

test('an admin DELETE also deletes the source packet under factcheck:source:<id>', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'DELETE', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: admin });
  assert.equal(out.code, 204);
  assert.ok(store.writes.some(w => w[0] === 'del' && w[1] === 'factcheck:source:c1'), JSON.stringify(store.writes));
});

test('a soft delete (move to trash) does not delete anything, so the source packet is kept', async () => {
  const store = mockStore(ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { status: 'trash' } },
                res, { store, currentUser: editor });
  assert.notEqual(out.code, 401);
  assert.deepEqual(store.writes.filter(w => w[0] === 'del'), [], 'a trash transition must not call kv.del');
});

// ── The fact-check report is written by the server only ─────────────────────
//
// Each test checks that the write happened (it carries the edited title), so a test cannot pass
// just because nothing was saved.

const REPORT = {
  version: 1, verdict: 'blocked', mode: 'shadow', reason: 'checks_failed',
  checks: [{ id: 'citation.author', result: 'fail', defect: 1 }],
  counts: { pass: 0, fail: 1, note: 0 },
};

test('PUT with a client factCheck of pass does not change the stored report', async () => {
  const store = mockStore({ ...ITEM, status: 'draft', factCheck: REPORT });
  const { res } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'Changed', factCheck: { verdict: 'pass' } } },
                res, { store, currentUser: editor });
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.title, 'Changed');
  assert.deepEqual(saved.factCheck, REPORT);
});

test('PUT with a client factCheck of null does not clear the stored report', async () => {
  const store = mockStore({ ...ITEM, status: 'draft', factCheck: REPORT });
  const { res } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'Changed', factCheck: null } },
                res, { store, currentUser: editor });
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.title, 'Changed');
  assert.deepEqual(saved.factCheck, REPORT);
});

test('PUT with a client factCheck cannot add a report to an item that has none', async () => {
  const store = mockStore({ ...ITEM, status: 'draft' });
  const { res } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'Changed', factCheck: { verdict: 'pass' } } },
                res, { store, currentUser: editor });
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.title, 'Changed');
  assert.equal('factCheck' in saved, false);
});

test('PUT without a factCheck keeps the stored report unchanged', async () => {
  const store = mockStore({ ...ITEM, status: 'draft', factCheck: REPORT });
  const { res } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'Changed' } },
                res, { store, currentUser: editor });
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.title, 'Changed');
  assert.deepEqual(saved.factCheck, REPORT);
});

test('GET of one item by a caller who is not signed in returns the small fact-check form, not the checks', async () => {
  const store = mockStore({ ...ITEM, status: 'draft', factCheck: { ...REPORT, bodyHash: 'abc', checkedAt: '2026-11-29T10:00:00.000Z' } });
  const { res, out } = mockRes();
  await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: anon });
  assert.deepEqual(out.body.factCheck, {
    verdict: 'blocked', reason: 'checks_failed', mode: 'shadow', checkedAt: '2026-11-29T10:00:00.000Z', counts: { pass: 0, fail: 1, note: 0 },
  });
  assert.equal(out.body.title, 'Live article');
  assert.equal(out.body.body, 'x');
});

test('GET of one item by a signed-in user returns the full fact-check report, including its checks', async () => {
  const store = mockStore({ ...ITEM, status: 'draft', factCheck: REPORT });
  const { res, out } = mockRes();
  await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: reader });
  assert.deepEqual(out.body.factCheck.checks, REPORT.checks);
});

test('GET of one item still gives the small form when the session lookup throws', async () => {
  const store = mockStore({ ...ITEM, status: 'draft', factCheck: REPORT });
  const { res, out } = mockRes();
  await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: async () => { throw new Error('KV down'); } });
  assert.equal('checks' in out.body.factCheck, false);
});

test('GET of one item with no report is returned unchanged for a caller who is not signed in', async () => {
  const store = mockStore({ ...ITEM, status: 'draft' });
  const { res, out } = mockRes();
  await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store, currentUser: anon });
  assert.equal('factCheck' in out.body, false);
});

test('GET by a caller who is not signed in changes only the factCheck field: every other field is as stored', async () => {
  const stored = { ...ITEM, status: 'draft', reviewers: ['u1'], heroImageUrl: 'https://img.example/h.png', factCheck: { ...REPORT, bodyHash: 'abc' } };
  const { res, out } = mockRes();
  await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store: mockStore(stored), currentUser: anon });
  const { factCheck, ...rest } = stored;
  const { factCheck: sentFactCheck, ...sentRest } = out.body;
  assert.deepEqual(sentRest, rest);
  assert.equal(sentFactCheck.verdict, 'blocked');
});

test('GET by a signed-in user returns the stored item exactly, with the full report and every other field as stored', async () => {
  const stored = { ...ITEM, status: 'draft', reviewers: ['u1'], heroImageUrl: 'https://img.example/h.png', factCheck: { ...REPORT, bodyHash: 'abc' } };
  const { res, out } = mockRes();
  await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store: mockStore(stored), currentUser: reader });
  assert.deepEqual(out.body, stored);
});

test('GET by a caller who is not signed in is given the small form when getCurrentUser throws, and nothing else changes', async () => {
  const stored = { ...ITEM, status: 'draft', factCheck: REPORT };
  const { res, out } = mockRes();
  await handler({ method: 'GET', query: { id: 'c1' }, headers: {} }, res, { store: mockStore(stored), currentUser: async () => { throw new Error('bad token'); } });
  assert.deepEqual(out.body.factCheck, { verdict: 'blocked', reason: 'checks_failed', mode: 'shadow', checkedAt: null, counts: { pass: 0, fail: 1, note: 0 } });
  assert.equal(out.body.title, 'Live article');
});

// ── The archive flag is written by POST /api/content/archive only ───────────
//
// A PUT must not set or clear `archived`. Each test checks the record that was written.

const ARCHIVED_AT = '2026-12-10T08:00:00.000Z';
const ARCHIVED_ITEM = { ...ITEM, archived: true, archivedAt: ARCHIVED_AT };

test('PUT cannot archive a post: a client archived true is not written', async () => {
  const store = mockStore(ITEM);
  const { res } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'Edited', archived: true, archivedAt: '2026-12-16T09:00:00.000Z' } },
                res, { store, currentUser: editor });
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.title, 'Edited');
  assert.equal(saved.archived, undefined);
  assert.equal(saved.archivedAt, undefined);
});

test('PUT cannot restore a post: a client archived false leaves the stored archive as it was', async () => {
  const store = mockStore(ARCHIVED_ITEM);
  const { res } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'Edited', archived: false, archivedAt: null } },
                res, { store, currentUser: editor });
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.title, 'Edited');
  assert.equal(saved.archived, true);
  assert.equal(saved.archivedAt, ARCHIVED_AT);
});

test('a PUT that changes only the title keeps the archive', async () => {
  const store = mockStore(ARCHIVED_ITEM);
  const { res } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { title: 'Edited' } },
                res, { store, currentUser: editor });
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.archived, true);
  assert.equal(saved.archivedAt, ARCHIVED_AT);
});

test('a PUT that sends the status the post already has keeps the archive', async () => {
  const store = mockStore(ARCHIVED_ITEM);
  const { res } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { status: 'published' } },
                res, { store, currentUser: editor });
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.archived, true);
  assert.equal(saved.archivedAt, ARCHIVED_AT);
});

test('a status change ends the archive: moving an archived post to trash clears the flag', async () => {
  const store = mockStore(ARCHIVED_ITEM);
  const { res, out } = mockRes();
  await handler({ method: 'PUT', query: { id: 'c1' }, headers: {}, body: { status: 'trash' } },
                res, { store, currentUser: editor });
  assert.notEqual(out.code, 400);
  const saved = store.writes.find(w => w[0] === 'set')[2];
  assert.equal(saved.status, 'trash');
  assert.equal(saved.archived, false);
  assert.equal(saved.archivedAt, null);
});
