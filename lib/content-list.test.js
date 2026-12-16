// lib/content-list.js: the light copies behind the list screens. The store is in memory. Like the
// real wrapper in lib/kv.js, a write of content:<id> raises content-rev:<id> (the rule the light
// copies depend on). The race tests run a write from inside the store, at the exact step they
// need: the hooks fire once, on the first matching call.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readContentList, toListItem } from './content-list.js';
import { contentIdOf, revKey, lightKey, contentKey } from './content-keys.js';
import { checkedItem } from './factcheck/fixtures/enforce-helpers.js';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/**
 * An in-memory store with the methods content-list.js uses. `beforeGet`, `beforeSet` and
 * `beforeMget` are optional async functions called with the key before that call runs. Each
 * one is cleared after it has run once, so a hook fires at one step only.
 */
function memoryStore(seed = {}) {
  const values = new Map(Object.entries(seed).map(([k, v]) => [k, clone(v)]));
  const calls = [];
  const hooks = {};
  const store = {
    calls,
    values,
    hooks,
    async lrange(key, start, stop) {
      calls.push(['lrange', key]);
      const list = values.get(key) ?? [];
      return stop === -1 ? list.slice(start) : list.slice(start, stop + 1);
    },
    async get(key) {
      calls.push(['get', key]);
      if (hooks.beforeGet) { const hook = hooks.beforeGet; hooks.beforeGet = null; await hook(key); }
      return clone(values.get(key) ?? null);
    },
    async mget(...keys) {
      calls.push(['mget', ...keys]);
      if (hooks.beforeMget) { const hook = hooks.beforeMget; hooks.beforeMget = null; await hook(keys); }
      return keys.map((k) => clone(values.get(k) ?? null));
    },
    async del(key) {
      calls.push(['del', key]);
      // Same rule as lib/kv.js: deleting a record also raises its counter and removes its light copy.
      const id = contentIdOf(key);
      values.delete(key);
      if (id) { values.set(revKey(id), (values.get(revKey(id)) ?? 0) + 1); values.delete(lightKey(id)); }
      return 1;
    },
    async set(key, value) {
      calls.push(['set', key]);
      if (hooks.beforeSet) { const hook = hooks.beforeSet; hooks.beforeSet = null; await hook(key); }
      values.set(key, clone(value));
      // Same rule as lib/kv.js: a write of a full record raises its counter.
      const id = contentIdOf(key);
      if (id) values.set(revKey(id), (values.get(revKey(id)) ?? 0) + 1);
      return 'OK';
    },
  };
  return store;
}

/** Store the full record and the index the way the app does. */
function seedItems(items) {
  const store = memoryStore();
  store.values.set('content:index', items.map((i) => i.id));
  for (const item of items) {
    store.values.set(contentKey(item.id), clone(item));
    store.values.set(revKey(item.id), 1);
  }
  return store;
}

const ITEM = {
  id: 'c1',
  title: 'Calprotectin in colitis',
  status: 'published',
  category: 'clinical-reviews',
  body: 'Alpha beta gamma.',
  excerpt: 'Short.',
  heroImageUrl: 'https://img.example/h.png',
  versions: [{ body: 'old' }],
  auditLog: [{ type: 'create' }],
  factCheckHistory: [{ verdict: 'pass' }],
  updatedAt: '2026-12-01T10:00:00.000Z',
};

// ── The light copies ────────────────────────────────────────────────────────

test('the first read returns each item in its light form', async () => {
  const store = seedItems([ITEM]);
  const [item] = await readContentList(store);
  assert.equal(item.id, 'c1');
  assert.equal(item.title, 'Calprotectin in colitis');
  assert.equal(item.body, undefined);
  assert.equal(item.wordCount, 3);
});

test('the first read saves a light copy tagged with the current counter', async () => {
  const store = seedItems([ITEM]);
  await readContentList(store);
  assert.deepEqual(store.values.get(lightKey('c1')).rev, 1);
  assert.equal(store.values.get(lightKey('c1')).item.id, 'c1');
  assert.equal(store.values.get(lightKey('c1')).item.body, undefined);
});

test('the second read is served from the light copy: no full record is read', async () => {
  const store = seedItems([ITEM]);
  const first = await readContentList(store);
  store.calls.length = 0;
  const second = await readContentList(store);
  assert.equal(second[0].id, first[0].id);
  assert.equal(second[0].title, 'Calprotectin in colitis');
  assert.equal(second[0].wordCount, 3);
  assert.equal(store.calls.some(([op, key]) => op === 'get' && key === 'content:c1'), false,
    'a current light copy must not cause a read of content:c1');
});

test('a changed record is rebuilt and the other records stay on their light copies', async () => {
  const store = seedItems([ITEM, { ...ITEM, id: 'c2', title: 'Second' }]);
  await readContentList(store);
  store.calls.length = 0;
  await store.set(contentKey('c2'), { ...ITEM, id: 'c2', title: 'Second, edited' });
  store.calls.length = 0;
  const list = await readContentList(store);
  assert.equal(list.find((i) => i.id === 'c2').title, 'Second, edited');
  assert.equal(list.find((i) => i.id === 'c1').title, 'Calprotectin in colitis');
  assert.equal(store.calls.some(([op, key]) => op === 'get' && key === 'content:c1'), false,
    'the unchanged record must not be read again');
  assert.equal(store.calls.filter(([op, key]) => op === 'get' && key === 'content:c2').length, 1);
});

test('a write that lands during the full read is seen by the next read', async () => {
  const store = seedItems([ITEM]);
  await readContentList(store);
  // Make the light copy stale, so the next read has to read the full record.
  await store.set(contentKey('c1'), { ...ITEM, title: 'Written before the read' });
  // A second write lands after the counter is read and before the full record is returned.
  store.hooks.beforeGet = () => store.set(contentKey('c1'), { ...ITEM, title: 'Written during the read' });
  await readContentList(store);
  const next = await readContentList(store);
  assert.equal(next[0].title, 'Written during the read');
});

test('a write that lands after the full read but before the light copy is saved is not served as current', async () => {
  const store = seedItems([ITEM]);
  // The light copy is saved with the OLD counter and the OLD record: the write comes in between.
  store.hooks.beforeSet = (key) => key === lightKey('c1')
    ? store.set(contentKey('c1'), { ...ITEM, title: 'Written after the read' })
    : undefined;
  await readContentList(store);
  const next = await readContentList(store);
  assert.equal(next[0].title, 'Written after the read');
  assert.equal(next[0].body, undefined);
});

test('a slow read that saves an old light copy after a newer one does not leave the old copy in use', async () => {
  const store = seedItems([ITEM]);
  // While read A holds the old record, a write lands and read B saves the new light copy.
  // Read A then saves its older copy over it. The next read must still show the new title.
  store.hooks.beforeSet = async (key) => {
    if (key !== lightKey('c1')) return;
    await store.set(contentKey('c1'), { ...ITEM, title: 'Newest' });
    await readContentList(store);
  };
  await readContentList(store);
  const next = await readContentList(store);
  assert.equal(next[0].title, 'Newest');
});

// Read A holds the old record. Before A saves its light copy, the record is deleted and written again
// with the same id. A delete raises the counter (lib/kv.js), so A's copy has an old rev.
test('a light copy saved after its record was deleted and written again is not served', async () => {
  const store = seedItems([ITEM]);
  store.values.delete(lightKey('c1'));
  store.hooks.beforeSet = async (key) => {
    if (key !== lightKey('c1')) return;
    await store.del(contentKey('c1'));
    await store.set(contentKey('c1'), { ...ITEM, title: 'Recreated under the same id' });
  };
  await readContentList(store);
  const next = await readContentList(store);
  assert.equal(next[0].title, 'Recreated under the same id');
});

test('a record that is missing from the store is dropped from the list', async () => {
  const store = seedItems([ITEM, { ...ITEM, id: 'c3', title: 'Third' }]);
  store.values.set('content:index', ['c1', 'gone', 'c3']);
  const list = await readContentList(store);
  assert.deepEqual(list.map((i) => i.id), ['c1', 'c3']);
});

test('list order follows content:index across more than 100 ids', async () => {
  const ids = Array.from({ length: 250 }, (_, n) => `id-${String(n).padStart(3, '0')}`);
  const items = ids.map((id) => ({ ...ITEM, id, title: `Title ${id}` }));
  const store = seedItems(items);
  store.values.set('content:index', [...ids].reverse());
  const list = await readContentList(store);
  assert.deepEqual(list.map((i) => i.id), [...ids].reverse());
  assert.equal(list[0].title, 'Title id-249');
  assert.equal(list[249].title, 'Title id-000');
});

test('the list is still returned when the light copies cannot be read', async () => {
  const store = seedItems([ITEM]);
  store.mget = async () => { throw new Error('KV read failed'); };
  const list = await readContentList(store);
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Calprotectin in colitis');
  assert.equal(list[0].wordCount, 3);
});

test('a light copy is saved with an expiry of 3 to 7 days', async () => {
  const store = seedItems([ITEM]);
  store.values.delete(lightKey('c1'));
  const realSet = store.set;
  const options = [];
  store.set = async (key, value, opts) => { if (key === lightKey('c1')) options.push(opts); return realSet(key, value); };
  await readContentList(store);
  assert.equal(options.length, 1);
  assert.ok(options[0].ex >= 3 * 86400 && options[0].ex <= 7 * 86400, `expiry was ${options[0].ex}`);
});

test('at most 25 full records are read at the same time', async () => {
  const ids = Array.from({ length: 130 }, (_, n) => `id-${n}`);
  const store = seedItems(ids.map((id) => ({ ...ITEM, id })));
  ids.forEach((id) => store.values.delete(lightKey(id)));
  const realGet = store.get;
  let now = 0, most = 0, total = 0;
  store.get = async (key) => {
    now += 1; total += 1; most = Math.max(most, now);
    await new Promise((r) => setImmediate(r));
    const v = await realGet(key);
    now -= 1;
    return v;
  };
  assert.equal((await readContentList(store)).length, 130);
  assert.equal(total, 130);
  assert.equal(most, 25);
});

test('no light copy is saved when the light copies cannot be read', async () => {
  const store = seedItems([ITEM]);
  store.mget = async () => { throw new Error('KV read failed'); };
  await readContentList(store);
  assert.equal(store.values.has(lightKey('c1')), false);
});

test('the list is still returned when a light copy cannot be saved', async () => {
  const store = seedItems([ITEM]);
  store.hooks.beforeSet = async () => { throw new Error('KV write failed'); };
  const list = await readContentList(store);
  assert.deepEqual(list.map((i) => i.id), ['c1']);
  assert.equal(list[0].title, 'Calprotectin in colitis');
});

test('a list item carries the fact-check summary with stale false for a current passing report', async () => {
  const item = checkedItem({ ...ITEM, heroImageUrl: null });
  const store = seedItems([item]);
  const [listed] = await readContentList(store);
  assert.equal(listed.factCheck.verdict, 'pass');
  assert.equal(listed.factCheck.stale, false);
  assert.equal('checks' in listed.factCheck, false);
});

test('a list item shows stale true when the body changed after a passing check', async () => {
  const item = { ...checkedItem({ ...ITEM, heroImageUrl: null }), body: 'Changed after the check.' };
  const store = seedItems([item]);
  const [listed] = await readContentList(store);
  assert.equal(listed.factCheck.verdict, 'pass');
  assert.equal(listed.factCheck.stale, true);
});

// ── toListItem: the field rules ─────────────────────────────────────────────

test('toListItem drops body, versions, auditLog and factCheckHistory', () => {
  const light = toListItem(ITEM);
  assert.equal(light.body, undefined);
  assert.equal(light.versions, undefined);
  assert.equal(light.auditLog, undefined);
  assert.equal(light.factCheckHistory, undefined);
});

test('toListItem keeps the other fields as stored', () => {
  const light = toListItem(ITEM);
  assert.equal(light.id, 'c1');
  assert.equal(light.status, 'published');
  assert.equal(light.title, 'Calprotectin in colitis');
  assert.equal(light.category, 'clinical-reviews');
  assert.equal(light.excerpt, 'Short.');
  assert.equal(light.updatedAt, '2026-12-01T10:00:00.000Z');
});

test('toListItem adds the word count of the body', () => {
  assert.equal(toListItem(ITEM).wordCount, 3);
  assert.equal(toListItem({ ...ITEM, body: '' }).wordCount, 0);
  assert.equal(toListItem({ ...ITEM, body: undefined }).wordCount, 0);
});

test('toListItem replaces a data: hero with null', () => {
  const light = toListItem({ ...ITEM, heroImageUrl: 'data:image/png;base64,AAAA' });
  assert.equal(light.heroImageUrl, null);
});

test('toListItem keeps an https hero address for the thumbnails', () => {
  assert.equal(toListItem(ITEM).heroImageUrl, 'https://img.example/h.png');
});

test('toListItem gives null for an item with no hero', () => {
  assert.equal(toListItem({ ...ITEM, heroImageUrl: undefined }).heroImageUrl, null);
  assert.equal(toListItem({ ...ITEM, heroImageUrl: '' }).heroImageUrl, null);
});

test('toListItem does not change the record it is given', () => {
  const before = clone(ITEM);
  toListItem(ITEM);
  assert.deepEqual(ITEM, before);
});
