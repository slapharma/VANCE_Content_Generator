import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';

process.env.JWT_SECRET = 'test-secret-32-chars-minimum-length!!';
const { default: handler } = await import('./apply-revision.js');
const { kv } = await import('../../../lib/kv.js');
const { signSession } = await import('../../../lib/auth.js');
const { memoryKv, installKv, fakeRes } = await import('../../../lib/factcheck/fixtures/enforce-helpers.js');

// An archived post is hidden on the Pipeline board. A revision moves it back to draft, so the
// archive flag must go, or it would be hidden again as soon as it is published.

let restore;
afterEach(() => restore?.());

async function apply(item) {
  const users = [{ id: 'u1', name: 'Editor', email: 'editor@example.com', appRole: 'content' }];
  const store = memoryKv({ 'content:c1': item, users }, { mode: 'off' });
  restore = installKv(kv, store);
  const res = fakeRes();
  const cookie = `vance_session=${await signSession('u1')}`;
  await handler({
    method: 'POST', query: { id: 'c1' }, headers: { cookie },
    body: { body: 'New text.', newBody: 'New text.', title: 'New title', newTitle: 'New title' },
  }, res);
  return { out: res.out, saved: store.values.get('content:c1') };
}

test('a revision of an archived post makes a draft that is not archived', async () => {
  const { out, saved } = await apply({
    id: 'c1', status: 'published', title: 'Old', body: 'Old text.', archived: true, archivedAt: '2026-12-16T10:00:00.000Z',
  });
  assert.ok(!out.code || out.code === 200, JSON.stringify(out.body));
  assert.equal(saved.status, 'draft');
  assert.equal(saved.archived, false);
  assert.equal(saved.archivedAt, null);
});
