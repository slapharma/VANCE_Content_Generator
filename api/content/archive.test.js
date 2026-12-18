// POST /api/content/archive: the bulk archive and restore of published posts.
//
// The handler takes its store and session lookup as injected deps, so the tests use an in-memory
// store and never touch KV. Each test checks the side effect (what the store holds afterwards),
// not only the status code.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handler } from './archive.js';

function mockRes() {
  const out = { code: 200, body: undefined, headers: {} };
  const res = {
    status(c) { out.code = c; return res; },
    json(b) { out.body = b; return res; },
    setHeader(k, v) { out.headers[k] = v; return res; },
  };
  return { res, out };
}

/** An in-memory store. `writes` records every set. `failSetFor` makes the set of that key throw. */
function mockStore(items, { failSetFor = null } = {}) {
  const values = new Map(Object.entries(items).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const writes = [];
  return {
    values,
    writes,
    get: async (key) => (values.has(key) ? JSON.parse(JSON.stringify(values.get(key))) : null),
    set: async (key, value) => {
      writes.push(key);
      if (key === failSetFor) throw new Error('KV write failed');
      values.set(key, JSON.parse(JSON.stringify(value)));
      return 'OK';
    },
  };
}

const PUB_A = '11111111-1111-4111-8111-111111111111';
const PUB_B = '22222222-2222-4222-8222-222222222222';
const DRAFT = '33333333-3333-4333-8333-333333333333';
const TRASHED = '44444444-4444-4444-8444-444444444444';
const MISSING = '55555555-5555-4555-8555-555555555555';
const ARCHIVED = '66666666-6666-4666-8666-666666666666';

const AT = '2026-12-16T09:00:00.000Z';

const published = (id, extra = {}) => ({
  id, status: 'published', title: `Title ${id}`, body: 'Alpha beta gamma.',
  heroImageUrl: 'https://img.example/h.png', updatedAt: '2026-12-01T10:00:00.000Z', ...extra,
});

const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });
const admin = async () => ({ id: 'u2', name: 'Admin', appRole: 'admin' });
const reader = async () => ({ id: 'u3', name: 'Reader', appRole: 'user' });
const anon = async () => null;

function post(body, extra = {}) {
  return { method: 'POST', headers: {}, body, ...extra };
}

// ── Refusals: nothing is written ────────────────────────────────────────────

test('a GET is refused with 405 and names POST as the allowed method, and writes nothing', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler({ method: 'GET', headers: {} }, res, { store, currentUser: editor });
  assert.equal(out.code, 405);
  assert.equal(out.headers.Allow, 'POST');
  assert.deepEqual(store.writes, []);
});

test('a request with no session is refused with 401 and writes nothing', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A], archived: true }), res, { store, currentUser: anon });
  assert.equal(out.code, 401);
  assert.deepEqual(store.writes, []);
});

test('a signed-in user with the plain user role is refused with 403 and writes nothing', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A], archived: true }), res, { store, currentUser: reader });
  assert.equal(out.code, 403);
  assert.deepEqual(store.writes, []);
});

test('archived that is not a boolean is refused with 400 and writes nothing', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A], archived: 'true' }), res, { store, currentUser: editor });
  assert.equal(out.code, 400);
  assert.deepEqual(store.writes, []);
});

test('an empty ids list is refused with 400 and writes nothing', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [], archived: true }), res, { store, currentUser: editor });
  assert.equal(out.code, 400);
  assert.deepEqual(store.writes, []);
});

test('ids that is not a list is refused with 400 and writes nothing', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: PUB_A, archived: true }), res, { store, currentUser: editor });
  assert.equal(out.code, 400);
  assert.deepEqual(store.writes, []);
});

test('more than 1000 ids is refused with 400 and writes nothing', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: new Array(1001).fill(PUB_A), archived: true }), res, { store, currentUser: editor });
  assert.equal(out.code, 400);
  assert.deepEqual(store.writes, []);
});

test('the id "index" is refused with 400 and nothing under content:index is written', async () => {
  const store = mockStore({ 'content:index': [PUB_A], [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: ['index'], archived: true }), res, { store, currentUser: editor });
  assert.equal(out.code, 400);
  assert.deepEqual(store.writes, []);
});

test('an id that is not a UUID is refused with 400 and writes nothing', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: ['not-a-uuid'], archived: true }), res, { store, currentUser: editor });
  assert.equal(out.code, 400);
  assert.deepEqual(store.writes, []);
});

test('one bad id in the list refuses the whole request, so the valid ids are not written either', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A, 'index'], archived: true }), res, { store, currentUser: editor });
  assert.equal(out.code, 400);
  assert.deepEqual(store.writes, []);
  assert.equal(store.values.get(`content:${PUB_A}`).archived, undefined);
});

// ── Controls: the roles that may archive ────────────────────────────────────

test('control: an admin can archive a published post', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A], archived: true }), res, { store, currentUser: admin });
  assert.equal(out.code, 200);
  assert.equal(store.values.get(`content:${PUB_A}`).archived, true);
});

test('control: a content-role editor can archive a published post', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A], archived: true }), res, { store, currentUser: editor });
  assert.equal(out.code, 200);
  assert.equal(store.values.get(`content:${PUB_A}`).archived, true);
});

// ── Archiving changes only the flag ─────────────────────────────────────────

test('archiving a published post sets archived and archivedAt and nothing else changes', async () => {
  const seed = published(PUB_A);
  const store = mockStore({ [`content:${PUB_A}`]: seed });
  const { res } = mockRes();
  await handler(post({ ids: [PUB_A], archived: true }), res, { store, currentUser: editor });
  const saved = store.values.get(`content:${PUB_A}`);
  assert.equal(saved.archived, true);
  assert.match(saved.archivedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const { archived, archivedAt, auditLog, ...rest } = saved;
  assert.deepEqual(rest, seed, 'status, title, body, hero and updatedAt must be as they were');
});

test('archiving a post that is not published is skipped and the record is not written', async () => {
  const draft = { id: DRAFT, status: 'draft', title: 'Draft', body: 'Body.', updatedAt: '2026-12-01T10:00:00.000Z' };
  const store = mockStore({ [`content:${DRAFT}`]: draft });
  const { res, out } = mockRes();
  await handler(post({ ids: [DRAFT], archived: true }), res, { store, currentUser: editor });
  assert.deepEqual(out.body.skipped, [DRAFT]);
  assert.deepEqual(out.body.changed, []);
  assert.deepEqual(store.writes, []);
  assert.equal(store.values.get(`content:${DRAFT}`).archived, undefined);
});

test('a trashed post cannot be archived: it is skipped', async () => {
  const trashed = { id: TRASHED, status: 'trash', title: 'Gone', body: 'Body.' };
  const store = mockStore({ [`content:${TRASHED}`]: trashed });
  const { res, out } = mockRes();
  await handler(post({ ids: [TRASHED], archived: true }), res, { store, currentUser: editor });
  assert.deepEqual(out.body.skipped, [TRASHED]);
  assert.deepEqual(store.writes, []);
});

test('an id with no record goes to the missing bucket and writes nothing', async () => {
  const store = mockStore({});
  const { res, out } = mockRes();
  await handler(post({ ids: [MISSING], archived: true }), res, { store, currentUser: editor });
  assert.deepEqual(out.body.missing, [MISSING]);
  assert.deepEqual(store.writes, []);
});

test('a post that is already archived goes to the unchanged bucket and is not written again', async () => {
  const store = mockStore({ [`content:${ARCHIVED}`]: published(ARCHIVED, { archived: true, archivedAt: AT }) });
  const { res, out } = mockRes();
  await handler(post({ ids: [ARCHIVED], archived: true }), res, { store, currentUser: editor });
  assert.deepEqual(out.body.unchanged, [ARCHIVED]);
  assert.deepEqual(store.writes, []);
  assert.equal(store.values.get(`content:${ARCHIVED}`).archivedAt, AT);
});

test('a post that is not archived goes to the unchanged bucket when restore is asked for', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A], archived: false }), res, { store, currentUser: editor });
  assert.deepEqual(out.body.unchanged, [PUB_A]);
  assert.deepEqual(store.writes, []);
});

test('a write that fails for one id goes to the failed bucket and the other ids are still archived', async () => {
  const store = mockStore(
    { [`content:${PUB_A}`]: published(PUB_A), [`content:${PUB_B}`]: published(PUB_B) },
    { failSetFor: `content:${PUB_A}` },
  );
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A, PUB_B], archived: true }), res, { store, currentUser: editor });
  assert.equal(out.code, 200);
  assert.deepEqual(out.body.failed, [PUB_A]);
  assert.deepEqual(out.body.changed, [PUB_B]);
  assert.equal(store.values.get(`content:${PUB_B}`).archived, true);
  assert.equal(store.values.get(`content:${PUB_A}`).archived, undefined);
});

test('the response lists every bucket and echoes the requested flag', async () => {
  const store = mockStore({
    [`content:${PUB_A}`]: published(PUB_A),
    [`content:${DRAFT}`]: { id: DRAFT, status: 'draft', title: 'Draft' },
    [`content:${ARCHIVED}`]: published(ARCHIVED, { archived: true, archivedAt: AT }),
  });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A, DRAFT, ARCHIVED, MISSING], archived: true }), res, { store, currentUser: editor });
  assert.deepEqual(out.body, {
    archived: true,
    changed: [PUB_A],
    unchanged: [ARCHIVED],
    skipped: [DRAFT],
    missing: [MISSING],
    failed: [],
  });
});

test('an id sent twice is handled once: one write and one entry in the result', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res, out } = mockRes();
  await handler(post({ ids: [PUB_A, PUB_A], archived: true }), res, { store, currentUser: editor });
  assert.deepEqual(store.writes, [`content:${PUB_A}`]);
  assert.deepEqual(out.body.changed, [PUB_A]);
});

test('an audit entry for the archive names the caller and the time of the change', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res } = mockRes();
  await handler(post({ ids: [PUB_A], archived: true }), res, { store, currentUser: editor });
  const saved = store.values.get(`content:${PUB_A}`);
  const last = saved.auditLog[saved.auditLog.length - 1];
  assert.equal(last.type, 'archive');
  assert.equal(last.actor, 'Editor');
  assert.equal(last.at, saved.archivedAt);
});

test('the actor in the audit entry falls back to the user id when the session has no name', async () => {
  const store = mockStore({ [`content:${PUB_A}`]: published(PUB_A) });
  const { res } = mockRes();
  await handler(post({ ids: [PUB_A], archived: true }), res, { store, currentUser: async () => ({ id: 'u9', appRole: 'admin' }) });
  const saved = store.values.get(`content:${PUB_A}`);
  assert.equal(saved.auditLog[saved.auditLog.length - 1].actor, 'u9');
});

// ── Restore ─────────────────────────────────────────────────────────────────

test('restore clears archived and archivedAt, keeps the rest, and logs an unarchive', async () => {
  const seed = published(ARCHIVED, { archived: true, archivedAt: AT });
  const store = mockStore({ [`content:${ARCHIVED}`]: seed });
  const { res, out } = mockRes();
  await handler(post({ ids: [ARCHIVED], archived: false }), res, { store, currentUser: editor });
  assert.deepEqual(out.body.changed, [ARCHIVED]);
  const saved = store.values.get(`content:${ARCHIVED}`);
  assert.equal(saved.archived, false);
  assert.equal(saved.archivedAt, null);
  assert.equal(saved.status, 'published');
  assert.equal(saved.updatedAt, '2026-12-01T10:00:00.000Z');
  assert.equal(saved.body, 'Alpha beta gamma.');
  const last = saved.auditLog[saved.auditLog.length - 1];
  assert.equal(last.type, 'unarchive');
  assert.equal(last.actor, 'Editor');
});
