import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authorize } from './guard.js';

const denied = { ok: false, status: 401, error: 'Not authenticated' };
const allowed = { ok: true };
const withRole = appRole => ({ currentUser: () => appRole ? { appRole } : null });

test('session and admin require a signed-in user', async () => {
  assert.deepEqual(await authorize({}, 'session', withRole()), denied);
  assert.deepEqual(await authorize({}, 'admin', withRole()), denied);
});

test('session allows content and admin and rejects the user role', async () => {
  assert.deepEqual(await authorize({}, 'session', withRole('user')), {
    ok: false, status: 403, error: 'Requires role: admin or content',
  });
  assert.deepEqual(await authorize({}, 'session', withRole('content')), allowed);
  assert.deepEqual(await authorize({}, 'session', withRole('admin')), allowed);
});

test('admin requires the admin role', async () => {
  assert.deepEqual(await authorize({}, 'admin', withRole('content')), {
    ok: false, status: 403, error: 'Requires role: admin',
  });
  assert.deepEqual(await authorize({}, 'admin', withRole('admin')), allowed);
});

test('public and webhook pass without a session lookup, and unlisted policies deny', async () => {
  const deps = { currentUser: () => assert.fail('Unexpected session lookup') };
  assert.deepEqual(await authorize({}, 'public', deps), allowed);
  assert.deepEqual(await authorize({}, 'webhook', deps), allowed);
  assert.deepEqual(await authorize({}, undefined, deps), denied);
  assert.deepEqual(await authorize({}, 'unknown', deps), denied);
});

test('cron accepts only the configured Bearer credential', async () => {
  const deps = { env: { CRON_SECRET: 'fixture' } };
  assert.deepEqual(await authorize({ headers: { authorization: 'Bearer fixture' } }, 'cron', deps), allowed);
  assert.deepEqual(await authorize({ headers: { authorization: 'Bearer wrongxx' } }, 'cron', deps), denied);
  assert.deepEqual(await authorize({ headers: { authorization: 'Bearer wrong' } }, 'cron', deps), denied);
  assert.deepEqual(await authorize({ headers: {} }, 'cron', deps), denied);
  assert.deepEqual(await authorize({ headers: { 'x-vercel-cron': '1' } }, 'cron', deps), denied);
});

test('cron rejects absent and empty configuration', async () => {
  assert.deepEqual(await authorize({ headers: { authorization: 'Bearer undefined' } }, 'cron', { env: {} }), denied);
  assert.deepEqual(await authorize({ headers: { authorization: 'Bearer ' } }, 'cron', { env: { CRON_SECRET: '' } }), denied);
});
