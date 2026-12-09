import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runShadowHeroCheck, withinHeroBudget, HARD_LIMIT_MS, HERO_RESERVE_MS } from './shadow.js';
import { runFactCheck } from './gate.js';
import { heroRulesFor } from './hero.js';
import { slimFactCheck } from './slim.js';
import { VISION_TIMEOUT_MS } from './vision.js';

// The KV client and the vision model are stubs. Nothing here reaches a network or a real store.

const CLINICAL = 'clinical-reviews';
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
  assert.equal(factCheck.verdict, 'pass');
  return { ...BASE, heroImageUrl: HERO_URL, heroImageType: 'ai', factCheck, ...extra };
}

function fakeKv({ mode = 'shadow', item, setThrows = false } = {}) {
  const store = new Map();
  if (item) store.set('content:' + item.id, item);
  if (mode !== null) store.set('vance:factcheck-mode', mode);
  const writes = [];
  return {
    writes, store,
    get: async key => (store.has(key) ? structuredClone(store.get(key)) : null),
    set: async (key, value) => {
      if (setThrows) throw new Error('KV write refused');
      writes.push([key, structuredClone(value)]);
      store.set(key, structuredClone(value));
      return 'OK';
    },
  };
}

const answer = (over = {}) => JSON.stringify({ rules: heroRulesFor(CLINICAL).rules.map(r => ({ rule: r.id, verdict: over[r.id] || 'ok', evidence: 'seen' })) });
const verifierStub = (text, calls) => async (prompt, opts) => { calls?.push(opts); return typeof text === 'function' ? text() : text; };
const NOW = 1_000_000;
const run = (kvClient, item, extra = {}) => runShadowHeroCheck({ content: item, category: CLINICAL, runStartedAt: NOW, nowMs: NOW + 60_000, kvClient, verify: verifierStub(answer()), ...extra });

test('mode off writes nothing and never calls the vision model', async () => {
  const item = await itemWithTextReport();
  const kvClient = fakeKv({ mode: 'off', item });
  const calls = [];
  assert.equal(await run(kvClient, item, { verify: verifierStub(answer(), calls) }), null);
  assert.deepEqual(kvClient.writes, []);
  assert.deepEqual(calls, []);
});

test('shadow adds the hero checks and heroHash to the saved report and changes nothing else on the item', async () => {
  const item = await itemWithTextReport();
  const kvClient = fakeKv({ item });
  const calls = [];
  const report = await run(kvClient, item, { verify: verifierStub(answer(), calls) });
  assert.equal(calls.length, 1);
  assert.equal(kvClient.writes.length, 1);
  const saved = kvClient.writes[0][1];
  assert.equal(report.verdict, 'pass');
  assert.equal(saved.factCheck.areas.hero, 'checked');
  assert.equal(saved.factCheck.heroHash, HERO_HASH);
  assert.equal(saved.factCheck.hero.status, 'checked');
  assert.equal(saved.factCheck.hero.source, 'ai');
  assert.equal(saved.factCheck.checks.filter(c => c.area === 'hero').length, 7);
  // Every other field of the item, and the image, are as they were.
  const { factCheck: _a, ...before } = item;
  const { factCheck: _b, ...after } = saved;
  assert.deepEqual(after, before);
  // The text areas of the report are as they were.
  for (const k of ['citation', 'numbers', 'claims', 'title']) assert.equal(saved.factCheck.areas[k], item.factCheck.areas[k]);
  assert.equal(saved.factCheck.bodyHash, item.factCheck.bodyHash);
});

test('a bad hero is recorded as a fail with its defect numbers, and the item is not changed or held', async () => {
  const item = await itemWithTextReport();
  const kvClient = fakeKv({ item });
  const report = await run(kvClient, item, { verify: verifierStub(answer({ no_readable_text: 'violated', no_bare_skin: 'violated' })) });
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.reason, 'checks_failed');
  assert.deepEqual(report.hero.failedDefects, [8, 9]);
  const saved = kvClient.writes[0][1];
  assert.equal(saved.status, 'in_review');
  assert.equal(saved.heroImageUrl, HERO_URL);
});

test('no hero image: the hero area is not_applicable and the vision model is not called', async () => {
  const item = await itemWithTextReport({ heroImageUrl: undefined, heroImageType: undefined });
  const kvClient = fakeKv({ item });
  const calls = [];
  const report = await run(kvClient, item, { verify: verifierStub(answer(), calls) });
  assert.equal(calls.length, 0);
  assert.equal(report.areas.hero, 'not_applicable');
  assert.equal(report.heroHash, null);
});

test('no time left: the hero part is not_checked with the reason "run time budget", and the model is not called', async () => {
  const item = await itemWithTextReport();
  const kvClient = fakeKv({ item });
  const calls = [];
  const report = await run(kvClient, item, { nowMs: NOW + HARD_LIMIT_MS, verify: verifierStub(answer(), calls) });
  assert.equal(calls.length, 0);
  assert.equal(report.areas.hero, 'not_checked');
  assert.equal(report.hero.reason, 'run time budget');
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.reason, 'not_checked');
});

test('a vision model that fails or gives a bad answer leaves the hero not_checked, never a pass', async () => {
  for (const verify of [async () => { throw new Error('timed out'); }, verifierStub('not json'), verifierStub('{"rules":[]}')]) {
    const item = await itemWithTextReport();
    const report = await run(fakeKv({ item }), item, { verify });
    assert.equal(report.areas.hero, 'not_checked');
    assert.equal(report.verdict, 'blocked');
    assert.equal(report.hero.pass, false);
  }
});

test('an unreadable image is not_checked and the hash is bound to the URL', async () => {
  const item = await itemWithTextReport({ heroImageUrl: 'http://127.0.0.1/h.jpg' });
  const kvClient = fakeKv({ item });
  const calls = [];
  const report = await run(kvClient, item, { verify: verifierStub(answer(), calls) });
  assert.equal(calls.length, 0);
  assert.equal(report.areas.hero, 'not_checked');
  assert.equal(report.heroHash, createHash('sha256').update('http://127.0.0.1/h.jpg').digest('hex'));
});

test('no report on the item, or an item that is gone, writes nothing', async () => {
  const noReport = await itemWithTextReport();
  delete noReport.factCheck;
  const k1 = fakeKv({ item: noReport });
  assert.equal(await run(k1, noReport), null);
  assert.deepEqual(k1.writes, []);
  const withReport = await itemWithTextReport();
  const k2 = fakeKv({ item: null });
  assert.equal(await run(k2, withReport), null);
  assert.deepEqual(k2.writes, []);
});

test('the report is added to the freshest copy of the item: a change made in the meantime is kept', async () => {
  const item = await itemWithTextReport();
  const kvClient = fakeKv({ item });
  kvClient.store.set('content:c1', { ...item, title: 'Edited meanwhile' });
  await run(kvClient, item);
  assert.equal(kvClient.writes[0][1].title, 'Edited meanwhile');
});

test('a KV write that throws does not throw out of the check', async () => {
  const item = await itemWithTextReport();
  const kvClient = fakeKv({ item, setThrows: true });
  assert.equal(await run(kvClient, item), null);
});

test('the slim form of a report with hero data holds no hero hash, no hero block and no checks', async () => {
  const item = await itemWithTextReport();
  const report = await run(fakeKv({ item }), item);
  const slim = slimFactCheck(report);
  assert.deepEqual(Object.keys(slim).sort(), ['checkedAt', 'counts', 'mode', 'profile', 'reason', 'verdict']);
  assert.ok(!JSON.stringify(slim).includes(HERO_HASH));
  assert.equal(slimFactCheck(null), undefined);
});

test('withinHeroBudget: elapsed + vision timeout + fetch timeout + reserve must fit in the hard limit', () => {
  const t0 = 5_000;
  const tight = HARD_LIMIT_MS - VISION_TIMEOUT_MS - 10_000 - HERO_RESERVE_MS;
  assert.equal(withinHeroBudget(t0, VISION_TIMEOUT_MS, t0 + tight), true);
  assert.equal(withinHeroBudget(t0, VISION_TIMEOUT_MS, t0 + tight + 1), false);
  for (const bad of [NaN, undefined, Infinity]) assert.equal(withinHeroBudget(bad, VISION_TIMEOUT_MS, t0), false);
});
