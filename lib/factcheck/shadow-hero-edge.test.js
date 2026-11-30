import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runShadowHeroCheck, withinHeroBudget, HARD_LIMIT_MS } from './shadow.js';
import { runFactCheck } from './gate.js';
import { heroRulesFor, HERO_FETCH_TIMEOUT_MS } from './hero.js';
import { VISION_TIMEOUT_MS } from './vision.js';

// The KV client, the vision model and the image fetch are stubs. Nothing here reaches a network or a real store.

const CLINICAL = 'clinical-reviews';
const NOW = 1_000_000;
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF' + 'a'.repeat(20))]);
const HERO_URL = `data:image/jpeg;base64,${jpeg().toString('base64')}`;
const HERO_HASH = createHash('sha256').update(jpeg()).digest('hex');
const SENTENCE = 'Calprotectin fell by 35 percent in the active arm.';
const CITATION = ['Title: Calprotectin in a trial', 'Authors: Karlowicz K, Smith J, Lee A', 'Journal: Journal of Test Medicine', 'Year: 2024', 'Volume: 15', 'PMID: 98765'].join('\n');
const REFERENCE = 'Karlowicz K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';
const PACKET = { kind: 'pubmed', pmid: '98765', doi: null, citation: CITATION, abstract: 'Results: ' + SENTENCE, rawText: null, fullText: null, fullTextStatus: 'no_pmcid', year: null };
const TEXT_ANSWER = async () => JSON.stringify({ s: [{ i: 1, v: 'supported', q: SENTENCE, design: '' }], title: { v: 'ok', q: '', detail: 'Fits.' } });
const BASE = { id: 'c1', status: 'in_review', title: 'Calprotectin trial', body: SENTENCE + '\n\n## References\n\n' + REFERENCE, category: CLINICAL, reviewers: ['u1'], approvals: [] };

async function itemWithTextReport(extra = {}) {
  const factCheck = await runFactCheck({ item: BASE, packet: PACKET, verify: TEXT_ANSWER, model: 'm', mode: 'shadow' });
  return { ...BASE, heroImageUrl: HERO_URL, heroImageType: 'ai', factCheck, ...extra };
}

function fakeKv({ mode = 'shadow', item } = {}) {
  const store = new Map();
  if (item) store.set('content:' + item.id, item);
  if (mode !== null) store.set('vance:factcheck-mode', mode);
  const writes = [];
  return {
    writes, store,
    get: async key => (store.has(key) ? structuredClone(store.get(key)) : null),
    set: async (key, value) => { writes.push([key, structuredClone(value)]); store.set(key, structuredClone(value)); return 'OK'; },
  };
}

const answerText = (over = {}) => JSON.stringify({ rules: heroRulesFor(CLINICAL).rules.map(r => ({ rule: r.id, verdict: over[r.id] || 'ok', evidence: 'seen' })) });
const stub = (text, calls = []) => async (prompt, opts) => { calls.push(opts); return text; };
const run = (kvClient, item, extra = {}) => runShadowHeroCheck({ content: item, category: CLINICAL, runStartedAt: NOW, nowMs: NOW + 60_000, kvClient, verify: stub(answerText()), ...extra });
const imageReply = bytes => ({ ok: true, status: 200, headers: { get: k => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : null) }, arrayBuffer: async () => Uint8Array.from(bytes).buffer });

// --- withinHeroBudget -------------------------------------------------------------------------

test('withinHeroBudget refuses any input that is not a finite number', () => {
  assert.equal(withinHeroBudget('5000', VISION_TIMEOUT_MS, 5000), false);
  assert.equal(withinHeroBudget(5000, null, 5000), false);
  assert.equal(withinHeroBudget(5000, VISION_TIMEOUT_MS, null), false);
  assert.equal(withinHeroBudget(5000, VISION_TIMEOUT_MS, 5000, '10000'), false);
  assert.equal(withinHeroBudget(5000, VISION_TIMEOUT_MS, 5000, null), false);
});

test('withinHeroBudget uses the default vision timeout when none is given', () => {
  assert.equal(withinHeroBudget(5000, undefined, 5000), true);
});

test('withinHeroBudget counts the default fetch timeout: one more millisecond fails at the tight edge', () => {
  const t0 = 5000;
  const tight = HARD_LIMIT_MS - VISION_TIMEOUT_MS - HERO_FETCH_TIMEOUT_MS - 40000;
  assert.equal(withinHeroBudget(t0, VISION_TIMEOUT_MS, t0 + tight), true);
  assert.equal(withinHeroBudget(t0, VISION_TIMEOUT_MS, t0 + tight, HERO_FETCH_TIMEOUT_MS + 1), false);
});

// --- runShadowHeroCheck: the item, the store and the image ----------------------------------------

test('a run with no start time gets no hero check and no model call', async () => {
  const item = await itemWithTextReport();
  const kvClient = fakeKv({ item });
  const calls = [];
  const report = await runShadowHeroCheck({ content: item, category: CLINICAL, runStartedAt: undefined, nowMs: NOW, kvClient, verify: stub(answerText(), calls) });
  assert.equal(calls.length, 0);
  assert.equal(report.areas.hero, 'not_checked');
  assert.equal(report.hero.reason, 'run time budget');
});

test('a KV read that throws writes nothing and returns null', async () => {
  const item = await itemWithTextReport();
  const writes = [];
  const kvClient = { get: async () => { throw new Error('KV unavailable'); }, set: async (key, value) => { writes.push(key); return 'OK'; } };
  assert.equal(await run(kvClient, item), null);
  assert.deepEqual(writes, []);
});

test('an item with an empty id writes nothing and calls no model', async () => {
  const item = await itemWithTextReport({ id: '' });
  const kvClient = fakeKv({ item });
  const calls = [];
  assert.equal(await run(kvClient, item, { verify: stub(answerText(), calls) }), null);
  assert.equal(calls.length, 0);
  assert.deepEqual(kvClient.writes, []);
});

test('no content at all returns null and writes nothing', async () => {
  const kvClient = fakeKv({});
  assert.equal(await runShadowHeroCheck({ runStartedAt: NOW, nowMs: NOW, kvClient, verify: stub(answerText()) }), null);
  assert.deepEqual(kvClient.writes, []);
});

test('a hero URL of only spaces is not checked, and is not treated as "no hero image"', async () => {
  const item = await itemWithTextReport({ heroImageUrl: '   ' });
  const kvClient = fakeKv({ item });
  const calls = [];
  const report = await run(kvClient, item, { verify: stub(answerText(), calls) });
  assert.equal(calls.length, 0);
  assert.equal(report.areas.hero, 'not_checked');
  assert.equal(report.verdict, 'blocked');
});

test('a hero URL that is a number is not checked, and the model is not called', async () => {
  const item = await itemWithTextReport({ heroImageUrl: 42 });
  const kvClient = fakeKv({ item });
  const calls = [];
  const report = await run(kvClient, item, { verify: stub(answerText(), calls) });
  assert.equal(calls.length, 0);
  assert.equal(report.areas.hero, 'not_checked');
  assert.equal(report.heroHash, null);
});

test('a private hero URL is never fetched, and the model is not called', async () => {
  const url = 'http://10.0.0.5/h.jpg';
  const item = await itemWithTextReport({ heroImageUrl: url });
  const kvClient = fakeKv({ item });
  let fetched = 0;
  const calls = [];
  const report = await run(kvClient, item, { fetchFn: async () => { fetched++; return imageReply(jpeg()); }, verify: stub(answerText(), calls) });
  assert.equal(fetched, 0);
  assert.equal(calls.length, 0);
  assert.equal(report.areas.hero, 'not_checked');
  assert.equal(report.heroHash, createHash('sha256').update(url).digest('hex'));
});

test('a public hero URL is fetched through the injected resolver, and its bytes reach the model', async () => {
  const url = 'https://img.example/h.jpg';
  const item = await itemWithTextReport({ heroImageUrl: url });
  const kvClient = fakeKv({ item });
  const calls = [];
  const report = await run(kvClient, item, {
    fetchFn: async () => imageReply(jpeg()), resolveHost: async () => ['93.184.216.34'], verify: stub(answerText(), calls),
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].image.base64, jpeg().toString('base64'));
  assert.equal(report.hero.status, 'checked');
  assert.equal(report.heroHash, HERO_HASH);
});

// --- runShadowHeroCheck: a report that is already there -------------------------------------------

test('a blocked text report stays blocked when the hero check passes', async () => {
  const item = await itemWithTextReport();
  item.factCheck = {
    ...item.factCheck,
    counts: { ...item.factCheck.counts, fail: 1 },
    checks: [...item.factCheck.checks, { id: 'citation.x', area: 'citation', result: 'fail', defect: 3, detail: 'x', quote: null, excerpt: null }],
  };
  const report = await run(fakeKv({ item }), item);
  assert.equal(report.hero.pass, true);
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.reason, 'checks_failed');
});

test('a second run replaces the hero result of the first, and its failure does not stay on the report', async () => {
  const item = await itemWithTextReport();
  const kvClient = fakeKv({ item });
  const first = await run(kvClient, item, { verify: stub(answerText({ no_bare_skin: 'violated' })) });
  assert.equal(first.verdict, 'blocked');
  const stored = kvClient.store.get('content:c1');
  const second = await run(kvClient, stored, { verify: stub(answerText()) });
  const fresh = await run(fakeKv({ item }), item);
  assert.equal(second.verdict, 'pass');
  assert.deepEqual(second.hero.failedDefects, []);
  assert.deepEqual(second.counts, fresh.counts);
});
