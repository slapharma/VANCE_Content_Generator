import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOURCE_KEY,
  buildSourcePacket,
  normaliseSourcePacket,
  saveSourcePacket,
  loadSourcePacket,
  attachFullText,
  withinFullTextBudget,
  FULLTEXT_RUN_BUDGET_MS,
} from './source.js';

test('withinFullTextBudget is true for a young run and false at and after the budget', () => {
  const start = 1000000;
  assert.equal(withinFullTextBudget(start, start), true);
  assert.equal(withinFullTextBudget(start, start + FULLTEXT_RUN_BUDGET_MS - 1), true);
  assert.equal(withinFullTextBudget(start, start + FULLTEXT_RUN_BUDGET_MS), false);
  assert.equal(withinFullTextBudget(start, start + 290000), false);
});

test('withinFullTextBudget is false when the start time is not a number, so the lookup is skipped', () => {
  assert.equal(withinFullTextBudget(undefined, 5), false);
  assert.equal(withinFullTextBudget(NaN, 5), false);
});

test('buildSourcePacket stays fast on hostile text: a citation header and 300000 blank lines', () => {
  // The old regex split took many seconds on this input and stalled the run.
  const NL = String.fromCharCode(10);
  for (const filler of [NL, ' ', ' ' + NL]) {
    const rawText = 'CITATION RECORD:' + NL + filler.repeat(300000);
    const started = Date.now();
    const packet = buildSourcePacket({ sourceType: 'rss', title: 'Hostile page', rawText });
    const took = Date.now() - started;
    assert.ok(took < 1000, `took ${took} ms`);
    assert.equal(packet.citation, null);
    assert.equal(packet.abstract, null);
  }
});

test('buildSourcePacket still splits a citation record that has blank lines and spaces around the labels', () => {
  const NL = String.fromCharCode(10);
  const rawText = NL + '  CITATION RECORD:  ' + NL + 'Title: A trial' + NL + 'PMID: 12345678' + NL + NL
    + '  ABSTRACT:  ' + NL + 'BACKGROUND: text.' + NL + 'RESULTS: 61.49 vs 51.86.';
  const packet = buildSourcePacket({ sourceType: 'bibliography', title: 'A trial', rawText });
  assert.equal(packet.citation, 'Title: A trial' + NL + 'PMID: 12345678');
  assert.equal(packet.abstract, 'BACKGROUND: text.' + NL + 'RESULTS: 61.49 vs 51.86.');
  assert.equal(packet.pmid, '12345678');
  assert.equal(packet.kind, 'pubmed');
});

test('the full-text budget leaves time for the rest of a 300 s run', () => {
  assert.ok(FULLTEXT_RUN_BUDGET_MS <= 220000, 'budget is too close to the 300 s limit');
});

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const PMID = '12345678';
const DOI = '10.1234/abc.2024.001';
const PMC_ID = 'PMC11644502';
const ABSTRACT = 'Background: Chronic gut inflammation.\nResults: Calprotectin fell.';
const CITATION = 'Title: A trial of something\nAuthors: Karlowicz K, Smith JA\nJournal: Journal of Test Medicine\nYear: 2024\nPMID: 12345678\nDOI: 10.1234/abc.2024.001';
const CITATION_RAW = `CITATION RECORD:\n${CITATION}\n\nABSTRACT:\n${ABSTRACT}`;

const RECORD_NO_PMC = `<PubmedArticle><MedlineCitation><PMID>${PMID}</PMID><Article><ArticleTitle>A trial of something.</ArticleTitle></Article></MedlineCitation></PubmedArticle>`;
const RECORD_WITH_PMC = `<PubmedArticle><MedlineCitation><PMID>${PMID}</PMID><Article><ArticleTitle>A trial of something.</ArticleTitle></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="pmc">${PMC_ID}</ArticleId></ArticleIdList></PubmedData></PubmedArticle>`;
const PMC_BODY = '<pmc-articleset><article><body><sec><title>Results</title><p>Calprotectin fell by 35 percent.</p></sec></body></article></pmc-articleset>';

function pubmedPacket(overrides = {}) {
  return {
    version: 1,
    kind: 'pubmed',
    sourceType: 'bibliography',
    title: 'A trial of something',
    url: null,
    doi: DOI,
    pmid: PMID,
    pmcid: null,
    citation: CITATION,
    abstract: ABSTRACT,
    rawText: CITATION_RAW,
    fullText: null,
    fullTextStatus: null,
    fetchedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function xmlResponse(xml) {
  return { ok: true, status: 200, text: async () => xml };
}

// Answers the PubMed record lookup with recordXml and the PMC full-text lookup with pmcXml.
function routedXml(calls, recordXml, pmcXml) {
  return async (url) => {
    calls.push(String(url));
    return xmlResponse(String(url).includes('db=pmc') ? pmcXml : recordXml);
  };
}

// ── buildSourcePacket ───────────────────────────────────────────────────────

test('buildSourcePacket gives kind pubmed, with pmid, doi, citation and abstract split out, for a bibliography paper', () => {
  // Arrange
  const item = {
    sourceType: 'bibliography',
    title: 'A trial of something',
    rawText: CITATION_RAW,
    bibPaper: { doi: DOI, authors: ['Karlowicz K'], pmid: PMID },
  };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'pubmed');
  assert.equal(packet.pmid, PMID);
  assert.equal(packet.doi, DOI);
  assert.equal(packet.citation, CITATION);
  assert.equal(packet.abstract, ABSTRACT);
});

test('buildSourcePacket reads the pmid and doi from the citation lines of a title-lookup item', () => {
  // Arrange: a title-lookup item has the citation record but no bibPaper object.
  const item = { sourceType: 'bibliography', title: 'A trial of something', rawText: CITATION_RAW };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'pubmed');
  assert.equal(packet.pmid, PMID);
  assert.equal(packet.doi, DOI);
});

test('buildSourcePacket takes the pmid from a PubMed url when the item has no paper record', () => {
  // Arrange
  const item = {
    sourceType: 'upload',
    title: 'A paper',
    url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/',
    rawText: 'Plain text of the paper.',
  };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'pubmed');
  assert.equal(packet.pmid, PMID);
  assert.equal(packet.fullTextStatus, null);
});

test('buildSourcePacket gives kind text for an rss item with plain text', () => {
  // Arrange
  const item = { sourceType: 'rss', url: 'https://example.org/news', title: 'News', rawText: 'Plain source text.' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'text');
  assert.equal(packet.rawText, 'Plain source text.');
  assert.equal(packet.fullTextStatus, 'not_applicable');
});

test('buildSourcePacket gives kind text for a url item with plain text', () => {
  // Arrange
  const item = { sourceType: 'url', url: 'https://example.org/page', title: 'Page', rawText: 'Plain source text.' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'text');
});

test('buildSourcePacket gives kind text for an upload item that has a url and plain text', () => {
  // Arrange
  const item = { sourceType: 'upload', url: 'https://example.org/report', title: 'Report', rawText: 'Plain source text.' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'text');
});

test('buildSourcePacket gives kind text for a google_drive item with plain text', () => {
  // Arrange
  const item = { sourceType: 'google_drive', title: 'Doc', rawText: 'Plain source text.' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'text');
});

test('buildSourcePacket gives kind text for a gmail item with plain text', () => {
  // Arrange
  const item = { sourceType: 'gmail', title: 'Email', rawText: 'Plain source text.' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'text');
});

test('buildSourcePacket gives kind text for a github item with plain text', () => {
  // Arrange
  const item = { sourceType: 'github', title: 'README', rawText: 'Plain source text.' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'text');
});

test('buildSourcePacket gives kind text for a google_sheets item with plain text', () => {
  // Arrange
  const item = { sourceType: 'google_sheets', title: 'Row', rawText: 'Plain source text.' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'text');
});

test('buildSourcePacket gives kind none with reason title_only for a title-only item with no text', () => {
  // Arrange
  const item = { sourceType: 'upload', titleOnly: true, title: 'Only a title', rawText: '' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'none');
  assert.equal(packet.reason, 'title_only');
});

test('buildSourcePacket gives kind none with reason no_source_text for whitespace-only text that is not title-only', () => {
  // Arrange
  const item = { sourceType: 'rss', title: 'Empty', rawText: '   \n  ' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.kind, 'none');
  assert.equal(packet.reason, 'no_source_text');
  assert.equal(packet.rawText, null);
});

test('buildSourcePacket does not throw for null or an empty object and gives kind none', () => {
  // Act
  const fromNull = buildSourcePacket(null);
  const fromEmpty = buildSourcePacket({});

  // Assert
  assert.equal(fromNull.kind, 'none');
  assert.equal(fromEmpty.kind, 'none');
  assert.equal(fromEmpty.reason, 'no_source_text');
});

test('buildSourcePacket never leaves a field undefined', () => {
  // Arrange
  const item = { rawText: 'Some text.' };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.deepEqual(Object.keys(packet).filter(k => packet[k] === undefined), []);
});

test('buildSourcePacket caps rawText at 300000 characters', () => {
  // Arrange
  const item = { sourceType: 'rss', rawText: 'a'.repeat(400000) };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.rawText.length, 300000);
});

test('buildSourcePacket rejects a bibliography pmid that is not all digits', () => {
  // Arrange
  const item = {
    sourceType: 'bibliography',
    rawText: CITATION_RAW,
    bibPaper: { doi: '', authors: [], pmid: 'PMID-12' },
  };

  // Act
  const packet = buildSourcePacket(item);

  // Assert
  assert.equal(packet.pmid, null);
});

// ── normaliseSourcePacket ───────────────────────────────────────────────────

test('normaliseSourcePacket returns null for null, a string, a number and an array', () => {
  // Act and assert
  assert.equal(normaliseSourcePacket(null), null);
  assert.equal(normaliseSourcePacket('a packet'), null);
  assert.equal(normaliseSourcePacket(42), null);
  assert.equal(normaliseSourcePacket([{ kind: 'text' }]), null);
});

test('normaliseSourcePacket drops unknown fields, including __proto__, constructor, id and contentId', () => {
  // Arrange: JSON.parse keeps __proto__ as an own key, as a request body would.
  const input = JSON.parse('{"kind":"text","rawText":"x","__proto__":{"polluted":true},"constructor":"evil","id":"c9","contentId":"c9"}');

  // Act
  const packet = normaliseSourcePacket(input);

  // Assert
  assert.deepEqual(Object.keys(packet).sort(), [
    'abstract', 'citation', 'doi', 'fetchedAt', 'fullText', 'fullTextStatus', 'kind',
    'pmcid', 'pmid', 'rawText', 'sourceType', 'title', 'url', 'version',
  ]);
  assert.equal(packet.id, undefined);
  assert.equal(packet.contentId, undefined);
  assert.equal(Object.getPrototypeOf(packet), Object.prototype);
});

test('normaliseSourcePacket replaces a kind outside the known list with none and reason not_supplied', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'evil', rawText: 'x' });

  // Assert
  assert.equal(packet.kind, 'none');
  assert.equal(packet.reason, 'not_supplied');
});

test('normaliseSourcePacket rejects a pmid that contains letters', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'pubmed', pmid: '123abc' });

  // Assert
  assert.equal(packet.pmid, null);
});

test('normaliseSourcePacket keeps a numeric pmid as its digits in text form', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'pubmed', pmid: 12345678 });

  // Assert
  assert.equal(packet.pmid, '12345678');
});

test('normaliseSourcePacket rejects a pmcid that is not PMC followed by digits', () => {
  // Act
  const withLetters = normaliseSourcePacket({ kind: 'pubmed', pmcid: 'PMC12ab' });
  const withoutPrefix = normaliseSourcePacket({ kind: 'pubmed', pmcid: '11644502' });

  // Assert
  assert.equal(withLetters.pmcid, null);
  assert.equal(withoutPrefix.pmcid, null);
});

test('normaliseSourcePacket caps rawText at 300000 characters', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'text', rawText: 'a'.repeat(300005) });

  // Assert
  assert.equal(packet.rawText.length, 300000);
});

test('normaliseSourcePacket caps fullText at 300000 characters', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'pubmed', fullText: 'b'.repeat(300005) });

  // Assert
  assert.equal(packet.fullText.length, 300000);
});

test('normaliseSourcePacket caps abstract at 20000 characters', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'pubmed', abstract: 'c'.repeat(25000) });

  // Assert
  assert.equal(packet.abstract.length, 20000);
});

test('normaliseSourcePacket caps citation at 4000 characters', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'pubmed', citation: 'd'.repeat(5000) });

  // Assert
  assert.equal(packet.citation.length, 4000);
});

test('normaliseSourcePacket caps title, url and doi at 1000 characters each', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'text', title: 'T'.repeat(1500), url: 'U'.repeat(1500), doi: 'D'.repeat(1500) });

  // Assert
  assert.equal(packet.title.length, 1000);
  assert.equal(packet.url.length, 1000);
  assert.equal(packet.doi.length, 1000);
});

test('normaliseSourcePacket caps reason at 200 characters', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'none', reason: 'r'.repeat(500) });

  // Assert
  assert.equal(packet.reason.length, 200);
});

test('normaliseSourcePacket keeps a valid fetchedAt time unchanged', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'text', fetchedAt: '2026-01-02T03:04:05.000Z' });

  // Assert
  assert.equal(packet.fetchedAt, '2026-01-02T03:04:05.000Z');
});

test('normaliseSourcePacket replaces an invalid fetchedAt with a valid ISO time', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'text', fetchedAt: 'not a date' });

  // Assert
  assert.notEqual(packet.fetchedAt, 'not a date');
  assert.equal(new Date(packet.fetchedAt).toISOString(), packet.fetchedAt);
});

test('normaliseSourcePacket keeps non-ASCII title text, including emoji and accented letters, unchanged', () => {
  // Act
  const packet = normaliseSourcePacket({ kind: 'text', title: 'Crohn\'s 🧬 Łódź μg/mL' });

  // Assert
  assert.equal(packet.title, 'Crohn\'s 🧬 Łódź μg/mL');
});

test('normaliseSourcePacket returns null, and does not throw, when a field getter throws', () => {
  // Arrange
  const input = { get kind() { throw new Error('boom'); } };

  // Act
  const packet = normaliseSourcePacket(input);

  // Assert
  assert.equal(packet, null);
});

// ── saveSourcePacket / loadSourcePacket ─────────────────────────────────────

function stubKv({ setError = null } = {}) {
  const values = new Map();
  const writes = [];
  const reads = [];
  return {
    values,
    writes,
    reads,
    set: async (key, value) => {
      if (setError) throw setError;
      writes.push(key);
      values.set(key, value);
      return 'OK';
    },
    get: async (key) => {
      reads.push(key);
      return values.get(key);
    },
  };
}

test('SOURCE_KEY builds the key from the content id', () => {
  assert.equal(SOURCE_KEY('abc-123'), 'factcheck:source:abc-123');
});

test('saveSourcePacket writes the packet under factcheck:source:<id>', async () => {
  // Arrange
  const kv = stubKv();
  const packet = pubmedPacket();

  // Act
  await saveSourcePacket('abc', packet, kv);

  // Assert
  assert.deepEqual(kv.writes, ['factcheck:source:abc']);
  assert.deepEqual(kv.values.get('factcheck:source:abc'), packet);
});

test('saveSourcePacket throws for an empty content id and writes nothing', async () => {
  // Arrange
  const kv = stubKv();

  // Act and assert
  await assert.rejects(() => saveSourcePacket('', pubmedPacket(), kv), /content id/);
  assert.deepEqual(kv.writes, []);
});

test('saveSourcePacket throws for a non-string content id and writes nothing', async () => {
  // Arrange
  const kv = stubKv();

  // Act and assert
  await assert.rejects(() => saveSourcePacket(42, pubmedPacket(), kv), /content id/);
  assert.deepEqual(kv.writes, []);
});

test('saveSourcePacket lets a kv write error reach the caller', async () => {
  // Arrange
  const kv = stubKv({ setError: new Error('KV write refused') });

  // Act and assert
  await assert.rejects(() => saveSourcePacket('abc', pubmedPacket(), kv), /KV write refused/);
});

test('loadSourcePacket returns the packet that was saved under the same id', async () => {
  // Arrange
  const kv = stubKv();
  const packet = pubmedPacket();
  await saveSourcePacket('abc', packet, kv);

  // Act
  const loaded = await loadSourcePacket('abc', kv);

  // Assert
  assert.deepEqual(loaded, packet);
});

test('loadSourcePacket returns null when no packet is stored for the id', async () => {
  // Arrange
  const kv = stubKv();

  // Act
  const loaded = await loadSourcePacket('missing', kv);

  // Assert
  assert.equal(loaded, null);
  assert.deepEqual(kv.reads, ['factcheck:source:missing']);
});

test('loadSourcePacket returns null for an empty or non-string id and reads nothing', async () => {
  // Arrange
  const kv = stubKv();

  // Act
  const fromEmpty = await loadSourcePacket('', kv);
  const fromNumber = await loadSourcePacket(7, kv);

  // Assert
  assert.equal(fromEmpty, null);
  assert.equal(fromNumber, null);
  assert.deepEqual(kv.reads, []);
});

// ── attachFullText ──────────────────────────────────────────────────────────

test('attachFullText marks a packet with no pmid as not_applicable and makes no request', async () => {
  // Arrange
  const calls = [];
  const fetchFn = async (url) => { calls.push(String(url)); return xmlResponse(''); };
  const packet = pubmedPacket({ kind: 'text', pmid: null });

  // Act
  const out = await attachFullText(packet, fetchFn);

  // Assert
  assert.equal(out.fullTextStatus, 'not_applicable');
  assert.equal(out.fullText, null);
  assert.deepEqual(calls, []);
});

test('attachFullText reports no_pmcid when the PubMed record has no PMC id', async () => {
  // Arrange
  const calls = [];
  const fetchFn = routedXml(calls, RECORD_NO_PMC, '');

  // Act
  const out = await attachFullText(pubmedPacket(), fetchFn);

  // Assert
  assert.equal(out.fullTextStatus, 'no_pmcid');
  assert.equal(out.pmcid, null);
  assert.equal(out.fullText, null);
  assert.equal(calls.length, 1);
});

test('attachFullText reports unavailable when the PubMed record lookup returns an error', async () => {
  // Arrange
  const fetchFn = async () => ({ ok: false, status: 500, text: async () => RECORD_WITH_PMC });

  // Act
  const out = await attachFullText(pubmedPacket(), fetchFn);

  // Assert
  assert.equal(out.fullTextStatus, 'unavailable');
  assert.equal(out.fullText, null);
});

test('attachFullText reports unavailable, and does not throw, when the PubMed lookup throws', async () => {
  // Arrange
  const fetchFn = async () => { throw new Error('ENOTFOUND eutils'); };

  // Act
  const out = await attachFullText(pubmedPacket(), fetchFn);

  // Assert
  assert.equal(out.fullTextStatus, 'unavailable');
  assert.equal(out.fullText, null);
});

test('attachFullText adds the pmcid, the full text and the fetched status when the article is found', async () => {
  // Arrange
  const calls = [];
  const fetchFn = routedXml(calls, RECORD_WITH_PMC, PMC_BODY);

  // Act
  const out = await attachFullText(pubmedPacket(), fetchFn);

  // Assert
  assert.equal(out.pmcid, PMC_ID);
  assert.equal(out.fullTextStatus, 'fetched');
  assert.equal(out.fullText, 'Results\nCalprotectin fell by 35 percent.');
});

test('attachFullText uses a pmcid already on the packet and skips the record lookup', async () => {
  // Arrange
  const calls = [];
  const fetchFn = routedXml(calls, RECORD_NO_PMC, PMC_BODY);

  // Act
  const out = await attachFullText(pubmedPacket({ pmcid: PMC_ID }), fetchFn);

  // Assert
  assert.equal(out.fullTextStatus, 'fetched');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('db=pmc'), calls[0]);
});

test('attachFullText gives unavailable after timeoutMs when the fetch never answers', async () => {
  // Arrange: a fetch that never settles.
  const fetchFn = () => new Promise(() => {});

  // Act
  const out = await attachFullText(pubmedPacket(), fetchFn, { timeoutMs: 20 });

  // Assert
  assert.equal(out.fullTextStatus, 'unavailable');
  assert.equal(out.fullText, null);
});

test('attachFullText does not change the packet it is given', async () => {
  // Arrange
  const calls = [];
  const fetchFn = routedXml(calls, RECORD_WITH_PMC, PMC_BODY);
  const packet = pubmedPacket();
  const before = JSON.stringify(packet);

  // Act
  const out = await attachFullText(packet, fetchFn);

  // Assert
  assert.notEqual(out, packet);
  assert.equal(out.fullTextStatus, 'fetched');
  assert.equal(JSON.stringify(packet), before);
});
