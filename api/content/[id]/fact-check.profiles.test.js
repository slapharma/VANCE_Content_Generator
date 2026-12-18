import assert from 'node:assert/strict';
import { describe, it, afterEach, mock } from 'node:test';
import { handler } from './fact-check.js';
import { memoryKv, fakeRes } from '../../../lib/factcheck/fixtures/enforce-helpers.js';

// A failed read of the source packet must never turn into a pass for a light or standard item.
// The packet may exist. Only the read failed. The report must be blocked.

const ITEM = {
  id: 'c1', status: 'in_review', title: 'Living with colitis',
  body: 'Sleep and diet matter for people with colitis.',
  category: 'ibd-living', model: 'test/model-a', heroImageUrl: null, excerpt: 'x',
};
const editor = async () => ({ id: 'u1', name: 'Editor', appRole: 'content' });

afterEach(() => mock.restoreAll());

async function post({ category, packetReadThrows }) {
  const store = memoryKv({ 'content:c1': { ...ITEM, category } }, { mode: 'shadow' });
  if (packetReadThrows) {
    const realGet = store.get.bind(store);
    store.get = async (key, ...rest) => {
      if (String(key).startsWith('factcheck:source:')) throw new Error('kv read failed');
      return realGet(key, ...rest);
    };
  }
  const calls = [];
  const verify = async (prompt) => { calls.push(prompt); return 'not json'; };
  const res = fakeRes();
  mock.method(console, 'log', () => {});
  mock.method(console, 'warn', () => {});
  await handler(
    { method: 'POST', query: { id: 'c1' }, headers: {}, body: { force: true } },
    res,
    { store, currentUser: editor, fetchFn: async () => { throw new Error('no network'); }, verify, visionVerify: verify },
  );
  return { out: res.out, saved: store.values.get('content:c1'), calls };
}

describe('packet read failure on the fact-check endpoint', () => {
  for (const category of ['ibd-living', 'infographics', 'industry-news', 'op-eds']) {
    it(`${category}: the packet read throws, the saved report is blocked and no model is called`, async () => {
      const r = await post({ category, packetReadThrows: true });
      assert.equal(r.saved.factCheck.verdict, 'blocked');
      assert.equal(r.saved.factCheck.reason, 'not_checked');
      assert.equal(r.calls.length, 0);
    });
  }
  it('control: no packet in the store (no read error) passes for a light item, by design', async () => {
    const r = await post({ category: 'ibd-living', packetReadThrows: false });
    assert.equal(r.saved.factCheck.verdict, 'pass');
  });
  it('strict: the packet read throws, blocked', async () => {
    const r = await post({ category: 'clinical-reviews', packetReadThrows: true });
    assert.equal(r.saved.factCheck.verdict, 'blocked');
  });
});
