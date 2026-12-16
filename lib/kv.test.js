// lib/kv.js against a fake Upstash REST server. Nothing here reaches a real host: the server
// listens on 127.0.0.1 with port 0.
//
// The wrapper reads KV_PREFIX when it is imported and KV_REST_API_URL on first use, so the
// environment is set before kv.js is imported. kv.js is imported dynamically for that reason.
// The prefix is 'vance' for the whole file.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.KV_PREFIX = 'vance';
process.env.KV_REST_API_TOKEN = 'test-token';

let server;
let kv;

// What the fake has received, in order. `path` is the request path, `base64` is true when the
// client asked for base64 replies, `body` is the parsed command or command list.
const requests = [];
// Stored values, as the fake keeps them (strings, plus the counters as strings).
const data = new Map();
// When set to a command name, that command inside a transaction returns an error reply.
let failCommand = null;

function encodeReply(value, base64) {
  if (!base64) return value;
  if (typeof value === 'string') return value === 'OK' ? value : Buffer.from(value, 'utf8').toString('base64');
  if (Array.isArray(value)) return value.map((v) => encodeReply(v, true));
  return value;
}

function runCommand(cmd) {
  const [name, ...args] = cmd;
  const op = String(name).toLowerCase();
  if (op === 'set') {
    const [key, value, ...opts] = args;
    const lower = opts.map((o) => String(o).toLowerCase());
    if (lower.includes('nx') && data.has(key)) return null;
    data.set(key, value);
    return 'OK';
  }
  if (op === 'get') return data.has(args[0]) ? data.get(args[0]) : null;
  if (op === 'mget') return args.map((k) => (data.has(k) ? data.get(k) : null));
  if (op === 'incr') {
    const next = Number(data.get(args[0]) ?? 0) + 1;
    data.set(args[0], String(next));
    return next;
  }
  if (op === 'del') {
    let count = 0;
    for (const k of args) if (data.delete(k)) count += 1;
    return count;
  }
  throw new Error(`fake upstash has no command ${name}`);
}

function reply(path, commands, base64) {
  if (path === '/') return { result: encodeReply(runCommand(commands), base64) };
  return commands.map((cmd) => {
    if (failCommand && String(cmd[0]).toLowerCase() === failCommand) {
      return { error: 'ERR injected failure' };
    }
    return { result: encodeReply(runCommand(cmd), base64) };
  });
}

beforeEach(() => {
  requests.length = 0;
  data.clear();
  failCommand = null;
});

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      const base64 = req.headers['upstash-encoding'] === 'base64';
      requests.push({ path: req.url, base64, body });
      const payload = reply(req.url, body, base64);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.KV_REST_API_URL = `http://127.0.0.1:${server.address().port}`;
  ({ kv } = await import('./kv.js'));
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

test('a content write is one transaction that sets the record and raises its counter', async () => {
  const item = { id: 'c1', title: 'One' };
  const result = await kv.set('content:c1', item);
  assert.equal(result, 'OK');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/multi-exec');
  assert.deepEqual(requests[0].body, [
    ['set', 'vance:content:c1', JSON.stringify(item)],
    ['incr', 'vance:content-rev:c1'],
  ]);
  assert.equal(data.get('vance:content-rev:c1'), '1');
});

test('each content write raises the counter by one', async () => {
  await kv.set('content:c1', { id: 'c1', title: 'One' });
  await kv.set('content:c1', { id: 'c1', title: 'Two' });
  assert.equal(data.get('vance:content-rev:c1'), '2');
  assert.deepEqual(await kv.get('content:c1'), { id: 'c1', title: 'Two' });
});

test('set options (nx) are passed on inside the content transaction', async () => {
  await kv.set('content:c1', { id: 'c1', title: 'One' });
  const second = await kv.set('content:c1', { id: 'c1', title: 'Two' }, { nx: true, ex: 60 });
  assert.equal(second, null, 'nx must refuse a write to a key that exists');
  assert.deepEqual(requests[1].body[0].slice(0, 2), ['set', 'vance:content:c1']);
  assert.ok(requests[1].body[0].includes('nx'), 'the nx option must reach the server');
  assert.ok(requests[1].body[0].includes('ex'), 'the ex option must reach the server');
  assert.deepEqual(await kv.get('content:c1'), { id: 'c1', title: 'One' });
});

test('del of a content record removes the record and its light copy and raises its counter, in one transaction', async () => {
  data.set('vance:content:c1', JSON.stringify({ id: 'c1' }));
  data.set('vance:content-rev:c1', '4');
  data.set('vance:content-light:v1:c1', JSON.stringify({ rev: 4, item: { id: 'c1' } }));
  const removed = await kv.del('content:c1');
  assert.equal(removed, 1, 'the first count is the number of records removed');
  assert.deepEqual(requests.map((r) => r.path), ['/multi-exec']);
  assert.deepEqual(requests[0].body, [
    ['del', 'vance:content:c1'],
    ['incr', 'vance:content-rev:c1'],
    ['del', 'vance:content-light:v1:c1'],
  ]);
  assert.deepEqual([...data.keys()], ['vance:content-rev:c1']);
  assert.equal(Number(data.get('vance:content-rev:c1')), 5, 'the counter never starts again');
});

test('del of a content id with no record returns 0', async () => {
  data.set('vance:content-rev:c9', '2');
  const removed = await kv.del('content:c9');
  assert.equal(removed, 0);
});

test('a write to content:index is one plain command and raises no counter', async () => {
  await kv.set('content:index', ['c1', 'c2']);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/');
  assert.equal(requests[0].body[0], 'set');
  assert.equal(requests[0].body[1], 'vance:content:index');
  assert.deepEqual([...data.keys()], ['vance:content:index']);
});

test('del of content:index is one plain command and touches no counter', async () => {
  data.set('vance:content:index', '["c1"]');
  data.set('vance:content-rev:index', '3');
  const removed = await kv.del('content:index');
  assert.equal(removed, 1);
  assert.deepEqual(requests.map((r) => r.path), ['/']);
  assert.deepEqual(requests[0].body, ['del', 'vance:content:index']);
  assert.deepEqual([...data.keys()], ['vance:content-rev:index']);
});

test('a write to an unrelated key is one plain command and raises no counter', async () => {
  const result = await kv.set('settings:theme', 'dark');
  assert.equal(result, 'OK');
  assert.deepEqual(requests.map((r) => r.path), ['/']);
  assert.deepEqual(requests[0].body, ['set', 'vance:settings:theme', 'dark']);
  assert.deepEqual([...data.keys()], ['vance:settings:theme']);
});

test('a content write stores every key under the prefix and nothing without it', async () => {
  await kv.set('content:c1', { id: 'c1' });
  assert.deepEqual([...data.keys()].sort(), ['vance:content-rev:c1', 'vance:content:c1']);
});

test('reads and bulk reads of content keys use the prefixed keys', async () => {
  data.set('vance:content:c1', JSON.stringify({ id: 'c1', title: 'One' }));
  const one = await kv.get('content:c1');
  const many = await kv.mget('content:c1', 'content:c2');
  assert.deepEqual(requests[0].body, ['get', 'vance:content:c1']);
  assert.deepEqual(requests[1].body, ['mget', 'vance:content:c1', 'vance:content:c2']);
  assert.deepEqual(one, { id: 'c1', title: 'One' });
  assert.deepEqual(many, [{ id: 'c1', title: 'One' }, null]);
});

test('a failing command inside the content transaction makes the write reject', async () => {
  failCommand = 'incr';
  await assert.rejects(kv.set('content:c1', { id: 'c1' }), /injected failure/);
});
