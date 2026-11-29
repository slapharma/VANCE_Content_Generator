import assert from 'node:assert/strict';
import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import contentHandler, { buildContentItem, validateContentItem } from './index.js';
import { kv } from '../../lib/kv.js';

test('buildContentItem creates item with correct defaults', () => {
  const item = buildContentItem({ title: 'Test', body: '<p>Hello</p>', category: 'news' });
  assert.equal(item.status, 'draft');
  assert.equal(item.title, 'Test');
  assert.ok(item.id);
  assert.ok(item.createdAt);
  assert.deepEqual(item.approvals, []);
});

test('validateContentItem rejects missing title', () => {
  assert.throws(() => validateContentItem({ body: 'x' }), /title/i);
});

test('validateContentItem allows missing body (body is optional)', () => {
  // body is optional — title-only drafts are valid
  assert.doesNotThrow(() => validateContentItem({ title: 'x' }));
});

// ── POST /api/content: the source packet ────────────────────────────────────
//
// The POST handler writes through the shared kv object, so these tests swap its methods
// for an in-memory fake (the pattern lib/automation/handlers/run.test.js uses) and restore
// them afterwards. Every key written is recorded in `values`.

const REAL_KV = { ...kv };
let values;
let lists;
let packetWritesFail;

const fakeKv = {
  async get(key) {
    return values.has(key) ? JSON.parse(JSON.stringify(values.get(key))) : null;
  },
  async set(key, value) {
    if (packetWritesFail && key.startsWith('factcheck:source:')) throw new Error('KV write refused');
    values.set(key, JSON.parse(JSON.stringify(value)));
    return 'OK';
  },
  async lpush(key, ...items) {
    const list = lists.get(key) ?? [];
    list.unshift(...items);
    lists.set(key, list);
    return list.length;
  },
};

function fakeRes() {
  const res = { statusCode: null, body: undefined };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

async function postContent(body) {
  const res = fakeRes();
  await contentHandler({ method: 'POST', query: {}, body }, res);
  return res;
}

beforeEach(() => {
  values = new Map();
  lists = new Map();
  packetWritesFail = false;
  Object.assign(kv, fakeKv);
});

afterEach(() => {
  Object.assign(kv, REAL_KV);
  mock.restoreAll();
});

describe('POST /api/content with a source packet', () => {
  test('stores the source packet under the id the server made for the item', async () => {
    // Arrange
    const body = { title: 'A trial', body: '<p>Text.</p>', source: { kind: 'text', rawText: 'Source words.' } };

    // Act
    const res = await postContent(body);

    // Assert
    assert.equal(res.statusCode, 201);
    const packet = values.get(`factcheck:source:${res.body.id}`);
    assert.equal(packet.kind, 'text');
    assert.equal(packet.rawText, 'Source words.');
  });

  test('keeps the source out of the stored item and out of the response', async () => {
    // Arrange
    const body = { title: 'A trial', source: { kind: 'text', rawText: 'Source words.' } };

    // Act
    const res = await postContent(body);

    // Assert
    assert.equal('source' in res.body, false);
    assert.equal('source' in values.get(`content:${res.body.id}`), false);
  });

  test('saves a none packet with reason not_supplied when the body has no source', async () => {
    // Arrange
    const body = { title: 'A trial' };

    // Act
    const res = await postContent(body);

    // Assert
    assert.equal(res.statusCode, 201);
    const packet = values.get(`factcheck:source:${res.body.id}`);
    assert.equal(packet.kind, 'none');
    assert.equal(packet.reason, 'not_supplied');
  });

  test('ignores source.id, source.contentId and body.id when choosing the packet key', async () => {
    // Arrange
    const body = { title: 'A trial', id: 'attacker', source: { kind: 'text', rawText: 'x', id: 'attacker', contentId: 'attacker' } };

    // Act
    const res = await postContent(body);

    // Assert
    assert.notEqual(res.body.id, 'attacker');
    assert.equal(values.has('factcheck:source:attacker'), false);
    assert.equal(values.has(`factcheck:source:${res.body.id}`), true);
    assert.equal('contentId' in values.get(`factcheck:source:${res.body.id}`), false);
  });

  test('still returns 201 with the item when the packet save throws', async () => {
    // Arrange
    packetWritesFail = true;
    mock.method(console, 'warn', () => {});
    const body = { title: 'A trial', source: { kind: 'text', rawText: 'x' } };

    // Act
    const res = await postContent(body);

    // Assert
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.title, 'A trial');
    assert.equal(values.get(`content:${res.body.id}`).title, 'A trial');
  });

  test('replaces an array source with a none packet and never stores the array', async () => {
    // Arrange
    const body = { title: 'A trial', source: ['evil', 'payload'] };

    // Act
    const res = await postContent(body);

    // Assert
    const packet = values.get(`factcheck:source:${res.body.id}`);
    assert.equal(packet.kind, 'none');
    assert.equal(packet.reason, 'not_supplied');
    assert.equal('0' in packet, false);
  });

  test('replaces a string source with a none packet that holds no text', async () => {
    // Arrange
    const body = { title: 'A trial', source: 'pasted text as a string' };

    // Act
    const res = await postContent(body);

    // Assert
    const packet = values.get(`factcheck:source:${res.body.id}`);
    assert.equal(packet.kind, 'none');
    assert.equal(packet.rawText, null);
  });

  test('caps a source rawText of 400000 characters at 300000 when it is stored', async () => {
    // Arrange
    const body = { title: 'A trial', source: { kind: 'text', rawText: 'a'.repeat(400000) } };

    // Act
    const res = await postContent(body);

    // Assert
    assert.equal(values.get(`factcheck:source:${res.body.id}`).rawText.length, 300000);
  });
});
