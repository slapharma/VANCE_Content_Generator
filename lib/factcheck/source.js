// lib/factcheck/source.js
//
// The "source packet": what an article was written from, saved beside the article
// so a later fact check has something to compare it with. Before this, the DOI,
// PMID, abstract and source text were gone once generation finished.
//
// A packet is data. Its text came from a web page, a file or a paper, so it is never
// run, and no KV key is built from it. The only key is made from the content id the
// server created.

import { kv } from '../kv.js';
import { fetchPubMedRecords, fetchPmcFullText, pmidFromUrl } from '../sources/pubmed-record.js';

export const SOURCE_KEY = contentId => `factcheck:source:${contentId}`;

export const PACKET_KINDS = ['pubmed', 'text', 'manual', 'none'];
export const FULLTEXT_STATUSES = ['fetched', 'not_open_access', 'no_pmcid', 'unavailable', 'not_applicable'];

const MAX = { rawText: 300000, fullText: 300000, abstract: 20000, citation: 4000, short: 1000, reason: 200 };
const ATTACH_TIMEOUT_MS = 8000;

// A run of 4 articles is sized to fit the 300 s function limit with no spare time.
// The full-text lookup is optional, so a run that is already this old skips it.
export const FULLTEXT_RUN_BUDGET_MS = 200000;

/** True while a run that started at `startedAtMs` still has time for a full-text lookup. */
export function withinFullTextBudget(startedAtMs, nowMs = Date.now()) {
  return Number.isFinite(startedAtMs) && nowMs - startedAtMs < FULLTEXT_RUN_BUDGET_MS;
}

const str = (v, max) => {
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
};

// "CITATION RECORD:\n...\n\nABSTRACT:\n..." as built by bibliography.js and title-lookup.js.
// No regex over the whole text: source text is untrusted, and a regex here took
// quadratic time on a long run of blank lines. This reads line by line, once.
function splitCitationRecord(rawText) {
  const none = { citation: null, abstract: null };
  const HEAD = 'CITATION RECORD:';
  const text = String(rawText || '').trimStart();
  if (!text.startsWith(HEAD)) return none;
  const lines = text.slice(HEAD.length).split('\n');
  // The header stands alone on its line.
  if (lines[0].trim() !== '') return none;
  const at = lines.findIndex((line, i) => i >= 1 && line.trim() === 'ABSTRACT:');
  if (at < 0) return none;
  return {
    citation: lines.slice(1, at).join('\n').trim() || null,
    abstract: lines.slice(at + 1).join('\n').trim() || null,
  };
}

function fromCitation(citation, label) {
  return citation?.match(new RegExp(`^${label}:\\s*(\\S+)\\s*$`, 'm'))?.[1] ?? '';
}

/**
 * Make a packet from an automation source item (the item as generation finally used
 * it, after any title lookup). Pure. Missing fields are null.
 */
export function buildSourcePacket(item, { kind } = {}) {
  const it = item || {};
  const rawText = typeof it.rawText === 'string' && it.rawText.trim() ? it.rawText.slice(0, MAX.rawText) : null;
  const { citation, abstract } = splitCitationRecord(rawText);
  const isPaper = it.sourceType === 'bibliography' || !!it.bibPaper;

  const doi = str(it.bibPaper?.doi, MAX.short) || str(fromCitation(citation, 'DOI'), MAX.short);
  const pmidRaw = String(it.bibPaper?.pmid || '') || pmidFromUrl(it.url) || fromCitation(citation, 'PMID');
  const pmid = /^\d+$/.test(pmidRaw) ? pmidRaw : null;

  let k = kind;
  if (!PACKET_KINDS.includes(k)) k = !rawText ? 'none' : (isPaper || pmid) ? 'pubmed' : 'text';

  const packet = {
    version: 1,
    kind: k,
    sourceType: str(it.sourceType, 50),
    title: str(it.title, MAX.short),
    url: str(it.url, MAX.short),
    doi,
    pmid,
    pmcid: null,
    citation,
    abstract,
    rawText,
    fullText: null,
    fullTextStatus: k === 'pubmed' && pmid ? null : 'not_applicable',
    fetchedAt: new Date().toISOString(),
  };
  if (k === 'none') {
    packet.reason = !rawText && it.titleOnly === true ? 'title_only' : 'no_source_text';
  }
  return packet;
}

/**
 * Validate and clamp a packet that came in a request body. Accepts only the known
 * fields. Returns null for anything that is not a plain object. Never throws.
 */
export function normaliseSourcePacket(input) {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const kind = PACKET_KINDS.includes(input.kind) ? input.kind : 'none';
    const pmid = typeof input.pmid === 'string' || typeof input.pmid === 'number' ? String(input.pmid).trim() : '';
    const pmcRaw = typeof input.pmcid === 'string' ? input.pmcid.trim() : '';
    const fetched = typeof input.fetchedAt === 'string' ? new Date(input.fetchedAt) : null;
    const packet = {
      version: 1,
      kind,
      sourceType: str(input.sourceType, 50),
      title: str(input.title, MAX.short),
      url: str(input.url, MAX.short),
      doi: str(input.doi, MAX.short),
      pmid: /^\d{1,12}$/.test(pmid) ? pmid : null,
      pmcid: /^PMC\d{1,12}$/.test(pmcRaw) ? pmcRaw : null,
      citation: str(input.citation, MAX.citation),
      abstract: str(input.abstract, MAX.abstract),
      rawText: str(input.rawText, MAX.rawText),
      fullText: str(input.fullText, MAX.fullText),
      fullTextStatus: FULLTEXT_STATUSES.includes(input.fullTextStatus) ? input.fullTextStatus : null,
      fetchedAt: fetched && !Number.isNaN(fetched.getTime()) ? fetched.toISOString() : new Date().toISOString(),
    };
    if (kind === 'none') packet.reason = str(input.reason, MAX.reason) || 'not_supplied';
    return packet;
  } catch {
    return null;
  }
}

export async function saveSourcePacket(contentId, packet, kvClient = kv) {
  if (typeof contentId !== 'string' || !contentId) throw new Error('saveSourcePacket needs a content id');
  await kvClient.set(SOURCE_KEY(contentId), packet);
}

export async function loadSourcePacket(contentId, kvClient = kv) {
  if (typeof contentId !== 'string' || !contentId) return null;
  return (await kvClient.get(SOURCE_KEY(contentId))) ?? null;
}

async function findFullText(packet, fetchFn, opts) {
  let pmcid = packet.pmcid;
  if (!pmcid) {
    const rec = (await fetchPubMedRecords([packet.pmid], fetchFn, opts))[packet.pmid];
    if (!rec) return { status: 'unavailable', pmcid: null, text: null };
    pmcid = rec.pmcid || null;
  }
  if (!pmcid) return { status: 'no_pmcid', pmcid: null, text: null };
  const { status, text } = await fetchPmcFullText(pmcid, fetchFn, opts);
  return { status, pmcid, text: status === 'fetched' ? text : null };
}

/**
 * Add the PMC full text to a packet that has a PMID. Returns a new packet; never
 * throws. A failure sets a status and leaves fullText null. It waits at most
 * `timeoutMs` (default 8 s) in total, so generation is never held up for long.
 */
export async function attachFullText(packet, fetchFn = fetch, { timeoutMs = ATTACH_TIMEOUT_MS, ...opts } = {}) {
  if (!packet || typeof packet !== 'object') return packet;
  if (!packet.pmid) return { ...packet, fullText: null, fullTextStatus: 'not_applicable' };
  let timer;
  try {
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ status: 'unavailable', pmcid: null, text: null }), timeoutMs); });
    const found = await Promise.race([findFullText(packet, fetchFn, opts), timeout]);
    return { ...packet, pmcid: found.pmcid || packet.pmcid || null, fullText: found.text, fullTextStatus: found.status };
  } catch {
    return { ...packet, fullText: null, fullTextStatus: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
