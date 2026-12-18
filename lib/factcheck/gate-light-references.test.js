import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runFactCheck } from './gate.js';

// The light level looks up references in PubMed when an article has no source. Every test injects
// a fake fetchFn. No test reaches the network.

const RECORD_XML = `<PubmedArticle><MedlineCitation><PMID>40000001</PMID><Article><Journal><JournalIssue><Volume>22</Volume><Issue>4</Issue><PubDate><Year>2025</Year></PubDate></JournalIssue><Title>Journal of Dietary Supplements</Title></Journal><ArticleTitle>A paper about a diet.</ArticleTitle><Pagination><MedlinePgn>511-524</MedlinePgn></Pagination><AuthorList><Author><LastName>Leibovitzh</LastName><Initials>H</Initials></Author><Author><LastName>Fliss Isakov</LastName><Initials>N</Initials></Author></AuthorList></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">10.1080/19390211.2025.2498127</ArticleId></ArticleIdList></PubmedData></PubmedArticle>`;
const RECORD_DOI = '10.1080/19390211.2025.2498127';
const NO_HEADERS = { get: () => null };
const okJson = obj => ({ ok: true, status: 200, headers: NO_HEADERS, json: async () => obj, text: async () => JSON.stringify(obj) });
const okText = xml => ({ ok: true, status: 200, headers: NO_HEADERS, json: async () => { throw new Error('not json'); }, text: async () => xml });

// esearch answers with the record's PMID; efetch answers with the record.
function pubmedUp(calls) {
  return async url => {
    calls.push(url);
    return url.includes('esearch.fcgi') ? okJson({ esearchresult: { idlist: ['40000001'] } }) : okText(RECORD_XML);
  };
}

const LIGHT = 'ibd-living';
const NO_SOURCE = { kind: 'none', reason: 'no_source_text' };
const body = refLine => `Probiotics are discussed in this article.\n\n## References\n\n${refLine}`;
const REF_OK = `Leibovitzh H, Fliss Isakov N. Journal of Dietary Supplements. 2025;22(4):511-524. doi:${RECORD_DOI}`;
const REF_WRONG_AUTHOR = `Smith K, Fliss Isakov N. Journal of Dietary Supplements. 2025;22(4):511-524. doi:${RECORD_DOI}`;

test('a light article with no source and a wrong reference is blocked by checks_failed', async () => {
  const calls = [];
  const report = await runFactCheck({
    item: { title: 'Gut diet', body: body(REF_WRONG_AUTHOR), category: LIGHT },
    packet: NO_SOURCE, verify: null, fetchFn: pubmedUp(calls),
  });
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.reason, 'checks_failed');
  assert.equal(report.areas.citation, 'checked');
  assert.equal(report.checks.find(c => c.result === 'fail').id, 'citation.author');
});

test('a light article with no source and a verified reference passes', async () => {
  const calls = [];
  const report = await runFactCheck({
    item: { title: 'Gut diet', body: body(REF_OK), category: LIGHT },
    packet: NO_SOURCE, verify: null, fetchFn: pubmedUp(calls),
  });
  assert.equal(report.verdict, 'pass');
  assert.equal(report.reason, null);
  assert.equal(report.areas.citation, 'checked');
  assert.equal(report.counts.fail, 0);
});

test('a light article with no source and PubMed down is blocked by not_checked, never passed', async () => {
  const report = await runFactCheck({
    item: { title: 'Gut diet', body: body(REF_OK), category: LIGHT },
    packet: NO_SOURCE, verify: null, fetchFn: async () => { throw new Error('ECONNRESET'); },
  });
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.reason, 'not_checked');
  assert.equal(report.areas.citation, 'not_checked');
  assert.equal(report.counts.fail, 0);
});

test('a light article with no references passes, and PubMed is never called', async () => {
  const calls = [];
  const report = await runFactCheck({
    item: { title: 'Gut diet', body: 'Probiotics are discussed in this article.', category: LIGHT },
    packet: NO_SOURCE, verify: null, fetchFn: pubmedUp(calls),
  });
  assert.equal(report.verdict, 'pass');
  assert.equal(report.areas.citation, 'not_applicable');
  assert.equal(calls.length, 0);
});

test('a standard article with no source and a wrong reference is unchanged: it passes and PubMed is never called', async () => {
  const calls = [];
  const report = await runFactCheck({
    item: { title: 'Market news', body: body(REF_WRONG_AUTHOR), category: 'industry-news' },
    packet: NO_SOURCE, verify: null, fetchFn: pubmedUp(calls),
  });
  assert.equal(report.verdict, 'pass');
  assert.equal(report.areas.citation, 'not_applicable');
  assert.equal(calls.length, 0);
});

test('a strict article with no source is unchanged: blocked as no_source and PubMed is never called', async () => {
  const calls = [];
  const report = await runFactCheck({
    item: { title: 'Trial review', body: body(REF_OK), category: 'clinical-reviews' },
    packet: NO_SOURCE, verify: null, fetchFn: pubmedUp(calls),
  });
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.reason, 'no_source');
  assert.equal(calls.length, 0);
});

test('the wrapped Leibovitzh reference from the paste passes on a light article with no source', async () => {
  const calls = [];
  const wrapped = 'Leibovitzh H, Fliss Isakov N, Werner L, Thurm T, Hirsch A, Cohen NA, Maharshak N. Journal of Dietary Supplements.\n2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
  const report = await runFactCheck({
    item: { title: 'Gut diet', body: body(wrapped), category: LIGHT },
    packet: NO_SOURCE, verify: null, fetchFn: pubmedUp(calls),
  });
  assert.equal(report.verdict, 'pass');
  assert.equal(report.areas.citation, 'checked');
  assert.equal(report.counts.fail, 0);
});

test('the wrapped Leibovitzh reference passes on a light article when it has no References heading', async () => {
  const calls = [];
  const wrapped = 'Leibovitzh H, Fliss Isakov N, Werner L, Thurm T, Hirsch A, Cohen NA, Maharshak N. Journal of Dietary Supplements.\n2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
  const report = await runFactCheck({
    item: { title: 'Gut diet', body: `Probiotics are discussed in this article.\n\n${wrapped}`, category: LIGHT },
    packet: NO_SOURCE, verify: null, fetchFn: pubmedUp(calls),
  });
  assert.equal(report.verdict, 'pass');
  assert.equal(report.areas.citation, 'checked');
});

test('a light article with a skip reason is blocked and PubMed is never called', async () => {
  const calls = [];
  const report = await runFactCheck({
    item: { title: 'Gut diet', body: body(REF_OK), category: LIGHT },
    packet: NO_SOURCE, verify: null, fetchFn: pubmedUp(calls), skipVerifierReason: 'source read failed',
  });
  assert.equal(report.verdict, 'blocked');
  assert.equal(calls.length, 0);
});
