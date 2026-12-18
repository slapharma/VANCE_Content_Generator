import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  parsePubmedArticle,
  fetchPubMedRecords,
  pmidFromDoi,
  pmidFromUrl,
  eutilsFetch,
  fetchPmcFullText,
} from './pubmed-record.js';

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';

const ARTICLE_XML = `<PubmedArticle>
  <MedlineCitation Status="MEDLINE">
    <PMID Version="1">12345678</PMID>
    <Article PubModel="Print-Electronic">
      <Journal>
        <ISSN IssnType="Electronic">1878-3562</ISSN>
        <JournalIssue CitedMedium="Internet">
          <Volume>12</Volume>
          <Issue>4</Issue>
          <PubDate><Year>2024</Year><Month>Apr</Month></PubDate>
        </JournalIssue>
        <Title>Journal of Test Medicine</Title>
      </Journal>
      <ArticleTitle>A trial of something.</ArticleTitle>
      <Pagination><MedlinePgn>101-115</MedlinePgn></Pagination>
      <Abstract>
        <AbstractText Label="BACKGROUND" NlmCategory="BACKGROUND">Background text.</AbstractText>
        <AbstractText Label="RESULTS" NlmCategory="RESULTS">Results text.</AbstractText>
      </Abstract>
    </Article>
  </MedlineCitation>
  <PubmedData>
    <ArticleIdList>
      <ArticleId IdType="pubmed">12345678</ArticleId>
      <ArticleId IdType="doi">10.1234/abc.2024.001</ArticleId>
    </ArticleIdList>
  </PubmedData>
</PubmedArticle>`;

const SECOND_ARTICLE_XML = `<PubmedArticle><MedlineCitation><PMID>222</PMID><Article><ArticleTitle>Second</ArticleTitle></Article></MedlineCitation></PubmedArticle>`;

function okXml(xml) {
  return { ok: true, status: 200, text: async () => xml };
}

function jsonResponse(ok, body) {
  return { ok, status: ok ? 200 : 500, json: async () => body };
}

// ── parsePubmedArticle ──────────────────────────────────────────────────────

test('parsePubmedArticle returns the citation fields of a complete record', () => {
  // Arrange
  const xml = ARTICLE_XML;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.deepEqual(rec, {
    pmid: '12345678',
    authors: [],
    title: 'A trial of something.',
    abstract: 'BACKGROUND: Background text.\nRESULTS: Results text.',
    journal: 'Journal of Test Medicine',
    year: 2024,
    volume: '12',
    issue: '4',
    pages: '101-115',
    doi: '10.1234/abc.2024.001',
    pmcid: '',
  });
});

test('parsePubmedArticle puts each labelled abstract section on its own line with its label', () => {
  // Arrange
  const xml = ARTICLE_XML;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, 'BACKGROUND: Background text.\nRESULTS: Results text.');
});

test('parsePubmedArticle returns the bare text of an unlabelled abstract', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText>Plain summary only.</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, 'Plain summary only.');
});

test('parsePubmedArticle returns an empty abstract when the record has no Abstract element', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><ArticleTitle>No abstract here.</ArticleTitle></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, '');
});

test('parsePubmedArticle skips an AbstractText section whose body is empty', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText Label="METHODS">   </AbstractText><AbstractText Label="RESULTS">Kept.</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, 'RESULTS: Kept.');
});

test('parsePubmedArticle strips inline italic tags and keeps the words apart', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText>Measured <i>in vivo</i> levels.</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, 'Measured in vivo levels.');
});

test('parsePubmedArticle keeps a superscript digit separate from the number before it', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText>Serum was 10<sup>9</sup>/L.</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.ok(!rec.abstract.includes('109/L'), `superscript merged into the number: ${rec.abstract}`);
});

test('parsePubmedArticle decodes named entities', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText>p &lt; 0.05 &amp; &quot;stable&quot;</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, 'p < 0.05 & "stable"');
});

test('parsePubmedArticle decodes numeric entities in decimal and hex form', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText>&#945;-diversity and &#x3B2;-glucan</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, 'α-diversity and β-glucan');
});

test('parsePubmedArticle decodes an escaped entity once, so &amp;lt; becomes the text &lt;', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText>&amp;lt;</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, '&lt;');
});

test('parsePubmedArticle keeps non-ASCII letters and symbols in the abstract', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText>Dose 5 μg/mL ± 2 by Karłowicz.</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, 'Dose 5 μg/mL ± 2 by Karłowicz.');
});

test('parsePubmedArticle collapses a line break inside an abstract section into one space', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><Abstract><AbstractText>First line\n      second   line.</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.abstract, 'First line second line.');
});

test('parsePubmedArticle returns an empty doi when the record has no doi ArticleId', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="pubmed">1</ArticleId></ArticleIdList></PubmedData></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.doi, '');
});

test('parsePubmedArticle returns a null year when the record has no JournalIssue', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><ArticleTitle>No journal issue.</ArticleTitle></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.year, null);
});

test('parsePubmedArticle returns an empty pmid when the record has no PMID element', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><Article><ArticleTitle>Orphan.</ArticleTitle></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.pmid, '');
});

test('parsePubmedArticle lists named authors as "Surname Initials" and skips a collective author', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><AuthorList CompleteYN="Y"><Author ValidYN="Y"><LastName>Smith</LastName><ForeName>Jane</ForeName><Initials>JA</Initials></Author><Author ValidYN="Y"><CollectiveName>IBD Study Group</CollectiveName></Author><Author ValidYN="Y"><LastName>Jones</LastName><Initials>CD</Initials></Author></AuthorList></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.deepEqual(rec.authors, ['Smith JA', 'Jones CD']);
});

test('parsePubmedArticle returns an empty author list when the record has no AuthorList', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><ArticleTitle>No author list.</ArticleTitle></Article></MedlineCitation></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.deepEqual(rec.authors, []);
});

// ── fetchPubMedRecords ──────────────────────────────────────────────────────

test('fetchPubMedRecords requests every valid id in one efetch call with the PubMed user agent', async () => {
  // Arrange
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url: String(url), opts }); return okXml(''); };

  // Act
  await fetchPubMedRecords(['111', '222'], fetchFn);

  // Assert
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${EUTILS}/efetch.fcgi?db=pubmed&id=111,222&retmode=xml`);
  assert.equal(calls[0].opts.headers['User-Agent'], 'VanceHealthHub/1.0');
});

test('fetchPubMedRecords returns records keyed by PMID', async () => {
  // Arrange
  const fetchFn = async () => okXml(ARTICLE_XML + '\n' + SECOND_ARTICLE_XML);

  // Act
  const out = await fetchPubMedRecords(['12345678', '222'], fetchFn);

  // Assert
  assert.deepEqual(Object.keys(out).sort(), ['12345678', '222']);
  assert.equal(out['12345678'].title, 'A trial of something.');
  assert.equal(out['222'].title, 'Second');
});

test('fetchPubMedRecords drops a record that has no PMID', async () => {
  // Arrange
  const fetchFn = async () => okXml(`<PubmedArticle><MedlineCitation><Article><ArticleTitle>Orphan.</ArticleTitle></Article></MedlineCitation></PubmedArticle>`);

  // Act
  const out = await fetchPubMedRecords(['5'], fetchFn);

  // Assert
  assert.deepEqual(out, {});
});

test('fetchPubMedRecords returns an empty object when the response is not OK, even if the body holds a record', async () => {
  // Arrange
  const fetchFn = async () => ({ ok: false, status: 500, text: async () => ARTICLE_XML });

  // Act
  const out = await fetchPubMedRecords(['12345678'], fetchFn);

  // Assert
  assert.deepEqual(out, {});
});

test('fetchPubMedRecords returns an empty object when fetch throws', async () => {
  // Arrange
  const fetchFn = async () => { throw new Error('socket hang up'); };

  // Act
  const out = await fetchPubMedRecords(['12345678'], fetchFn);

  // Assert
  assert.deepEqual(out, {});
});

test('fetchPubMedRecords returns an empty object when the body is not PubMed XML', async () => {
  // Arrange
  const fetchFn = async () => okXml('<html><body>Service unavailable</body></html>');

  // Act
  const out = await fetchPubMedRecords(['12345678'], fetchFn);

  // Assert
  assert.deepEqual(out, {});
});

test('fetchPubMedRecords returns an empty object when reading the body throws', async () => {
  // Arrange
  const fetchFn = async () => ({ ok: true, status: 200, text: async () => { throw new Error('body stream closed'); } });

  // Act
  const out = await fetchPubMedRecords(['12345678'], fetchFn);

  // Assert
  assert.deepEqual(out, {});
});

test('fetchPubMedRecords ignores ids that are not plain digits', async () => {
  // Arrange
  const calls = [];
  const fetchFn = async (url) => { calls.push(String(url)); return okXml(''); };

  // Act
  await fetchPubMedRecords(['123', 'abc', '12; 99', ''], fetchFn);

  // Assert
  assert.deepEqual(calls, [`${EUTILS}/efetch.fcgi?db=pubmed&id=123&retmode=xml`]);
});

test('fetchPubMedRecords makes no request when no id is valid', async () => {
  // Arrange
  const calls = [];
  const fetchFn = async (url) => { calls.push(String(url)); return okXml(''); };

  // Act
  const out = await fetchPubMedRecords(['abc', '-4'], fetchFn);

  // Assert
  assert.deepEqual(calls, []);
  assert.deepEqual(out, {});
});

test('fetchPubMedRecords makes no request for a missing id list', async () => {
  // Arrange
  const calls = [];
  const fetchFn = async (url) => { calls.push(String(url)); return okXml(''); };

  // Act
  const out = await fetchPubMedRecords(undefined, fetchFn);

  // Assert
  assert.deepEqual(calls, []);
  assert.deepEqual(out, {});
});

test('fetchPubMedRecords requests a numeric id once when it is repeated', async () => {
  // Arrange
  const calls = [];
  const fetchFn = async (url) => { calls.push(String(url)); return okXml(''); };

  // Act
  await fetchPubMedRecords([123, '123'], fetchFn);

  // Assert
  assert.deepEqual(calls, [`${EUTILS}/efetch.fcgi?db=pubmed&id=123&retmode=xml`]);
});

// ── pmidFromDoi ─────────────────────────────────────────────────────────────

test('pmidFromDoi returns the PMID when exactly one record matches', async () => {
  // Arrange
  const fetchFn = async () => jsonResponse(true, { esearchresult: { idlist: ['98765'] } });

  // Act
  const pmid = await pmidFromDoi('10.1234/abc', fetchFn);

  // Assert
  assert.equal(pmid, '98765');
});

test('pmidFromDoi returns an empty string when no record matches', async () => {
  // Arrange
  const fetchFn = async () => jsonResponse(true, { esearchresult: { idlist: [] } });

  // Act
  const pmid = await pmidFromDoi('10.1234/abc', fetchFn);

  // Assert
  assert.equal(pmid, '');
});

test('pmidFromDoi returns an empty string when more than one record matches', async () => {
  // Arrange
  const fetchFn = async () => jsonResponse(true, { esearchresult: { idlist: ['1', '2'] } });

  // Act
  const pmid = await pmidFromDoi('10.1234/abc', fetchFn);

  // Assert
  assert.equal(pmid, '');
});

test('pmidFromDoi searches the DOI in the AID field', async () => {
  // Arrange
  const calls = [];
  const fetchFn = async (url) => { calls.push(String(url)); return jsonResponse(true, { esearchresult: { idlist: [] } }); };

  // Act
  await pmidFromDoi('10.1234/abc', fetchFn);

  // Assert
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith(`${EUTILS}/esearch.fcgi?db=pubmed&term=`), calls[0]);
  assert.ok(calls[0].includes(encodeURIComponent('10.1234/abc[AID]')), calls[0]);
});

test('pmidFromDoi makes no request for an empty doi', async () => {
  // Arrange
  const calls = [];
  const fetchFn = async (url) => { calls.push(String(url)); return jsonResponse(true, { esearchresult: { idlist: ['1'] } }); };

  // Act
  const pmid = await pmidFromDoi('', fetchFn);

  // Assert
  assert.deepEqual(calls, []);
  assert.equal(pmid, '');
});

test('pmidFromDoi returns an empty string when the search response is not OK, even with an id in the body', async () => {
  // Arrange
  const fetchFn = async () => jsonResponse(false, { esearchresult: { idlist: ['98765'] } });

  // Act
  const pmid = await pmidFromDoi('10.1234/abc', fetchFn);

  // Assert
  assert.equal(pmid, '');
});

test('pmidFromDoi returns an empty string when fetch throws', async () => {
  // Arrange
  const fetchFn = async () => { throw new Error('ENOTFOUND eutils'); };

  // Act
  const pmid = await pmidFromDoi('10.1234/abc', fetchFn);

  // Assert
  assert.equal(pmid, '');
});

test('pmidFromDoi returns an empty string when the response has no idlist', async () => {
  // Arrange
  const fetchFn = async () => jsonResponse(true, { unexpected: true });

  // Act
  const pmid = await pmidFromDoi('10.1234/abc', fetchFn);

  // Assert
  assert.equal(pmid, '');
});

// ── pmidFromUrl ─────────────────────────────────────────────────────────────

test('pmidFromUrl reads the PMID from a PubMed URL with a trailing slash', () => {
  assert.equal(pmidFromUrl('https://pubmed.ncbi.nlm.nih.gov/12345678/'), '12345678');
});

test('pmidFromUrl reads the PMID from a PubMed URL without a trailing slash', () => {
  assert.equal(pmidFromUrl('https://pubmed.ncbi.nlm.nih.gov/12345678'), '12345678');
});

test('pmidFromUrl returns an empty string for a DOI URL', () => {
  assert.equal(pmidFromUrl('https://doi.org/10.1234/abc'), '');
});

test('pmidFromUrl returns an empty string for an empty or missing url', () => {
  assert.equal(pmidFromUrl(''), '');
  assert.equal(pmidFromUrl(undefined), '');
  assert.equal(pmidFromUrl(null), '');
});

test('pmidFromUrl returns an empty string for a PubMed search page with no id', () => {
  assert.equal(pmidFromUrl('https://pubmed.ncbi.nlm.nih.gov/?term=gut'), '');
});

test('pmidFromUrl reads only from the PubMed host, not from a lookalike URL', () => {
  assert.equal(pmidFromUrl('https://evil.example/pubmed.ncbi.nlm.nih.gov/999/'), '');
});

// ── parsePubmedArticle: pmcid ───────────────────────────────────────────────

test('parsePubmedArticle returns the PMC id from the paper own ArticleIdList', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID><Article><ArticleTitle>Open access.</ArticleTitle></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="pubmed">1</ArticleId><ArticleId IdType="pmc">PMC11644502</ArticleId></ArticleIdList></PubmedData></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.pmcid, 'PMC11644502');
});

test('parsePubmedArticle returns an empty pmcid when the record has no pmc ArticleId', () => {
  // Arrange
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="pubmed">1</ArticleId></ArticleIdList></PubmedData></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.pmcid, '');
});

test('parsePubmedArticle does not take a pmc id that appears only inside ReferenceList', () => {
  // Arrange: the PMC id belongs to a cited paper, not to this one.
  const xml = `<PubmedArticle><MedlineCitation><PMID>1</PMID></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="pubmed">1</ArticleId></ArticleIdList><ReferenceList><Reference><ArticleIdList><ArticleId IdType="pmc">PMC99999</ArticleId></ArticleIdList></Reference></ReferenceList></PubmedData></PubmedArticle>`;

  // Act
  const rec = parsePubmedArticle(xml);

  // Assert
  assert.equal(rec.pmcid, '');
});

// ── eutilsFetch: retry on HTTP 429 ──────────────────────────────────────────

const EFETCH_URL = `${EUTILS}/efetch.fcgi?db=pubmed&id=12345678&retmode=xml`;

function httpResponse(status, headers = {}, body = '') {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), text: async () => body };
}

// Returns the next scripted response on each call, and records each URL.
function fetchSequence(calls, responses) {
  return async (url) => {
    calls.push(String(url));
    return responses.shift();
  };
}

test('eutilsFetch makes one call and returns the response when the first answer is 200', async () => {
  // Arrange
  const calls = [];
  const sleeps = [];
  const fetchFn = fetchSequence(calls, [httpResponse(200)]);

  // Act
  const res = await eutilsFetch(EFETCH_URL, fetchFn, { sleep: async ms => { sleeps.push(ms); } });

  // Assert
  assert.equal(calls.length, 1);
  assert.equal(res.status, 200);
  assert.deepEqual(sleeps, []);
});

test('eutilsFetch makes two calls and waits once when a 429 is followed by a 200', async () => {
  // Arrange
  const calls = [];
  const sleeps = [];
  const fetchFn = fetchSequence(calls, [httpResponse(429), httpResponse(200)]);

  // Act
  const res = await eutilsFetch(EFETCH_URL, fetchFn, { sleep: async ms => { sleeps.push(ms); } });

  // Assert
  assert.equal(calls.length, 2);
  assert.equal(res.status, 200);
  assert.equal(sleeps.length, 1);
});

test('eutilsFetch makes exactly three calls and returns the 429 when every answer is 429', async () => {
  // Arrange
  const calls = [];
  const sleeps = [];
  const fetchFn = fetchSequence(calls, [httpResponse(429), httpResponse(429), httpResponse(429)]);

  // Act
  const res = await eutilsFetch(EFETCH_URL, fetchFn, { sleep: async ms => { sleeps.push(ms); } });

  // Assert
  assert.equal(calls.length, 3);
  assert.equal(res.status, 429);
  assert.equal(sleeps.length, 2);
});

test('eutilsFetch waits for a numeric Retry-After in seconds', async () => {
  // Arrange
  const sleeps = [];
  const fetchFn = fetchSequence([], [httpResponse(429, { 'retry-after': '2' }), httpResponse(200)]);

  // Act
  await eutilsFetch(EFETCH_URL, fetchFn, { sleep: async ms => { sleeps.push(ms); } });

  // Assert
  assert.deepEqual(sleeps, [2000]);
});

test('eutilsFetch caps a long numeric Retry-After at 3 seconds', async () => {
  // Arrange
  const sleeps = [];
  const fetchFn = fetchSequence([], [httpResponse(429, { 'retry-after': '60' }), httpResponse(200)]);

  // Act
  await eutilsFetch(EFETCH_URL, fetchFn, { sleep: async ms => { sleeps.push(ms); } });

  // Assert
  assert.deepEqual(sleeps, [3000]);
});

test('eutilsFetch falls back to the first backoff step when Retry-After is an HTTP date', async () => {
  // Arrange
  const sleeps = [];
  const fetchFn = fetchSequence([], [httpResponse(429, { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }), httpResponse(200)]);

  // Act
  await eutilsFetch(EFETCH_URL, fetchFn, { sleep: async ms => { sleeps.push(ms); } });

  // Assert
  assert.deepEqual(sleeps, [500]);
});

test('eutilsFetch waits 500 ms then 1000 ms when a 429 has no Retry-After header', async () => {
  // Arrange: this is the backoff the module comment promises. It fails until a missing header is
  // treated as absent, not as a Retry-After of 0.
  const sleeps = [];
  const fetchFn = fetchSequence([], [httpResponse(429), httpResponse(429), httpResponse(429)]);

  // Act
  await eutilsFetch(EFETCH_URL, fetchFn, { sleep: async ms => { sleeps.push(ms); } });

  // Assert
  assert.deepEqual(sleeps, [500, 1000]);
});

test('eutilsFetch does not retry a 500 response', async () => {
  // Arrange
  const calls = [];
  const sleeps = [];
  const fetchFn = fetchSequence(calls, [httpResponse(500)]);

  // Act
  const res = await eutilsFetch(EFETCH_URL, fetchFn, { sleep: async ms => { sleeps.push(ms); } });

  // Assert
  assert.equal(calls.length, 1);
  assert.equal(res.status, 500);
  assert.deepEqual(sleeps, []);
});

test('eutilsFetch lets a network error reach the caller', async () => {
  // Arrange
  const fetchFn = async () => { throw new Error('ECONNRESET'); };

  // Act and assert
  await assert.rejects(eutilsFetch(EFETCH_URL, fetchFn, { sleep: async () => {} }), /ECONNRESET/);
});

test('fetchPubMedRecords retries a 429 and returns the record from the second answer', async () => {
  // Arrange
  const calls = [];
  const fetchFn = fetchSequence(calls, [httpResponse(429), httpResponse(200, {}, ARTICLE_XML)]);

  // Act
  const out = await fetchPubMedRecords(['12345678'], fetchFn, { sleep: async () => {} });

  // Assert
  assert.equal(calls.length, 2);
  assert.equal(out['12345678'].title, 'A trial of something.');
});

test('fetchPubMedRecords returns an empty object, and does not throw, after three 429 answers', async () => {
  // Arrange
  const calls = [];
  const fetchFn = fetchSequence(calls, [httpResponse(429), httpResponse(429), httpResponse(429)]);

  // Act
  const out = await fetchPubMedRecords(['12345678'], fetchFn, { sleep: async () => {} });

  // Assert
  assert.equal(calls.length, 3);
  assert.deepEqual(out, {});
});

test('pmidFromDoi returns an empty string, and does not throw, after three 429 answers', async () => {
  // Arrange
  const calls = [];
  const fetchFn = fetchSequence(calls, [httpResponse(429), httpResponse(429), httpResponse(429)]);

  // Act
  const pmid = await pmidFromDoi('10.1234/abc', fetchFn, { sleep: async () => {} });

  // Assert
  assert.equal(calls.length, 3);
  assert.equal(pmid, '');
});

// ── fetchPmcFullText ────────────────────────────────────────────────────────

const PMC_URL = `${EUTILS}/efetch.fcgi?db=pmc&id=11644502&retmode=xml`;

function pmcFetch(calls, xml) {
  return async (url) => {
    calls.push(String(url));
    return httpResponse(200, {}, xml);
  };
}

test('fetchPmcFullText returns unavailable and makes no request for an id that is not PMC digits', async () => {
  // Arrange
  const calls = [];
  const fetchFn = pmcFetch(calls, '');

  // Act
  const out = await fetchPmcFullText('PMCabc', fetchFn);

  // Assert
  assert.deepEqual(out, { status: 'unavailable', text: '' });
  assert.deepEqual(calls, []);
});

test('fetchPmcFullText requests the numeric id from the PMC efetch endpoint', async () => {
  // Arrange
  const calls = [];
  const fetchFn = pmcFetch(calls, '<article><body><p>Text.</p></body></article>');

  // Act
  await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.deepEqual(calls, [PMC_URL]);
});

test('fetchPmcFullText returns unavailable when PMC answers with an error', async () => {
  // Arrange
  const fetchFn = async () => httpResponse(500, {}, '<article><body><p>Text.</p></body></article>');

  // Act
  const out = await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.deepEqual(out, { status: 'unavailable', text: '' });
});

test('fetchPmcFullText returns not_open_access when the article has no body', async () => {
  // Arrange: a citation-only record, as PMC holds for a paper it cannot show.
  const xml = '<pmc-articleset><article><front><article-meta><title-group><article-title>Only a citation</article-title></title-group></article-meta></front></article></pmc-articleset>';
  const fetchFn = pmcFetch([], xml);

  // Act
  const out = await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.deepEqual(out, { status: 'not_open_access', text: '' });
});

test('fetchPmcFullText keeps table cell values apart, so 61.49 and 51.86 do not join', async () => {
  // Arrange
  const xml = '<article><body><table-wrap><table><tr><td>61.49</td><td>51.86</td></tr></table></table-wrap></body></article>';
  const fetchFn = pmcFetch([], xml);

  // Act
  const out = await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.equal(out.status, 'fetched');
  assert.equal(out.text, '61.49 51.86');
});

test('fetchPmcFullText keeps a citation number apart from the figure before it', async () => {
  // Arrange: a bare reference marker, a marker in a superscript, and a marker in brackets.
  const xml = '<article><body>'
    + '<p>Calprotectin fell by 35%<xref rid="B12" ref-type="bibr">12</xref> at week 8.</p>'
    + '<p>The p value was 0.04<sup><xref ref-type="bibr" rid="B3">3</xref></sup>.</p>'
    + '<p>Strictures are common [<xref rid="B1" ref-type="bibr">1</xref>].</p>'
    + '</body></article>';
  const fetchFn = pmcFetch([], xml);

  // Act
  const out = await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.equal(out.status, 'fetched');
  assert.ok(!out.text.includes('35%12'), out.text);
  assert.ok(out.text.includes('35% 12 at week 8.'), out.text);
  assert.ok(!out.text.includes('0.043'), out.text);
  assert.ok(!out.text.includes('0.04^3'), out.text);
  assert.ok(out.text.includes('[ 1]'), out.text);
});

test('fetchPmcFullText keeps paragraphs and section titles on separate lines', async () => {
  // Arrange
  const xml = '<article><body><sec><title>Results</title><p>Calprotectin fell by 35 percent.</p></sec></body></article>';
  const fetchFn = pmcFetch([], xml);

  // Act
  const out = await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.equal(out.text, 'Results\nCalprotectin fell by 35 percent.');
});

test('fetchPmcFullText decodes entities in the article body', async () => {
  // Arrange
  const xml = '<article><body><p>p &lt; 0.05 &amp; n = 12</p></body></article>';
  const fetchFn = pmcFetch([], xml);

  // Act
  const out = await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.equal(out.text, 'p < 0.05 & n = 12');
});

test('fetchPmcFullText returns unavailable, and does not throw, when reading the body fails', async () => {
  // Arrange
  const fetchFn = async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => { throw new Error('stream closed'); } });

  // Act
  const out = await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.deepEqual(out, { status: 'unavailable', text: '' });
});

// Real PMC XML from the fact-check golden set. Set GOLDEN_DIR to the golden-set folder to run it.
const GOLDEN_DIR = process.env.GOLDEN_DIR;

test('fetchPmcFullText reads a real PMC article from the golden set', { skip: GOLDEN_DIR ? false : 'GOLDEN_DIR is not set: point it at the factcheck-golden-set folder to run this test' }, async () => {
  // Arrange
  const xml = await readFile(join(GOLDEN_DIR, 'sources', 'pmc_PMC11644502.xml'), 'utf8');
  const fetchFn = async () => httpResponse(200, {}, xml);

  // Act
  const out = await fetchPmcFullText('PMC11644502', fetchFn);

  // Assert
  assert.equal(out.status, 'fetched');
  assert.ok(out.text.length > 5000, `text is only ${out.text.length} characters`);
  assert.ok(out.text.includes('51.86'), 'the table value 51.86 must be in the text');
});
