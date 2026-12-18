import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import handler from './run.js';
import { kv } from '../../kv.js';

// generateArticle is not exported, so these tests drive the default handler through its
// fetchFn seam, the same way api/automation/run-lock.test.js does. kv is an in-memory fake.
// Every fetch is recorded. PubMed calls go to eutils. Any other URL is the LLM, and the stub
// makes the LLM call throw, so the test sees whether generation reached the model at all.

const RULE_ID = 'rule_bib';
const RULE_NAME = 'Clinical review rule';
const RULE_KEY = `automation:rule:${RULE_ID}`;
const LOCK_KEY = `automation:rule:${RULE_ID}:run-lock`;
const CLEAR_PROMPTS_FLAG = 'migration:clear-rule-prompts:v1';
const BACKFILL_FLAG = 'migration:backfill-pending-jobs:v1';
const BIB_ID = 'bib1';
const PAPER_ID = 'paper1';
const PAPER_TITLE = 'A trial of something';
const UPLOAD_TITLE = 'Unpublished trial of nothing';
const PMID = '98765';
const DOI = '10.1234/test.2024.001';
const EUTILS_HOST = 'eutils.ncbi.nlm.nih.gov';

const LONG_ABSTRACT = 'Background: Chronic gut inflammation is common and often under-treated. Methods: In this randomised trial, 120 adults received the study product or placebo for twelve weeks. The primary endpoint was the change in faecal calprotectin from baseline. Results: Calprotectin fell by 35 percent in the active arm compared with 4 percent in the placebo arm (p = 0.01). Adverse events were mild and similar between the two arms. Conclusions: The product reduced intestinal inflammatory markers over twelve weeks in this small trial.';

const REAL_KV = { ...kv };
const ORIGINAL_ENV = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };

let state;

function resetState() {
  state = { values: new Map(), lists: new Map() };
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

const fakeKv = {
  async get(key) {
    return state.values.has(key) ? clone(state.values.get(key)) : null;
  },
  // Redis SET NX: refuses when the key already exists, and returns null in that case.
  async set(key, value, opts) {
    if (opts?.nx && state.values.has(key)) return null;
    state.values.set(key, clone(value));
    return 'OK';
  },
  async del(key) {
    state.values.delete(key);
    return 1;
  },
  async lrange(key) {
    return [...(state.lists.get(key) ?? [])];
  },
  async lpush(key, ...values) {
    const list = state.lists.get(key) ?? [];
    list.unshift(...values);
    state.lists.set(key, list);
    return list.length;
  },
  async ltrim(key, start, stop) {
    const list = state.lists.get(key) ?? [];
    state.lists.set(key, list.slice(start, stop + 1));
    return 'OK';
  },
};

function ruleFixture() {
  return {
    id: RULE_ID,
    name: RULE_NAME,
    enabled: true,
    category: 'clinical-review',
    sources: [{ type: 'bibliography', bibId: BIB_ID, mode: 'all' }],
    generation: { maxArticlesPerRun: 1, model: 'test/model-a', prompt: 'Write a clinical review.' },
    stats: {},
  };
}

function storePaper(paper) {
  state.values.set(`bibliography:${BIB_ID}`, { id: BIB_ID, name: 'Test bibliography' });
  state.lists.set(`bibliography:papers:${BIB_ID}`, [PAPER_ID]);
  state.values.set(`bibliography:paper:${PAPER_ID}`, clone(paper));
}

function fakeRes() {
  const res = { statusCode: null, body: undefined };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

beforeEach(() => {
  resetState();
  Object.assign(kv, fakeKv);
  // Only the OpenRouter key is set, so every non-Claude model goes to OpenRouter and not Anthropic.
  delete process.env.ANTHROPIC_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test-key';
  // Both one-shot migrations are marked done, so they write nothing during these runs.
  state.values.set(CLEAR_PROMPTS_FLAG, { at: '2026-01-01T00:00:00.000Z', cleared: 0 });
  state.values.set(BACKFILL_FLAG, { at: '2026-01-01T00:00:00.000Z', added: 0, scanned: 0 });
  state.values.set(RULE_KEY, ruleFixture());
});

afterEach(() => {
  Object.assign(kv, REAL_KV);
  if (ORIGINAL_ENV.ANTHROPIC_API_KEY === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = ORIGINAL_ENV.ANTHROPIC_API_KEY;
  if (ORIGINAL_ENV.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = ORIGINAL_ENV.OPENROUTER_API_KEY;
});

describe('bibliography item with no abstract', () => {
  it('refuses to generate and never calls the LLM', async () => {
    // Arrange: the stored paper has no abstract, and PubMed cannot be reached.
    storePaper({
      id: PAPER_ID, title: PAPER_TITLE, authors: ['Karłowicz K'], journal: 'Journal of Test Medicine',
      year: 2024, doi: DOI, url: '', pmid: '', abstract: '', processed: false, addedAt: '2026-01-01T00:00:00.000Z',
    });
    const calls = [];
    const fetchFn = async (url) => { calls.push(String(url)); throw new Error(`network down: ${url}`); };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.processed, 0);
    assert.equal(res.body.errors.length, 1);
    assert.ok(res.body.errors[0].includes(`No abstract available for "${PAPER_TITLE}"`), res.body.errors[0]);
    assert.deepEqual(calls.filter(u => !u.includes(EUTILS_HOST)), []);
  });
});

describe('bibliography item with an abstract', () => {
  it('sends the paper to the LLM, so the refusal above is specific to the missing abstract', async () => {
    // Arrange: the stored paper already holds a full abstract and PMID, so no PubMed call is needed.
    storePaper({
      id: PAPER_ID, title: PAPER_TITLE, authors: ['Karłowicz K'], journal: 'Journal of Test Medicine',
      year: 2024, doi: DOI, url: '', pmid: PMID, abstract: LONG_ABSTRACT, processed: false, addedAt: '2026-01-01T00:00:00.000Z',
    });
    const calls = [];
    const fetchFn = async (url) => { calls.push(String(url)); throw new Error('stub LLM reached'); };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].includes(EUTILS_HOST), calls[0]);
    assert.equal(res.body.errors.length, 1);
    assert.ok(res.body.errors[0].includes('stub LLM reached'), res.body.errors[0]);
  });
});

describe('title-only row on a Clinical Review rule', () => {
  it('refuses when PubMed has no exact title match, and never calls the LLM', async () => {
    // Arrange: the upload row is a title with no paper behind it. PubMed's title search returns no hit.
    state.values.set(RULE_KEY, {
      id: RULE_ID, name: RULE_NAME, enabled: true, category: 'clinical-reviews',
      sources: [{ type: 'upload', originalFilename: 'titles.xlsx', titlesOnly: [UPLOAD_TITLE] }],
      generation: { maxArticlesPerRun: 1, model: 'test/model-a', prompt: 'Write a clinical review.' },
      stats: {},
    });
    const calls = [];
    const fetchFn = async (url) => {
      calls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ esearchresult: { idlist: [] } }) };
    };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert: only the PubMed title search ran. No record was stored and no model was called.
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.processed, 0);
    assert.equal(res.body.errors.length, 1);
    assert.ok(res.body.errors[0].includes(`Could not find the published paper for "${UPLOAD_TITLE}"`), res.body.errors[0]);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('esearch.fcgi'), calls[0]);
  });

  it('keeps the title-only path for a non-Clinical-Review rule, so the title goes straight to the LLM', async () => {
    // Arrange: a Gastro Living rule. The PubMed guard must not apply, so no eutils call is made.
    state.values.set(RULE_KEY, {
      id: RULE_ID, name: RULE_NAME, enabled: true, category: 'ibd-living',
      sources: [{ type: 'upload', originalFilename: 'titles.xlsx', titlesOnly: [UPLOAD_TITLE] }],
      generation: { maxArticlesPerRun: 1, model: 'test/model-a', prompt: 'Write a blog.' },
      stats: {},
    });
    const calls = [];
    const fetchFn = async (url) => { calls.push(String(url)); throw new Error('stub LLM reached'); };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert: the one outbound call is the model, not PubMed.
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].includes(EUTILS_HOST), calls[0]);
    assert.equal(res.body.errors.length, 1);
    assert.ok(res.body.errors[0].includes('stub LLM reached'), res.body.errors[0]);
  });
});

// ── Fact-check gate in a run (shadow mode) ──────────────────────────────────
//
// The content POST is stubbed, so serverStoringFetch plays the server: it keeps the posted item
// under content:content-1, as api/content/index.js does. Each run reseeds the state, so two runs
// (gate off, gate on) can be compared.

const FACTCHECK_MODE_KEY = 'vance:factcheck-mode';

function seedRun(mode) {
  resetState();
  state.values.set(CLEAR_PROMPTS_FLAG, { at: '2026-01-01T00:00:00.000Z', cleared: 0 });
  state.values.set(BACKFILL_FLAG, { at: '2026-01-01T00:00:00.000Z', added: 0, scanned: 0 });
  state.values.set(RULE_KEY, clinicalReviewRule());
  if (mode !== null) state.values.set(FACTCHECK_MODE_KEY, mode);
}

function serverStoringFetch({ record, posts }) {
  const base = generationFetch({ record, pmcXml: '', posts });
  return async (url, opts) => {
    const res = await base(url, opts);
    if (String(url).endsWith('/api/content')) {
      const posted = JSON.parse(opts.body);
      const stored = {
        id: 'content-1', status: 'draft', title: posted.title, body: posted.body, category: posted.category,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      };
      state.values.set('content:content-1', stored);
      // The real endpoint answers with the whole stored item. The gate needs its body: an
      // article with no body is blocked before any check runs.
      return { ok: true, status: 201, json: async () => ({ ...stored }) };
    }
    return res;
  };
}

async function runOnce(mode) {
  seedRun(mode);
  const posts = [];
  const res = fakeRes();
  await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn: serverStoringFetch({ record: clinicalReviewRecord(''), posts }) });
  return { posts, res, stored: state.values.get('content:content-1') };
}

describe('fact-check gate in a run', () => {
  beforeEach(() => stubImageGeneration());
  afterEach(() => restoreImageGeneration());

  it('saves a factCheck report on the stored article and leaves its status, body and title as they were without the gate', async () => {
    // Arrange and act: the same run twice, gate off and gate on.
    const off = await runOnce('off');
    const shadow = await runOnce('shadow');

    // Assert
    assert.equal(off.posts.length, 1, JSON.stringify(off.res.body));
    assert.equal(shadow.posts.length, 1, JSON.stringify(shadow.res.body));
    assert.equal(shadow.stored.factCheck.mode, 'shadow');
    assert.equal(shadow.stored.status, off.stored.status);
    assert.equal(shadow.stored.body, off.stored.body);
    assert.equal(shadow.stored.title, off.stored.title);
  });

  it('builds the report from the source packet the run used: the citation is checked and the PMID is recorded', async () => {
    // Act
    const shadow = await runOnce('shadow');

    // Assert
    assert.equal(shadow.stored.factCheck.areas.citation, 'checked');
    assert.equal(shadow.stored.factCheck.sourceRef.pmid, PMID);
  });

  it('with the gate mode off, the stored article has no factCheck', async () => {
    // Act
    const off = await runOnce('off');

    // Assert
    assert.ok(off.stored, JSON.stringify(off.res.body));
    assert.equal('factCheck' in off.stored, false);
  });
});

// ── Source packet on the content POST ───────────────────────────────────────

const CR_TITLE = 'A trial of something';
const CR_ARTICLE = `# ${CR_TITLE}\n\nKarlowicz and colleagues reported that calprotectin fell by 35 percent (DOI ${DOI}).`;
const PMC_ID = 'PMC11644502';
const PMC_XML = '<pmc-articleset><article><body><sec><title>Results</title><p>Calprotectin fell by 35 percent.</p></sec></body></article></pmc-articleset>';

function clinicalReviewRule() {
  return {
    id: RULE_ID, name: RULE_NAME, enabled: true, category: 'clinical-reviews',
    sources: [{ type: 'upload', originalFilename: 'titles.xlsx', titlesOnly: [CR_TITLE] }],
    generation: { maxArticlesPerRun: 1, model: 'test/model-a', prompt: 'Write a clinical review.' },
    stats: {},
  };
}

// The PubMed record for the title. pmcLine is an optional <ArticleId IdType="pmc"> element.
function clinicalReviewRecord(pmcLine) {
  return `<PubmedArticle><MedlineCitation><PMID>${PMID}</PMID><Article><Journal><Title>Journal of Test Medicine</Title></Journal><ArticleTitle>${CR_TITLE}</ArticleTitle><Abstract><AbstractText>${LONG_ABSTRACT}</AbstractText></Abstract><AuthorList><Author><LastName>Karlowicz</LastName><Initials>K</Initials></Author></AuthorList></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">${DOI}</ArticleId>${pmcLine}</ArticleIdList></PubmedData></PubmedArticle>`;
}

// Stub network: PubMed search and records, PMC full text, the LLM, and the content POST.
// Every content POST body is recorded in posts. Any other request fails the test.
function generationFetch({ record, pmcXml, posts }) {
  return async (url, opts) => {
    const u = String(url);
    if (u.includes('esearch.fcgi')) return { ok: true, status: 200, json: async () => ({ esearchresult: { idlist: [PMID] } }) };
    if (u.includes('db=pmc')) return { ok: true, status: 200, text: async () => pmcXml };
    if (u.includes('db=pubmed')) return { ok: true, status: 200, text: async () => record };
    if (u.includes('openrouter.ai')) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: CR_ARTICLE } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }) };
    if (u.includes('/api/content')) {
      posts.push(JSON.parse(opts.body));
      return { ok: true, status: 201, json: async () => ({ id: 'content-1' }) };
    }
    throw new Error(`unexpected request: ${u}`);
  };
}

// ── The fact-check report survives the later writes in a run ────────────────
//
// The gate (step 4b-iv) runs before the hero image (4c) and the fallback URL (4d), and the review
// branch (5a) re-reads the item. Each of those writes the article again. These tests check that the
// report is still on the stored item afterwards, and that status, body and title match a run with
// the gate off. Global fetch is stubbed: image generation calls OpenRouter directly, so an
// unstubbed call would reach the network.

const HERO_URL = 'https://img.example/hero.png';
const FALLBACK_URL = 'https://img.example/fallback.png';

function reviewRule({ heroImage, heroImageFallbackUrl = null } = {}) {
  return {
    id: RULE_ID, name: RULE_NAME, enabled: true, category: 'clinical-reviews',
    sources: [{ type: 'upload', originalFilename: 'titles.xlsx', titlesOnly: [CR_TITLE] }],
    generation: { maxArticlesPerRun: 1, model: 'test/model-a', prompt: 'Write a clinical review.', heroImage, heroImageFallbackUrl },
    review: { required: true, mode: 'any', timeoutHours: 48 },
    notifications: {},
    stats: {},
  };
}

// Image generation calls OpenRouter with the global fetch, and the hero step races it against a
// 90 s timer that is never cleared. The stub answers the one image call with a URL, refuses any
// other global fetch, and freezes setTimeout so the run ends when its work is done.
function stubImageGeneration() {
  mock.method(globalThis, 'fetch', async (url) => {
    if (String(url) === 'https://openrouter.ai/api/v1/chat/completions') {
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { images: [{ image_url: { url: HERO_URL } }] } }] }) };
    }
    throw new Error(`unexpected global fetch: ${url}`);
  });
  mock.timers.enable({ apis: ['setTimeout'] });
}

function restoreImageGeneration() {
  mock.timers.reset();
  mock.restoreAll();
}

async function runWithRule(mode, rule) {
  seedRun(mode);
  state.values.set(RULE_KEY, rule);
  const posts = [];
  const res = fakeRes();
  await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn: serverStoringFetch({ record: clinicalReviewRecord(''), posts }) });
  return { posts, res, stored: state.values.get('content:content-1') };
}

describe('fact-check report in a run with later writes', () => {
  beforeEach(() => {
    // The review branch registers the job in a pending set. The shared fake has no sadd.
    Object.assign(kv, { sadd: async () => 1 });
    stubImageGeneration();
  });

  afterEach(() => {
    restoreImageGeneration();
  });

  it('keeps the report and the hero image, and the review fields are set, after the hero step writes the item', async () => {
    // Act
    const shadow = await runWithRule('shadow', reviewRule({}));

    // Assert
    assert.equal(shadow.posts.length, 1, JSON.stringify(shadow.res.body));
    assert.equal(shadow.stored.factCheck.mode, 'shadow');
    assert.equal(shadow.stored.heroImageUrl, HERO_URL);
    assert.equal(shadow.stored.heroImageType, 'ai');
    assert.equal(shadow.stored.status, 'in_review');
    assert.ok(shadow.stored.sentForReviewAt, JSON.stringify(shadow.stored));
  });

  it('keeps the same status, body, title and hero image as a run with the gate off', async () => {
    // Act
    const off = await runWithRule('off', reviewRule({}));
    const shadow = await runWithRule('shadow', reviewRule({}));

    // Assert
    assert.equal(off.stored.factCheck, undefined);
    assert.equal(shadow.stored.status, off.stored.status);
    assert.equal(shadow.stored.body, off.stored.body);
    assert.equal(shadow.stored.title, off.stored.title);
    assert.equal(shadow.stored.heroImageUrl, off.stored.heroImageUrl);
  });

  it('keeps the report after the fallback URL step writes the item, when the hero image is off', async () => {
    // Act
    const shadow = await runWithRule('shadow', reviewRule({ heroImage: false, heroImageFallbackUrl: FALLBACK_URL }));

    // Assert
    assert.equal(shadow.stored.factCheck.mode, 'shadow');
    assert.equal(shadow.stored.heroImageUrl, FALLBACK_URL);
    assert.equal(shadow.stored.heroImageType, 'category-fallback');
    assert.equal(shadow.stored.status, 'in_review');
  });
});

// ── Fact-check enforcement in a run (Phase 5a) ──────────────────────────────
//
// The verifier model call goes to the stubbed OpenRouter, which answers with the article text,
// not a verdict list. The gate therefore leaves the claims area unchecked and the report is
// "blocked", which is what a refused article looks like. The passing and "corrected" routes are
// tested on chooseFactCheckRoute in run.enforce.test.js.

const jobKeys = () => [...state.values.keys()].filter(k => k.startsWith('automation:job:'));

describe('fact-check enforcement in a run', () => {
  beforeEach(() => {
    Object.assign(kv, { sadd: async () => 1 });
    stubImageGeneration();
  });
  afterEach(() => restoreImageGeneration());

  it('enforce, review rule: an article with no passing report stays a draft, no reviewer job is made, and the reason is recorded', async () => {
    // Act
    const enforce = await runWithRule('enforce', reviewRule({}));

    // Assert
    assert.equal(enforce.posts.length, 1, JSON.stringify(enforce.res.body));
    assert.equal(enforce.stored.factCheck.verdict, 'blocked');
    assert.equal(enforce.stored.status, 'draft');
    assert.equal(enforce.stored.sentForReviewAt, undefined);
    assert.deepEqual(jobKeys(), []);
    assert.ok(enforce.res.body.errors.some(e => e.includes('Fact check refused') && e.includes('blocked')), JSON.stringify(enforce.res.body.errors));
  });

  it('control: the same run in shadow mode reaches in_review and makes the reviewer job', async () => {
    // Act
    const shadow = await runWithRule('shadow', reviewRule({}));

    // Assert
    assert.equal(shadow.stored.status, 'in_review');
    assert.equal(jobKeys().length, 1);
    assert.deepEqual(shadow.res.body.errors, []);
  });

  it('enforce, auto-publish rule: the article is not approved, not published and no job is made', async () => {
    // Arrange: review not required. generationFetch throws on a call to /api/publish, so a publish
    // attempt would show up as an error in the run result.
    const rule = { ...reviewRule({}), review: { required: false } };

    // Act
    const enforce = await runWithRule('enforce', rule);

    // Assert
    assert.equal(enforce.stored.status, 'draft');
    assert.equal(enforce.stored.approvedAt, undefined);
    assert.deepEqual(jobKeys(), []);
    assert.ok(enforce.res.body.errors.some(e => e.includes('Fact check refused')), JSON.stringify(enforce.res.body.errors));
    assert.ok(!enforce.res.body.errors.some(e => e.includes('unexpected request')), JSON.stringify(enforce.res.body.errors));
  });
});

// ── Archived rules: a forced run is refused, and a run does not undo a change made during it ──

const ARCHIVED_ERROR = 'This rule is archived. Restore it before you run it.';

// Records every outbound call, and answers it the way generationFetch does.
function recordingFetch(calls, posts) {
  const base = generationFetch({ record: clinicalReviewRecord(''), pmcXml: '', posts });
  return async (url, opts) => {
    calls.push(String(url));
    return base(url, opts);
  };
}

describe('forced run of an archived rule', () => {
  let setSpy;

  beforeEach(() => {
    stubImageGeneration();
    // Records every kv.set. The fake store is still used, so the run behaves as it does in the other tests.
    setSpy = mock.method(kv, 'set');
  });
  afterEach(() => restoreImageGeneration());

  it('answers 409 and runs nothing for a forced run', async () => {
    // Arrange
    state.values.set(RULE_KEY, { ...clinicalReviewRule(), archived: true });
    const calls = [];
    const posts = [];
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn: recordingFetch(calls, posts) });

    // Assert: no fetch, no content post, and no kv write at all, so no rule write and no run-lock.
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error, ARCHIVED_ERROR);
    assert.deepEqual(calls, []);
    assert.deepEqual(posts, []);
    assert.deepEqual(setSpy.mock.calls.map(c => c.arguments[0]), []);
  });

  it('answers 409 and runs nothing when the forced run also names files to re-process', async () => {
    // Arrange
    state.values.set(RULE_KEY, { ...clinicalReviewRule(), archived: true });
    const calls = [];
    const posts = [];
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID, forceFiles: [CR_TITLE] } }, res, { fetchFn: recordingFetch(calls, posts) });

    // Assert
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error, ARCHIVED_ERROR);
    assert.deepEqual(calls, []);
    assert.deepEqual(posts, []);
    assert.deepEqual(setSpy.mock.calls.map(c => c.arguments[0]), []);
  });

  it('control: the same forced request on a rule that is not archived runs and posts one article', async () => {
    // Arrange
    state.values.set(RULE_KEY, clinicalReviewRule());
    const calls = [];
    const posts = [];
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn: recordingFetch(calls, posts) });

    // Assert: the stubs see a real run, so the 409 tests above are not passing for a dead path.
    assert.equal(res.statusCode, 200);
    assert.ok(calls.length > 0, 'the run made no outbound call');
    assert.equal(posts.length, 1, JSON.stringify(res.body));
  });
});

describe('rule changed in the stored copy during a run', () => {
  beforeEach(() => {
    // The review route registers the job in a pending set. The shared fake has no sadd.
    Object.assign(kv, { sadd: async () => 1 });
    stubImageGeneration();
  });
  afterEach(() => restoreImageGeneration());

  it('keeps the archived and enabled flags set during the run, and writes the run stats and consumed title', async () => {
    // Arrange: the run reads an active rule. Archive and Pause are saved while the LLM call is in flight.
    state.values.set(RULE_KEY, reviewRule({}));
    const posts = [];
    const base = generationFetch({ record: clinicalReviewRecord(''), pmcXml: '', posts });
    const fetchFn = async (url, opts) => {
      if (String(url).includes('openrouter.ai')) state.values.set(RULE_KEY, { ...reviewRule({}), enabled: false, archived: true });
      return base(url, opts);
    };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert
    assert.equal(posts.length, 1, JSON.stringify(res.body));
    const stored = state.values.get(RULE_KEY);
    assert.equal(stored.archived, true);
    assert.equal(stored.enabled, false);
    assert.equal(stored.stats.totalRuns, 1);
    assert.equal(stored.stats.articlesGenerated, 1);
    assert.deepEqual(stored.sources[0].consumedTitles, [CR_TITLE]);
    assert.deepEqual(res.body.errors, []);
  });

  it('writes nothing back when the rule was deleted during the run', async () => {
    // Arrange: the rule is deleted while the LLM call is in flight.
    state.values.set(RULE_KEY, reviewRule({}));
    const posts = [];
    const base = generationFetch({ record: clinicalReviewRecord(''), pmcXml: '', posts });
    const fetchFn = async (url, opts) => {
      if (String(url).includes('openrouter.ai')) state.values.delete(RULE_KEY);
      return base(url, opts);
    };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert: the run went on to post the article, the rule key stays gone, and the save raised no error.
    assert.equal(posts.length, 1, JSON.stringify(res.body));
    assert.equal(state.values.has(RULE_KEY), false);
    assert.deepEqual(res.body.errors, []);
  });
});

// ── Stop rules in a multi-article run: an archive or a delete ends the run after the current article ──

const FIRST_TITLE = 'First trial of something';
const SECOND_TITLE = 'Second trial of something';

// Two titles, so one invocation makes two articles (maxArticlesPerRun 2). Not a Clinical Review rule,
// so the titles go straight to the LLM and no PubMed call is made.
function twoArticleRule() {
  return {
    id: RULE_ID, name: RULE_NAME, enabled: true, category: 'ibd-living',
    sources: [{ type: 'upload', originalFilename: 'titles.xlsx', titlesOnly: [FIRST_TITLE, SECOND_TITLE] }],
    generation: { maxArticlesPerRun: 2, model: 'test/model-a', prompt: 'Write a blog.' },
    review: { required: true, mode: 'any', timeoutHours: 48 },
    notifications: {},
    stats: {},
  };
}

describe('stop rules in a multi-article run', () => {
  beforeEach(() => {
    // The review route registers each job in a pending set. The shared fake has no sadd.
    Object.assign(kv, { sadd: async () => 1 });
    // The fact-check gate is off, so the run makes no gate call.
    state.values.set(FACTCHECK_MODE_KEY, 'off');
    stubImageGeneration();
  });
  afterEach(() => restoreImageGeneration());

  it('stops after the current article when the rule is archived during the run', async () => {
    // Arrange: the stored rule is archived while the first article's LLM call is in flight.
    state.values.set(RULE_KEY, twoArticleRule());
    const posts = [];
    const base = generationFetch({ record: clinicalReviewRecord(''), pmcXml: '', posts });
    const fetchFn = async (url, opts) => {
      if (String(url).includes('openrouter.ai')) state.values.set(RULE_KEY, { ...twoArticleRule(), archived: true });
      return base(url, opts);
    };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert: the second article is never generated, and the stored rule stays archived.
    assert.equal(posts.length, 1, JSON.stringify(res.body));
    assert.equal(state.values.get(RULE_KEY).archived, true);
  });

  it('control: a pause during the run does not stop it, so both articles are generated', async () => {
    // Arrange: the stored rule is paused (enabled false, not archived) while the first article is in flight.
    state.values.set(RULE_KEY, twoArticleRule());
    const posts = [];
    const base = generationFetch({ record: clinicalReviewRecord(''), pmcXml: '', posts });
    const fetchFn = async (url, opts) => {
      if (String(url).includes('openrouter.ai')) state.values.set(RULE_KEY, { ...twoArticleRule(), enabled: false });
      return base(url, opts);
    };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert: the run kept going, and the pause was kept.
    assert.equal(posts.length, 2, JSON.stringify(res.body));
    assert.equal(state.values.get(RULE_KEY).enabled, false);
    assert.notEqual(state.values.get(RULE_KEY).archived, true);
  });

  it('stops after the current article and writes nothing back when the rule is deleted during the run', async () => {
    // Arrange: the stored rule is deleted while the first article's LLM call is in flight.
    state.values.set(RULE_KEY, twoArticleRule());
    const posts = [];
    const base = generationFetch({ record: clinicalReviewRecord(''), pmcXml: '', posts });
    const fetchFn = async (url, opts) => {
      if (String(url).includes('openrouter.ai')) state.values.delete(RULE_KEY);
      return base(url, opts);
    };
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert: the second article is never generated, and the rule key stays absent with no error.
    assert.equal(posts.length, 1, JSON.stringify(res.body));
    assert.equal(state.values.has(RULE_KEY), false);
    assert.deepEqual(res.body.errors, []);
  });
});

describe('title-only Clinical Review row that PubMed resolves', () => {
  beforeEach(() => stubImageGeneration());
  afterEach(() => restoreImageGeneration());

  it('posts the article with a pubmed source packet built from the resolved record', async () => {
    // Arrange
    state.values.set(RULE_KEY, clinicalReviewRule());
    const posts = [];
    const fetchFn = generationFetch({ record: clinicalReviewRecord(''), pmcXml: '', posts });
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert
    assert.equal(posts.length, 1, JSON.stringify(res.body));
    const source = posts[0].source;
    assert.equal(source.kind, 'pubmed');
    assert.equal(source.pmid, PMID);
    assert.equal(source.doi, DOI);
    assert.equal(source.title, CR_TITLE);
    assert.ok(source.citation.includes(`PMID: ${PMID}`), source.citation);
    assert.ok(source.rawText.startsWith('CITATION RECORD:'), source.rawText);
    assert.equal(source.fullTextStatus, 'no_pmcid');
  });

  it('attaches the PMC full text to the posted packet when the record has a PMC id', async () => {
    // Arrange
    state.values.set(RULE_KEY, clinicalReviewRule());
    const posts = [];
    const fetchFn = generationFetch({ record: clinicalReviewRecord(`<ArticleId IdType="pmc">${PMC_ID}</ArticleId>`), pmcXml: PMC_XML, posts });
    const res = fakeRes();

    // Act
    await handler({ method: 'POST', body: { ruleId: RULE_ID } }, res, { fetchFn });

    // Assert
    assert.equal(posts.length, 1, JSON.stringify(res.body));
    const source = posts[0].source;
    assert.equal(source.pmcid, PMC_ID);
    assert.equal(source.fullTextStatus, 'fetched');
    assert.equal(source.fullText, 'Results\nCalprotectin fell by 35 percent.');
  });
});
