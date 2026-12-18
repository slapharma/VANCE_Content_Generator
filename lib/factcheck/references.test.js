import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReferences, MAX_REFERENCES } from './references.js';

// Every test injects a fake fetchFn. No test reaches the network.
// The fakes return the same shape as fetch: { ok, status, headers, json, text }.

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const NO_HEADERS = { get: () => null };

const okJson = obj => ({ ok: true, status: 200, headers: NO_HEADERS, json: async () => obj, text: async () => JSON.stringify(obj) });
const okText = xml => ({ ok: true, status: 200, headers: NO_HEADERS, json: async () => { throw new Error('not json'); }, text: async () => xml });
const failed = status => ({ ok: false, status, headers: NO_HEADERS, json: async () => ({}), text: async () => '' });

// The PubMed record the reference line is compared with. First author Leibovitzh H.
const RECORD_XML = `<PubmedArticle><MedlineCitation><PMID>40000001</PMID><Article><Journal><JournalIssue><Volume>22</Volume><Issue>4</Issue><PubDate><Year>2025</Year></PubDate></JournalIssue><Title>Journal of Dietary Supplements</Title></Journal><ArticleTitle>A paper about a diet.</ArticleTitle><Pagination><MedlinePgn>511-524</MedlinePgn></Pagination><AuthorList><Author><LastName>Leibovitzh</LastName><Initials>H</Initials></Author><Author><LastName>Fliss Isakov</LastName><Initials>N</Initials></Author></AuthorList></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">10.1080/19390211.2025.2498127</ArticleId></ArticleIdList></PubmedData></PubmedArticle>`;
const RECORD_DOI = '10.1080/19390211.2025.2498127';
const SEARCH_HIT = okJson({ esearchresult: { idlist: ['40000001'] } });
const SEARCH_NONE = okJson({ esearchresult: { idlist: [] } });

const REF_OK = `Leibovitzh H, Fliss Isakov N. Journal of Dietary Supplements. 2025;22(4):511-524. doi:${RECORD_DOI}`;

// A fetch whose esearch answer and efetch answer are given. Every URL is recorded in calls.
function routedFetch(calls, esearch, efetch) {
  return async url => {
    calls.push(url);
    return url.includes('esearch.fcgi') ? esearch() : efetch();
  };
}

test('a reference that matches its PubMed record passes and the area is checked', async () => {
  const calls = [];
  const fetchFn = routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML));
  const result = await checkReferences({ body: `## References\n\n${REF_OK}` }, { fetchFn });
  assert.equal(result.area, 'checked');
  assert.deepEqual(result.checks.map(c => c.id), ['citation.references_verified']);
  assert.equal(result.checks[0].result, 'pass');
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('a reference with a different first author fails as defect 1 against the PubMed record', async () => {
  const wrong = 'Smith K, Fliss Isakov N. Journal of Dietary Supplements. 2025;22(4):511-524. doi:' + RECORD_DOI;
  const calls = [];
  const fetchFn = routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML));
  const result = await checkReferences({ body: `## References\n\n${wrong}` }, { fetchFn });
  const fail = result.checks.find(c => c.result === 'fail');
  assert.equal(result.area, 'checked');
  assert.equal(fail.id, 'citation.author');
  assert.equal(fail.area, 'citation');
  assert.equal(fail.defect, 1);
  assert.match(fail.detail, /PubMed record/);
  assert.doesNotMatch(fail.detail, /source paper/);
});

test('a reference whose DOI differs from the DOI of its PMID record fails as defect 1', async () => {
  const wrong = 'Leibovitzh H, Fliss Isakov N. Journal of Dietary Supplements. 2025;22(4):511-524. doi:10.1080/19390211.2025.1111111 PMID: 40000001';
  const calls = [];
  const fetchFn = routedFetch(calls, () => SEARCH_NONE, () => okText(RECORD_XML));
  const result = await checkReferences({ body: `## References\n\n${wrong}` }, { fetchFn });
  const fail = result.checks.find(c => c.result === 'fail');
  assert.equal(result.area, 'checked');
  assert.equal(fail.id, 'citation.doi');
  assert.equal(fail.defect, 1);
  assert.match(fail.detail, /PubMed record/);
});

test('a reference with a different year, volume and journal fails as defect 1', async () => {
  const wrong = `Leibovitzh H, Fliss Isakov N. Journal of Clinical Nutrition. 2019;7(2):10-20. doi:${RECORD_DOI}`;
  const calls = [];
  const fetchFn = routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML));
  const result = await checkReferences({ body: `## References\n\n${wrong}` }, { fetchFn });
  const fail = result.checks.find(c => c.result === 'fail');
  assert.equal(result.area, 'checked');
  assert.equal(fail.id, 'citation.journal_year');
  assert.equal(fail.defect, 1);
  assert.match(fail.detail, /PubMed record/);
  assert.doesNotMatch(fail.detail, /source paper/);
});

test('a DOI that PubMed resolves to no PMID gives a note and the area is not checked (a made-up DOI cannot pass)', async () => {
  const calls = [];
  const fetchFn = routedFetch(calls, () => SEARCH_NONE, () => okText(RECORD_XML));
  const result = await checkReferences({ body: `## References\n\n${REF_OK}` }, { fetchFn });
  assert.equal(result.area, 'not_checked');
  assert.deepEqual(result.checks.map(c => c.id), ['citation.references_unverified']);
  assert.equal(result.checks[0].result, 'note');
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('a DOI that PubMed resolves to two PMIDs gives a note, not a fail, and the area is not checked', async () => {
  const calls = [];
  const fetchFn = routedFetch(calls, () => okJson({ esearchresult: { idlist: ['40000001', '40000002'] } }), () => okText(RECORD_XML));
  const result = await checkReferences({ body: `## References\n\n${REF_OK}` }, { fetchFn });
  assert.equal(result.area, 'not_checked');
  assert.equal(result.checks[0].id, 'citation.references_unverified');
  assert.equal(result.checks[0].result, 'note');
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('a DOI lookup that throws leaves the area not checked, with no pass and no fail', async () => {
  const result = await checkReferences(
    { body: `## References\n\n${REF_OK}` },
    { fetchFn: async () => { throw new Error('ECONNRESET'); } },
  );
  assert.equal(result.area, 'not_checked');
  assert.deepEqual(result.checks.map(c => c.id), ['citation.references_unverified']);
  assert.equal(result.checks.some(c => c.result === 'pass'), false);
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('a DOI search that answers HTTP 500 leaves the area not checked', async () => {
  const result = await checkReferences(
    { body: `## References\n\n${REF_OK}` },
    { fetchFn: async () => failed(500) },
  );
  assert.equal(result.area, 'not_checked');
  assert.equal(result.checks.some(c => c.result === 'pass' || c.result === 'fail'), false);
});

test('a record fetch that throws leaves the area not checked, with no pass and no fail', async () => {
  const body = 'Leibovitzh H, Fliss Isakov N. Journal of Dietary Supplements. 2025;22(4):511-524. PMID: 40000001';
  const result = await checkReferences(
    { body: `## References\n\n${body}` },
    { fetchFn: async () => { throw new Error('socket hang up'); } },
  );
  assert.equal(result.area, 'not_checked');
  assert.equal(result.checks.some(c => c.result === 'pass'), false);
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('a record fetch that answers HTTP 503 leaves the area not checked', async () => {
  const body = 'Leibovitzh H, Fliss Isakov N. Journal of Dietary Supplements. 2025;22(4):511-524. PMID: 40000001';
  const result = await checkReferences(
    { body: `## References\n\n${body}` },
    { fetchFn: async () => failed(503) },
  );
  assert.equal(result.area, 'not_checked');
  assert.equal(result.checks.some(c => c.result === 'pass' || c.result === 'fail'), false);
});

test('a spent time budget leaves the area not checked and makes no PubMed request', async () => {
  const calls = [];
  const result = await checkReferences(
    { body: `## References\n\n${REF_OK}` },
    { fetchFn: async url => { calls.push(url); return SEARCH_HIT; }, budgetMs: -1, now: () => 0 },
  );
  assert.equal(result.area, 'not_checked');
  assert.equal(calls.length, 0);
  assert.equal(result.checks.some(c => c.result === 'pass' || c.result === 'fail'), false);
});

test('a second line of a wrapped reference on its own is not looked up and gives no author fail', async () => {
  const calls = [];
  const body = 'The diet was studied in a small group of adults.\n\n2025;22(4):511-524. doi:' + RECORD_DOI;
  const result = await checkReferences({ body }, { fetchFn: async url => { calls.push(url); return SEARCH_HIT; } });
  assert.equal(calls.length, 0);
  assert.equal(result.area, 'not_applicable');
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('a wrapped reference split over two lines is looked up once, verified, and not judged as a wrong author', async () => {
  const calls = [];
  const body = 'Leibovitzh H, Fliss Isakov N, Werner L. Journal of Dietary Supplements.\n2025;22(4):511-524. doi:' + RECORD_DOI;
  const result = await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML)) });
  assert.equal(calls.filter(u => u.includes('esearch.fcgi')).length, 1);
  assert.equal(result.area, 'checked');
  assert.deepEqual(result.checks.map(c => c.id), ['citation.references_verified']);
  assert.equal(result.checks[0].result, 'pass');
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('only the first 25 references are looked up, and the note gives the count of the rest', async () => {
  const calls = [];
  const refLine = n => `Smith J, Lee K. Test Journal. 2020;5:1. doi:10.1000/ref${n}`;
  const lines = Array.from({ length: MAX_REFERENCES + 1 }, (_, i) => refLine(i + 1));
  const body = ['## References', '', ...lines].join('\n');
  const result = await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_NONE, () => okText('')), pauseMs: 0 });
  const searches = calls.filter(u => u.includes('esearch.fcgi'));
  assert.equal(MAX_REFERENCES, 25);
  assert.equal(searches.length, 25);
  assert.match(result.checks[0].detail, /26 references could not be checked/);
  assert.match(result.checks[0].detail, /only the first 25 are looked up/);
});

test('a PMID that PubMed holds no record for is a fail, because that paper does not exist', async () => {
  const line = 'Smith J, Lee K. Made-up title. Gut. 2021;70(3):1-9. PMID: 99999999';
  const fetchFn = routedFetch([], () => SEARCH_NONE, () => okText('<PubmedArticleSet></PubmedArticleSet>'));
  const result = await checkReferences({ body: `## References\n\n${line}` }, { fetchFn });
  assert.equal(result.area, 'checked');
  const fail = result.checks.find(c => c.result === 'fail');
  assert.equal(fail.id, 'citation.pmid');
  assert.equal(fail.defect, 1);
  assert.match(fail.detail, /no record/);
});

test('a PMID whose record fetch failed is not a fail: PubMed did not answer', async () => {
  const line = 'Smith J, Lee K. Some title. Gut. 2021;70(3):1-9. PMID: 99999999';
  const result = await checkReferences({ body: `## References\n\n${line}` }, { fetchFn: async () => failed(503) });
  assert.equal(result.area, 'not_checked');
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('a compound surname in the record is named by one part of it in the reference', async () => {
  const xml = RECORD_XML.replace('Leibovitzh', 'Garcia Lopez');
  const ref = 'Garcia M, Fliss Isakov N. Journal of Dietary Supplements. 2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
  const result = await checkReferences({ body: `## References\n\n${ref}` }, { fetchFn: routedFetch([], () => SEARCH_HIT, () => okText(xml)) });
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
  assert.equal(result.area, 'checked');
});

test('a reference with no year takes the next line only when that line is not a new reference', async () => {
  const body = `## References\n\nCentres for Disease Control. IBD basics. https://cdc.example/ibd\nSmith K, Other A. Journal of Other. 2019;3:1. doi:10.1000/aaa`;
  const calls = [];
  await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_NONE, () => okText('')), pauseMs: 0 });
  assert.equal(calls.filter(u => u.includes('esearch.fcgi')).length, 1);
  assert.ok(calls.some(u => u.includes('10.1000%2Faaa')));
});

test('a short single-author reference is looked up', async () => {
  const body = '## References\n\nLi X. Gut. 2020;69:1-5. doi:10.1136/gutjnl-2019-000001';
  const calls = [];
  await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_NONE, () => okText('')) });
  assert.equal(calls.filter(u => u.includes('esearch.fcgi')).length, 1);
});

test('every PubMed request carries a time limit', async () => {
  const seen = [];
  await checkReferences({ body: `## References\n\n${REF_OK}` }, { fetchFn: async (url, opts) => { seen.push(opts && opts.signal); return failed(500); } });
  assert.ok(seen.length > 0);
  assert.ok(seen.every(s => s && typeof s.aborted === 'boolean'));
});

test('an article with no reference lines returns no checks, not applicable, and never calls PubMed', async () => {
  const calls = [];
  const result = await checkReferences(
    { body: 'A paragraph with no reference at all.' },
    { fetchFn: routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML)) },
  );
  assert.deepEqual(result, { checks: [], area: 'not_applicable' });
  assert.equal(calls.length, 0);
});

test('a reference DOI with query characters is encoded and the request stays on the eutils host', async () => {
  const calls = [];
  const hostile = '## References\n\nSmith J, Lee K. Test Journal. 2020;5:1. doi:10.1000/abc&db=evil#x';
  await checkReferences({ body: hostile }, { fetchFn: routedFetch(calls, () => SEARCH_NONE, () => okText('')) });
  assert.deepEqual(calls, [`${EUTILS}/esearch.fcgi?db=pubmed&term=10.1000%2Fabc%26db%3Devil%23x%5BAID%5D&retmode=json`]);
});

test('a DOI of 200 junk characters is sent with no space or line break in the request', async () => {
  const calls = [];
  const junk = 'a'.repeat(200);
  const body = `## References\n\nSmith J, Lee K. Test Journal. 2020;5:1. doi:10.1000/${junk}\r\nnext line`;
  await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_NONE, () => okText('')) });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith(`${EUTILS}/esearch.fcgi?db=pubmed&term=`));
  assert.doesNotMatch(calls[0], /\s/);
});

test('checkReferences never throws when the article is null', async () => {
  const result = await checkReferences(null, { fetchFn: async () => failed(500) });
  assert.deepEqual(result, { checks: [], area: 'not_applicable' });
});

// The MDPI record: first author Banaszak M, journal Nutrients, 2023;15, pages 1476.
const RECORD_MDPI_XML = `<PubmedArticle><MedlineCitation><PMID>40000002</PMID><Article><Journal><JournalIssue><Volume>15</Volume><PubDate><Year>2023</Year></PubDate></JournalIssue><Title>Nutrients</Title></Journal><ArticleTitle>A paper.</ArticleTitle><Pagination><MedlinePgn>1476</MedlinePgn></Pagination><AuthorList><Author><LastName>Banaszak</LastName><Initials>M</Initials></Author><Author><LastName>Gorna</LastName><Initials>I</Initials></Author></AuthorList></Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">10.3390/nu15061476</ArticleId></ArticleIdList></PubmedData></PubmedArticle>`;

test('a reference where the record first author is a later author in the line fails as defect 1', async () => {
  const wrong = `Smith K, Leibovitzh H. Journal of Dietary Supplements. 2025;22(4):511-524. doi:${RECORD_DOI}`;
  const calls = [];
  const result = await checkReferences({ body: `## References\n\n${wrong}` }, { fetchFn: routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML)) });
  const fail = result.checks.find(c => c.result === 'fail');
  assert.equal(result.area, 'checked');
  assert.equal(fail.id, 'citation.author');
  assert.equal(fail.defect, 1);
  assert.equal(result.checks.some(c => c.id === 'citation.references_verified'), false);
});

test('an MDPI style reference "Banaszak, M.; Gorna, I." still passes against its record', async () => {
  const mdpi = 'Banaszak, M.; Gorna, I. Nutrients 2023, 15, 1476. doi:10.3390/nu15061476';
  const calls = [];
  const result = await checkReferences({ body: `## References\n\n${mdpi}` }, { fetchFn: routedFetch(calls, () => okJson({ esearchresult: { idlist: ['40000002'] } }), () => okText(RECORD_MDPI_XML)) });
  assert.equal(result.area, 'checked');
  assert.deepEqual(result.checks.map(c => c.id), ['citation.references_verified']);
  assert.equal(result.checks[0].result, 'pass');
});

test('a reference with the label "Reference:" in front still passes against its record', async () => {
  const labelled = `Reference: ${REF_OK}`;
  const calls = [];
  const result = await checkReferences({ body: `## References\n\n${labelled}` }, { fetchFn: routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML)) });
  assert.equal(result.area, 'checked');
  assert.equal(result.checks[0].id, 'citation.references_verified');
  assert.equal(result.checks[0].result, 'pass');
});

test('a numbered reference "1. Leibovitzh H, ..." still passes against its record', async () => {
  const numbered = `1. ${REF_OK}`;
  const calls = [];
  const result = await checkReferences({ body: `## References\n\n${numbered}` }, { fetchFn: routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML)) });
  assert.equal(result.area, 'checked');
  assert.equal(result.checks[0].id, 'citation.references_verified');
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});

test('a reference wrapped over two lines is counted once in the verified note', async () => {
  const body = 'Leibovitzh H, Fliss Isakov N, Werner L. Journal of Dietary Supplements.\n2025;22(4):511-524. doi:' + RECORD_DOI;
  const calls = [];
  const result = await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML)) });
  assert.equal(result.checks[0].detail.startsWith('1 reference looked up in PubMed.'), true);
});

test('a reference wrapped over two lines under a References heading is looked up once and verified', async () => {
  const body = '## References\n\nLeibovitzh H, Fliss Isakov N, Werner L. Journal of Dietary Supplements.\n2025;22(4):511-524. doi:' + RECORD_DOI;
  const calls = [];
  const result = await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML)) });
  assert.equal(calls.filter(u => u.includes('esearch.fcgi')).length, 1);
  assert.equal(result.area, 'checked');
  assert.equal(result.checks[0].id, 'citation.references_verified');
});

test('a reference wrapped over three lines (authors, year and volume, then DOI) is counted once', async () => {
  const body = 'Leibovitzh H, Fliss Isakov N. Journal of Dietary Supplements.\n2025;22(4):511-524.\ndoi:' + RECORD_DOI;
  const calls = [];
  const result = await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_HIT, () => okText(RECORD_XML)) });
  assert.equal(result.area, 'checked');
  assert.equal(result.checks[0].detail.startsWith('1 reference looked up in PubMed.'), true);
  assert.equal(result.checks.some(c => c.result === 'note'), false);
});

test('two consecutive one-line references stay two entries and both are looked up', async () => {
  const body = '## References\n\nSmith K. Test Journal. 2020;5:1. doi:10.1000/one\nLee K, Ng P. Journal of Test. 2021;6:2. doi:10.1000/two';
  const calls = [];
  const result = await checkReferences({ body }, { fetchFn: routedFetch(calls, () => SEARCH_NONE, () => okText('')) });
  const searches = calls.filter(u => u.includes('esearch.fcgi'));
  assert.equal(searches.length, 2);
  assert.match(result.checks[0].detail, /^2 references could not be checked/);
});

test('one reference whose DOI lookup throws leaves the area not checked even when a second reference is verified', async () => {
  const other = 'Smith K, Other A. Journal of Other. 2019;3:1. doi:10.1000/aaa';
  const body = `## References\n\n${other}\n${REF_OK}`;
  const calls = [];
  const partial = async url => {
    calls.push(url);
    if (url.includes('10.1000%2Faaa')) throw new Error('ECONNRESET');
    return url.includes('esearch.fcgi') ? SEARCH_HIT : okText(RECORD_XML);
  };
  const result = await checkReferences({ body }, { fetchFn: partial, pauseMs: 0 });
  // Fail closed: PubMed did not answer for one reference, so the article is not passed unseen.
  assert.equal(result.area, 'not_checked');
  assert.equal(result.checks.find(c => c.id === 'citation.references_verified').result, 'pass');
  assert.match(result.checks.find(c => c.id === 'citation.references_verified').detail, /^1 reference looked up in PubMed\./);
  const unverified = result.checks.find(c => c.id === 'citation.references_unverified');
  assert.match(unverified.detail, /^1 reference could not be checked/);
  assert.equal(result.checks.some(c => c.result === 'fail'), false);
});
