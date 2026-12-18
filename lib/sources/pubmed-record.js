// lib/sources/pubmed-record.js
//
// Fetch the real PubMed record (abstract + citation fields) for a PMID.
// esummary returns no abstract, so a paper added from a PubMed search used to
// reach the generator as a title only. The model then wrote endpoints, sample
// sizes and safety results from memory. This module closes that gap.

export const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const HEADERS = { 'User-Agent': 'VanceHealthHub/1.0' };

// An abstract shorter than this cannot carry endpoints and results.
export const MIN_ABSTRACT_CHARS = 400;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// An out-of-range numeric entity must not throw and lose the whole batch.
function fromCode(n) {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
}

function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => fromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => fromCode(Number(d)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ENTITIES[n]);
}

function text(xml) {
  // Keep exponents and subscripts: "10<sup>9</sup>/L" must not become "109/L".
  const marked = xml
    .replace(/<sup>([\s\S]*?)<\/sup>/g, '^$1')
    .replace(/<sub>([\s\S]*?)<\/sub>/g, '_$1');
  return decode(marked.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

function firstTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  return m ? text(m[1]) : '';
}

/** Parse one <PubmedArticle> block into a plain record. Pure; exported for tests. */
export function parsePubmedArticle(xml) {
  const pmid = firstTag(xml.match(/<MedlineCitation[\s\S]*?<\/PMID>/)?.[0] ?? '', 'PMID');
  const parts = [];
  // Only the main <Abstract>: <OtherAbstract> holds publisher or translated summaries.
  const abstractXml = xml.match(/<Abstract>([\s\S]*?)<\/Abstract>/)?.[1] ?? '';
  for (const m of abstractXml.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/g)) {
    const label = m[1].match(/Label="([^"]*)"/)?.[1];
    const body = text(m[2]);
    if (body) parts.push(label ? `${decode(label)}: ${body}` : body);
  }
  // The paper's own DOI sits before the cited papers' <ReferenceList>.
  const own = xml.split('<ReferenceList')[0];
  const doi = text(own.match(/<ArticleId IdType="doi">([\s\S]*?)<\/ArticleId>/)?.[1] ?? '');
  const pmcRaw = text(own.match(/<ArticleId IdType="pmc">([\s\S]*?)<\/ArticleId>/)?.[1] ?? '');
  const pmcid = /^PMC\d+$/.test(pmcRaw) ? pmcRaw : '';
  // "Surname Initials", the form PubMed search results use. Group authors (no LastName) are skipped.
  const authorList = xml.match(/<AuthorList[\s\S]*?<\/AuthorList>/)?.[0] ?? '';
  const authors = [];
  for (const m of authorList.matchAll(/<Author(?:\s[^>]*)?>([\s\S]*?)<\/Author>/g)) {
    const last = firstTag(m[1], 'LastName');
    if (last) authors.push(`${last} ${firstTag(m[1], 'Initials')}`.trim());
  }
  return {
    pmid,
    authors,
    title: firstTag(xml, 'ArticleTitle'),
    abstract: parts.join('\n'),
    journal: firstTag(xml, 'Title'),
    year: Number(firstTag(xml.match(/<JournalIssue[\s\S]*?<\/JournalIssue>/)?.[0] ?? '', 'Year')) || null,
    volume: firstTag(xml, 'Volume'),
    issue: firstTag(xml, 'Issue'),
    pages: firstTag(xml, 'MedlinePgn'),
    doi,
    pmcid,
  };
}

const RETRY_CAP_MS = 3000;
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * GET an E-utilities URL. On HTTP 429 it waits and tries again, at most 2 more times.
 * The wait is the numeric Retry-After header (in seconds) when there is one, else
 * 500 ms then 1000 ms, and never more than a few seconds. `sleep` is injectable so a
 * test does not wait. Returns the last response; a network error still throws, so each
 * caller keeps its own never-throws handling.
 */
export async function eutilsFetch(url, fetchFn = fetch, { sleep = defaultSleep } = {}) {
  let res = await fetchFn(url, { headers: HEADERS });
  for (let attempt = 0; attempt < 2 && res.status === 429; attempt++) {
    // Number(null) and Number('') are 0, so test the raw header: only a plain
    // non-negative number of seconds counts. An HTTP date, a negative or no header backs off.
    const raw = res.headers?.get?.('retry-after');
    const seconds = typeof raw === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(raw) ? Number(raw) : null;
    const wait = seconds !== null ? seconds * 1000 : 500 * 2 ** attempt;
    await sleep(Math.min(wait, RETRY_CAP_MS));
    res = await fetchFn(url, { headers: HEADERS });
  }
  return res;
}

// Plain text of a JATS block. Block ends become newlines, table cells are separated by
// spaces, so section titles, paragraphs and tables stay readable.
function blockText(xml) {
  const marked = xml
    .replace(/<sup>([\s\S]*?)<\/sup>/g, '^$1')
    .replace(/<sub>([\s\S]*?)<\/sub>/g, '_$1')
    // A citation number must not join the figure before it: "35%<xref>12</xref>"
    // would read "35%12". A space keeps the two numbers apart.
    .replace(/<xref\b[^>]*\bref-type="bibr"[^>]*>/g, ' ')
    .replace(/<\/(?:p|title|caption|label|tr|list-item|sec|fig|table-wrap)>/g, '\n')
    .replace(/<\/(?:td|th)>/g, ' ')
    .replace(/<br\s*\/?>/g, '\n');
  return decode(marked.replace(/<[^>]+>/g, ''))
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Fetch the open-access full text of a PMC article. Returns { status, text }:
 * 'fetched' with the plain text of the article body, 'not_open_access' when the
 * record has no body (a paper PMC holds only as a citation), 'unavailable' on any error.
 * Never throws.
 */
export async function fetchPmcFullText(pmcid, fetchFn = fetch, opts = {}) {
  const digits = String(pmcid || '').replace(/^PMC/i, '');
  if (!/^\d+$/.test(digits)) return { status: 'unavailable', text: '' };
  try {
    const res = await eutilsFetch(`${EUTILS}/efetch.fcgi?db=pmc&id=${digits}&retmode=xml`, fetchFn, opts);
    if (!res.ok) return { status: 'unavailable', text: '' };
    const xml = await res.text();
    const body = xml.match(/<body(?:\s[^>]*)?>([\s\S]*?)<\/body>/)?.[1];
    // Some JATS files keep tables and figures in <floats-group> after </body>. Tables hold
    // the numbers a fact check needs, so add them. The reference list and back matter stay out.
    const floats = xml.match(/<floats-group(?:\s[^>]*)?>([\s\S]*?)<\/floats-group>/)?.[1];
    const bodyText = body ? blockText(body) : '';
    const out = bodyText && floats ? `${bodyText}\n\n${blockText(floats)}`.trim() : bodyText;
    return out ? { status: 'fetched', text: out } : { status: 'not_open_access', text: '' };
  } catch {
    return { status: 'unavailable', text: '' };
  }
}

/** Fetch records for PMIDs. Returns { [pmid]: record }. Never throws: a failure returns {}. */
export async function fetchPubMedRecords(pmids, fetchFn = fetch, opts = {}) {
  const ids = [...new Set((pmids || []).map(String).filter(p => /^\d+$/.test(p)))];
  if (!ids.length) return {};
  try {
    const res = await eutilsFetch(`${EUTILS}/efetch.fcgi?db=pubmed&id=${ids.join(',')}&retmode=xml`, fetchFn, opts);
    if (!res.ok) return {};
    const xml = await res.text();
    const out = {};
    for (const m of xml.matchAll(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/g)) {
      const rec = parsePubmedArticle(m[0]);
      if (rec.pmid) out[rec.pmid] = rec;
    }
    return out;
  } catch {
    return {};
  }
}

/** Find the PMID for a DOI. Returns '' when there is no single match. */
export async function pmidFromDoi(doi, fetchFn = fetch, opts = {}) {
  if (!doi) return '';
  try {
    const res = await eutilsFetch(`${EUTILS}/esearch.fcgi?db=pubmed&term=${encodeURIComponent(`${doi}[AID]`)}&retmode=json`, fetchFn, opts);
    if (!res.ok) return '';
    const ids = (await res.json()).esearchresult?.idlist ?? [];
    return ids.length === 1 ? String(ids[0]) : '';
  } catch {
    return '';
  }
}

/** Pull a PMID out of a paper's url field (pubmed.ncbi.nlm.nih.gov/<pmid>/). */
export function pmidFromUrl(url) {
  return String(url || '').match(/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/)?.[1] ?? '';
}
