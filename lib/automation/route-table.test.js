import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { kv } from '../kv.js';
import { fakeRes } from '../factcheck/fixtures/enforce-helpers.js';
import { policyFor, routeTable } from './routes.js';

const catchAllUrl = new URL('../../api/automation/[...slug].js', import.meta.url);
const denied = { error: 'Not authenticated' };
const ruleMethods = ['GET', 'POST', 'PATCH', 'DELETE'];
const jobMethods = [...ruleMethods, 'PUT', 'TRACE'];
const routes = [
  ['rules', ruleMethods, 'session'],
  ['rules/rule_1', ruleMethods, 'session'],
  ['jobs', jobMethods, 'session'],
  ['jobs/job_1', jobMethods, 'session'],
  ['sources-list', ['POST'], 'session'],
  ['bibliography', ['GET', 'POST'], 'session'],
  ['bibliography/search', ['POST'], 'session'],
  ['bibliography/verify', ['POST'], 'session'],
  ['bibliography/bib_1', ['GET', 'PATCH', 'DELETE'], 'session'],
  ['bibliography/bib_1/papers', ['POST'], 'session'],
  ['bibliography/bib_1/papers/paper_1', ['PATCH', 'DELETE'], 'session'],
  ['telegram-test', ['POST'], 'session'],
  ['auth/status', ['GET'], 'session'],
  ['auth/config', ['POST'], 'admin'],
  ['auth/google', ['GET', 'DELETE'], 'admin'],
  ['auth/google/callback', ['GET'], 'admin'],
  ['auth/dropbox', ['GET', 'DELETE'], 'admin'],
  ['auth/dropbox/callback', ['GET'], 'admin'],
  ['auth/other', ['GET', 'POST', 'DELETE'], 'admin'],
  ['run', ['GET'], 'cron'],
  ['run', ['POST'], 'session'],
  ['logs', ['GET'], 'public'],
  ['logs', ['POST'], 'session'],
  ['logs', ['DELETE'], 'admin'],
  ['approve', ['GET', 'POST'], 'public'],
  ['telegram', ['POST'], 'webhook'],
];

function setEnv(t, env) {
  const previousEnv = process.env;
  process.env = env;
  t.after(() => { process.env = previousEnv; });
}

test('policyFor assigns the requested policies', () => {
  for (const [path, methods, policy] of routes) {
    for (const method of methods) assert.equal(policyFor(path.split('/'), method), policy, `${method} ${path}`);
    for (const method of ['OPTIONS', 'HEAD']) assert.equal(policyFor(path.split('/'), method), undefined);
  }
});

test('unlisted paths and methods have no policy', () => {
  for (const [path, method] of [
    ['missing', 'GET'], ['constructor', 'GET'], ['run/extra', 'GET'], ['rules', 'PUT'],
    ['auth/status', 'POST'], ['telegram', 'GET'], ['logs', 'PATCH'], ['logs', 'toString'],
  ]) {
    assert.equal(policyFor(path.split('/'), method), undefined, `${method} ${path}`);
  }
});

test('every dispatched first segment has a route table entry', () => {
  const source = readFileSync(catchAllUrl, 'utf8');
  const slugs = new Set([...source.matchAll(/\bfirst\s*===\s*['"]([^'"]+)['"]/g)].map(match => match[1]));
  assert.ok(slugs.has('run'), 'the scan must find a known route');
  assert.deepEqual([...slugs].filter(slug => !Object.hasOwn(routeTable, slug)), []);
});

test('catch-all denies protected routes before dispatch', async t => {
  const { default: handler } = await import(catchAllUrl);
  setEnv(t, { CRON_SECRET: 'fixture' });
  for (const [path, methods, policy] of routes) {
    if (policy === 'public' || policy === 'webhook') continue;
    for (const method of methods) {
      const res = fakeRes();
      res.headersSent = true;
      const query = { '...slug': path };
      let methodReads = 0;
      const req = {
        get method() {
          assert.equal(++methodReads, 1, `${method} ${path} entered a handler`);
          return method;
        },
        query,
        headers: { authorization: 'Bearer wrongxx' },
      };
      await handler(req, res);
      assert.equal(methodReads, 1);
      assert.deepEqual(query, { '...slug': path }, `${method} ${path} changed the query`);
      assert.equal(res.out.code, 401, `${method} ${path}`);
      assert.deepEqual(res.out.body, denied, `${method} ${path}`);
    }
  }
});

test('catch-all returns the same denial for an unknown slug or method', async () => {
  const { default: handler } = await import(catchAllUrl);
  for (const [slug, method] of [['missing', 'GET'], [['logs'], 'PATCH'], ['logs', 'HEAD']]) {
    const res = fakeRes();
    await handler({ method, query: { slug }, headers: {} }, res);
    assert.equal(res.out.code, 401);
    assert.deepEqual(res.out.body, denied);
  }
});

test('catch-all dispatches public logs GET without a session', async t => {
  const { default: handler } = await import(catchAllUrl);
  const readLogs = t.mock.method(kv, 'lrange', async () => []);
  const res = fakeRes();
  await handler({ method: 'GET', query: { slug: ['logs'] }, headers: {} }, res);
  assert.equal(res.out.code, 200);
  assert.deepEqual(res.out.body, []);
  assert.deepEqual(readLogs.mock.calls.map(call => call.arguments), [['automation:logs:index', 0, 99]]);
});

test('logs POST and DELETE are refused at the gate with no session', async () => {
  const { default: handler } = await import(catchAllUrl);
  for (const method of ['POST', 'DELETE']) {
    const res = fakeRes();
    await handler({ method, query: { slug: 'logs' }, headers: {} }, res);
    assert.equal(res.out.code, 401);
    assert.deepEqual(res.out.body, denied);
  }
});

test('Telegram webhook fails closed when its secret is absent or empty', async t => {
  const { default: handler } = await import(catchAllUrl);
  setEnv(t, {});
  for (const headers of [{}, { 'x-telegram-bot-api-secret-token': '' }]) {
    const res = fakeRes();
    await handler({ method: 'POST', query: { slug: 'telegram' }, headers, body: {} }, res);
    assert.equal(res.out.code, 401);
    assert.deepEqual(res.out.body, { error: 'Unauthorized' });
    process.env.TELEGRAM_WEBHOOK_SECRET = '';
  }
});

test('approval GET and POST fail closed when JWT_SECRET is missing', async t => {
  const { default: handler } = await import(catchAllUrl);
  setEnv(t, {});
  for (const method of ['GET', 'POST']) {
    const res = fakeRes();
    await handler({ method, query: { slug: 'approve', token: 'fixture' }, headers: {} }, res);
    assert.equal(res.out.code, 500);
    assert.deepEqual(res.out.body, { error: 'Approval unavailable' });
  }
});

test('approval JSON POST requires either a dashboard session or the timeout credential', async t => {
  const { default: handler } = await import(catchAllUrl);
  setEnv(t, { JWT_SECRET: 'test-approval-secret', CRON_SECRET: 'fixture' });
  const lookup = t.mock.method(kv, 'get', async () => null);
  for (const channel of ['manual', 'timeout', 'telegram']) {
    const res = fakeRes();
    await handler({
      method: 'POST', query: { slug: 'approve' }, headers: {}, body: { jobId: 'job_1', action: 'approve', channel },
    }, res);
    assert.equal(res.out.code, 401, channel);
    assert.deepEqual(res.out.body, denied);
  }
  assert.equal(lookup.mock.callCount(), 0);
});
