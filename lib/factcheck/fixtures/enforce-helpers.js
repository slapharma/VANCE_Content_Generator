// Test helpers for the Phase 5a enforcement tests. Not a test file: node --test does not run it.
//
//  - goodReport(item)     a report that evaluateFactCheck accepts for exactly this item
//  - checkedItem(base)    base item plus that report
//  - memoryKv(seed)       an in-memory kv with the methods the writers use; every write is recorded
//  - installKv(stub)      put the stub methods on the shared lib/kv.js object; returns a restore function

import { REPORT_VERSION, sha256, categoryOf } from '../gate.js';
import { profileForItem } from '../profiles.js';
import { FACTCHECK_MODE_KEY } from '../mode.js';

export const URL_HERO = 'https://img.example/hero.png';

/** A passing report for this item, in the shape the live run writes. `over` replaces top-level keys. */
export function goodReport(item, over = {}) {
  const hasHero = !!item.heroImageUrl;
  return {
    version: REPORT_VERSION,
    verdict: 'pass',
    mode: 'enforce',
    reason: null,
    checkedAt: '2026-01-01T00:00:00.000Z',
    model: 'test/verifier',
    sourceRef: { kind: 'pubmed', pmid: '1', doi: null, fullTextStatus: null, hasFullText: false },
    bodyHash: sha256(item.body),
    titleHash: sha256(item.title),
    excerptHash: sha256(item.excerpt),
    category: categoryOf(item.category),
    profile: profileForItem(item),
    heroHash: hasHero ? 'a'.repeat(64) : null,
    ...(hasHero ? { heroSrcHash: sha256(item.heroImageUrl) } : {}),
    checks: [],
    edits: [],
    counts: { pass: 3, fail: 0, note: 0 },
    areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked', hero: hasHero ? 'checked' : 'not_applicable' },
    hero: { status: hasHero ? 'checked' : 'not_applicable', pass: hasHero, style: hasHero ? 'clinical' : null, source: null, model: null, checkedAt: '2026-01-01T00:00:00.000Z', reason: null, failedDefects: [], counts: { pass: 0, fail: 0, note: 0 }, category: categoryOf(item.category) },
    notes: [],
    tookMs: 1,
    ...over,
  };
}

/** The item with a report that matches it. `reportOver` changes the report. */
export function checkedItem(base, reportOver = {}) {
  return { ...base, factCheck: goodReport(base, reportOver) };
}

const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/**
 * An in-memory kv. `mode` is the value of the fact-check mode key: undefined leaves the key unset,
 * null also leaves it unset. `writes` holds every set, del, push and set-add made after the seed.
 */
export function memoryKv(seed = {}, { mode } = {}) {
  const values = new Map(Object.entries(seed).map(([k, v]) => [k, clone(v)]));
  if (mode !== undefined && mode !== null) values.set(FACTCHECK_MODE_KEY, mode);
  const lists = new Map();
  const writes = [];
  const stub = {
    writes,
    values,
    lists,
    async get(key) { return values.has(key) ? clone(values.get(key)) : null; },
    async set(key, value, opts) {
      writes.push(['set', key]);
      if (opts?.nx && values.has(key)) return null;
      values.set(key, clone(value));
      return 'OK';
    },
    async del(key) { writes.push(['del', key]); values.delete(key); return 1; },
    async lrange(key) { return [...(lists.get(key) ?? [])]; },
    async lpush(key, ...v) { writes.push(['lpush', key]); const l = lists.get(key) ?? []; l.unshift(...v); lists.set(key, l); return l.length; },
    async rpush(key, ...v) { writes.push(['rpush', key]); const l = lists.get(key) ?? []; l.push(...v); lists.set(key, l); return l.length; },
    async ltrim(key, a, b) { const l = lists.get(key) ?? []; lists.set(key, l.slice(a, b + 1)); return 'OK'; },
    async sadd(key) { writes.push(['sadd', key]); return 1; },
    async srem(key) { writes.push(['srem', key]); return 1; },
    async smembers() { return []; },
    async sismember() { return 0; },
    async smismember(key, members) { return members.map(() => 0); },
    async zadd(key) { writes.push(['zadd', key]); return 1; },
  };
  return stub;
}

/** Writes to content items only (a write to a log or a job is not counted). */
export function contentWrites(stub) {
  return stub.writes.filter(([op, key]) => op === 'set' && String(key).startsWith('content:'));
}

/** Put the stub's methods on the shared kv object. Returns a function that puts the real ones back. */
export function installKv(realKv, stub) {
  const real = { ...realKv };
  for (const name of Object.keys(real)) {
    if (typeof real[name] === 'function' && typeof stub[name] === 'function') realKv[name] = stub[name];
  }
  return () => Object.assign(realKv, real);
}

/** A response object with the methods the handlers in this project use. */
export function fakeRes() {
  const out = { code: 200, body: undefined, headers: {}, ended: false };
  const res = {
    out,
    status(c) { out.code = c; return res; },
    json(b) { out.body = b; return res; },
    send(b) { out.body = b; return res; },
    setHeader(k, v) { out.headers[k] = v; return res; },
    end() { out.ended = true; return res; },
    redirect(c, u) { out.code = c; out.body = u; return res; },
  };
  return res;
}
