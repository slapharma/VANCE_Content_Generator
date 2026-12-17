// lib/factcheck/references.js
//
// The "light" check level has no source article, so the text checks do not apply. This module
// gives such an article one real check instead: every reference it lists is looked up in PubMed
// (by its PMID, or by its DOI), and the reference is compared with the record that comes back.
// The comparison is checkCitation (citation.js), so the rules are the same as for a source paper:
// a wrong DOI or PMID, a different first author, or a different year, volume and journal fails.
//
// What it never does: a reference that PubMed cannot answer for is NOT a failure. A DOI that is not
// in PubMed (a book, a preprint, a web page) or a PubMed outage gives a note. If every lookup fails
// because PubMed did not answer, the citation area is "not_checked", so the article does not pass
// without a look. The check never throws.

import { eutilsFetch, parsePubmedArticle, EUTILS } from '../sources/pubmed-record.js';
import { checkCitation, cleanDoi, surnameOf } from './citation.js';
import { classifyLines } from './lines.js';
import { clip, words } from './text.js';

export const MAX_REFERENCES = 25;
const BUDGET_MS = 40000;
// NCBI allows 3 requests a second without a key: wait between DOI lookups, and stop a request
// that hangs, so one slow answer cannot hold the whole check.
const PAUSE_MS = 350;
const REQUEST_TIMEOUT_MS = 8000;
const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms));

const DOI_IN = /10\.\d{4,9}\/[^\s<>"'\]]{1,200}/;
const PMID_IN = /\bPMID\b\s{0,3}:?\s{0,3}(\d{4,9})\b/i;
const PMID_URL = /pubmed\.ncbi\.nlm\.nih\.gov\/(\d{4,9})/i;
const YEAR_AT = /\b(?:19|20)\d{2}\b/;

/**
 * A reference line can be compared when it names its authors BEFORE the year. A wrapped line that
 * holds only the year, volume and DOI ("2025;22(4):511-524. doi:...") has no author to compare, so
 * it must not be judged: it would "not name the first author".
 */
function hasAuthorsBeforeYear(line) {
  const m = YEAR_AT.exec(line);
  if (!m) return false;
  return line.slice(0, m.index).replace(/[^\p{L}]/gu, '').length >= 5;
}

const STARTS_WITH_YEAR = /^\s{0,3}(?:19|20)\d{2}\b/;
// A line that holds only an identifier: "doi:10.1080/...", "PMID: 123", "https://doi.org/...".
const IDENTIFIER_ONLY = /^\s{0,3}(?:doi\s?:?\s?|pmid\s?:?\s?|https?:\/\/(?:dx\.)?doi\.org\/)\S{4,250}\s{0,3}$/i;
// Authors then a journal name, with no year yet: "Smith J, Lee K. Journal of Tests."
const AUTHORS_ONLY = /^\s{0,3}(?:[*_>\-\d.)\]]{0,6}\s?)\p{Lu}[^\s,.;:()\d]{1,30}\s\p{Lu}{1,3}[,.]/u;

/**
 * The references of a body, one text each, in the order they stand. A reference that was wrapped
 * over two or three lines is joined: a line with no year yet takes the next line, and a line that
 * starts with a year continues the line before it. A blank line or any other kind of line ends one.
 */
export function referenceEntries(body) {
  const out = [];
  const lines = classifyLines(body);
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.kind !== 'reference') { if (cur !== null) out.push(cur); cur = null; continue; }
    const t = l.text.trim();
    if (!t) continue;
    // A line with no year yet takes the next line, unless that line starts a new reference (it
    // begins with an author). Otherwise "CDC. IBD basics. https://cdc.gov" would swallow the next one.
    const continues = cur !== null && cur.length + t.length < 900
      && (STARTS_WITH_YEAR.test(t) || IDENTIFIER_ONLY.test(t) || (!YEAR_AT.test(cur) && !AUTHORS_ONLY.test(t)));
    if (continues) { cur += ` ${t}`; continue; }
    if (cur !== null) out.push(cur);
    cur = t;
    // Under a "References" heading the line with the authors is not itself a reference (it holds
    // no year), so only the year line is seen here. Take the authors line just above it.
    const prev = i > 0 ? lines[i - 1] : null;
    if (STARTS_WITH_YEAR.test(t) && prev && prev.kind === 'content' && AUTHORS_ONLY.test(prev.text) && prev.text.length < 400 && !prev.text.includes('%')) {
      cur = `${prev.text.trim()} ${t}`;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

/**
 * The text of the first author of a reference: from the start of the line up to the first initials
 * that follow a name ("Smith K," or "Banaszak, M."). checkCitation accepts the surname ANYWHERE in
 * the line, so "Smith K, Leibovitzh H." would pass for a record whose first author is Leibovitzh.
 */
function firstAuthorChunk(line) {
  const m = /\s\p{Lu}{1,3}[,.;]|,\s\p{Lu}\./u.exec(line);
  return m ? line.slice(0, m.index + m[0].length) : line.slice(0, 60);
}

/**
 * Does the first-author part of the reference name the record's first author? PubMed gives a
 * compound surname whole ("Garcia Lopez M") and a reference often writes one part ("Garcia M"),
 * so one word of the surname is enough. A word of fewer than 3 letters ("de", "van") does not count.
 */
function writtenSurname(line, surname) {
  if (!surname) return '';
  const chunk = words(firstAuthorChunk(line));
  const all = words(surname).trim().split(' ');
  const parts = all.filter(p => p.length >= 3);
  return (parts.length ? parts : all).find(p => chunk.includes(` ${p} `)) || '';
}

/** The identifiers one reference line holds. */
export function identifiers(line) {
  const text = String(line || '').slice(0, 2000);
  const doi = DOI_IN.exec(text);
  const pmid = PMID_IN.exec(text) || PMID_URL.exec(text);
  return { doi: doi ? cleanDoi(doi[0]) : '', pmid: pmid ? pmid[1] : '' };
}

/** DOI -> PMID. { status: 'found', pmid } | { status: 'none' } | { status: 'error' } */
async function doiToPmid(doi, fetchFn) {
  try {
    const url = `${EUTILS}/esearch.fcgi?db=pubmed&term=${encodeURIComponent(`${doi}[AID]`)}&retmode=json`;
    const res = await eutilsFetch(url, fetchFn);
    if (!res.ok) return { status: 'error' };
    const ids = (await res.json())?.esearchresult?.idlist ?? [];
    // Zero or several matches: PubMed does not name one paper for this DOI.
    return ids.length === 1 ? { status: 'found', pmid: String(ids[0]) } : { status: 'none' };
  } catch {
    return { status: 'error' };
  }
}

/** PMIDs -> records. { ok: boolean, records: { [pmid]: record } }. ok is false when PubMed did not answer. */
async function recordsFor(pmids, fetchFn) {
  const ids = [...new Set(pmids.filter(p => /^\d+$/.test(p)))];
  if (!ids.length) return { ok: true, records: {} };
  try {
    const res = await eutilsFetch(`${EUTILS}/efetch.fcgi?db=pubmed&id=${ids.join(',')}&retmode=xml`, fetchFn);
    if (!res.ok) return { ok: false, records: {} };
    const xml = await res.text();
    const records = {};
    for (const m of String(xml).matchAll(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/g)) {
      const rec = parsePubmedArticle(m[0]);
      if (rec.pmid) records[rec.pmid] = rec;
    }
    return { ok: true, records };
  } catch {
    return { ok: false, records: {} };
  }
}

/** A source packet that checkCitation can read, built from a PubMed record. */
function packetFromRecord(rec) {
  const citation = [
    `Authors: ${rec.authors.join(', ')}`,
    `Journal: ${rec.journal}`,
    rec.year ? `Year: ${rec.year}` : '',
    rec.volume ? `Volume: ${rec.volume}` : '',
    rec.issue ? `Issue: ${rec.issue}` : '',
    rec.pages ? `Pages: ${rec.pages}` : '',
    `PMID: ${rec.pmid}`,
    rec.doi ? `DOI: ${rec.doi}` : '',
  ].filter(Boolean).join('\n');
  return { kind: 'pubmed', pmid: rec.pmid, doi: rec.doi, year: rec.year, citation };
}

const reword = s => String(s || '').replace(/\bsource paper's\b/g, "PubMed record's").replace(/\bsource paper\b/g, 'PubMed record');

function ck(id, result, defect, detail, excerpt = null) {
  return { id, area: 'citation', result, defect, detail: reword(detail), quote: null, excerpt: excerpt ? clip(excerpt, 300) : null };
}

/**
 * @param {{title?: string, body?: string}} article
 * @param {{ fetchFn?: Function, budgetMs?: number, now?: () => number }} [opts]
 * @returns {Promise<{ checks: object[], area: 'checked'|'not_checked'|'not_applicable' }>}
 */
export async function checkReferences(article, { fetchFn: baseFetch = fetch, budgetMs = BUDGET_MS, now = Date.now, pauseMs = PAUSE_MS } = {}) {
  try {
    // Every request has its own time limit: a hung answer is an error, never a wait without end.
    const fetchFn = (url, opts) => baseFetch(url, { ...opts, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const started = now();
    const seen = new Set();
    const lines = referenceEntries(article?.body).filter(l => !seen.has(l) && seen.add(l));
    if (!lines.length) return { checks: [], area: 'not_applicable' };

    const checks = [];
    const omitted = Math.max(0, lines.length - MAX_REFERENCES);
    const work = lines.slice(0, MAX_REFERENCES).map(line => ({ line, ...identifiers(line), rec: null }));
    let unverified = 0;
    let firstUnverified = null;
    let unreachable = false;
    const skip = w => { unverified++; if (!firstUnverified) firstUnverified = w.line; };

    // 1. A PMID in the line is used as it is. A DOI is looked up once, within the time budget.
    let looked = 0;
    let identified = 0; // references that carry a DOI or a PMID: each one is a promise the check must keep
    for (const w of work) {
      if (!hasAuthorsBeforeYear(w.line) || (!w.pmid && !w.doi)) { w.skip = true; continue; }
      identified++;
      w.fromLine = !!w.pmid;
      if (w.pmid) continue;
      if (now() - started > budgetMs) { w.skip = true; unreachable = true; continue; }
      if (looked++ > 0 && pauseMs > 0) await sleepMs(pauseMs);
      const r = await doiToPmid(w.doi, fetchFn);
      if (r.status === 'found') w.pmid = r.pmid;
      else { w.skip = true; if (r.status === 'error') unreachable = true; }
    }

    // 2. One request for all the records.
    const got = await recordsFor(work.filter(w => !w.skip).map(w => w.pmid), fetchFn);
    if (!got.ok) unreachable = true;

    // 3. Compare each reference with its record.
    let verified = 0;
    let failed = 0;
    for (const w of work) {
      if (w.skip) { skip(w); continue; }
      const rec = got.records[w.pmid];
      // PubMed answered but holds no record for a PMID the article wrote: that paper does not exist.
      if (!rec && got.ok && w.fromLine) {
        failed++;
        checks.push(ck('citation.pmid', 'fail', 1, `The article cites PMID ${w.pmid}. PubMed has no record with that number.`, w.line));
        continue;
      }
      if (!rec || !rec.authors.length) { skip(w); continue; }
      // The record's first author must be the FIRST author of the reference, not any author in it.
      // checkCitation accepts the surname anywhere in the line and needs the whole compound surname,
      // so it gets the part of the surname the reference writes, and the position check is made here.
      const surname = surnameOf(rec.authors[0]);
      const written = writtenSurname(w.line, surname);
      const out = checkCitation({ body: w.line }, packetFromRecord({ ...rec, authors: [written || surname, ...rec.authors.slice(1)] }));
      const fails = out.filter(c => c.result === 'fail');
      if (surname && !written && !fails.some(c => c.id === 'citation.author')) {
        fails.push({ id: 'citation.author', result: 'fail', defect: 1, excerpt: w.line,
          detail: `The reference does not name the source paper's first author (${surname}) first. It cites a different paper.` });
      }
      if (fails.length) {
        failed++;
        for (const c of fails) checks.push(ck(c.id, 'fail', c.defect ?? 1, c.detail, c.excerpt || w.line));
        continue;
      }
      // A real comparison ran when the author check passed. Anything else is a note, not a pass.
      if (out.some(c => c.id === 'citation.author' && c.result === 'pass')) {
        verified++;
        for (const c of out) if (c.result === 'note' && c.id === 'citation.journal_year') checks.push(ck(c.id, 'note', null, c.detail, c.excerpt || w.line));
      } else {
        skip(w);
      }
    }

    if (verified > 0) {
      checks.push(ck('citation.references_verified', 'pass', null,
        `${verified} reference${verified === 1 ? '' : 's'} looked up in PubMed. The first author, year and journal match${failed ? ` (${failed} more did not: see the fails above)` : ''}.`));
    }
    if (unverified > 0 || omitted > 0) {
      const total = unverified + omitted;
      checks.push(ck('citation.references_unverified', 'note', null,
        `${total} reference${total === 1 ? '' : 's'} could not be checked in PubMed: no DOI or PMID, no matching record, or PubMed did not answer${omitted ? ` (only the first ${MAX_REFERENCES} are looked up)` : ''}.`,
        firstUnverified));
    }

    // Fail closed. A fail blocks by itself. Otherwise the area is checked only when PubMed answered
    // for every reference and at least one matched. A reference with a DOI or PMID that nothing
    // could confirm (a made-up DOI looks the same as a book DOI) leaves the area not checked.
    let area = 'not_applicable';
    if (failed > 0) area = 'checked';
    else if (unreachable || (identified > 0 && verified === 0)) area = 'not_checked';
    else if (verified > 0) area = 'checked';
    return { checks, area };
  } catch (err) {
    // Never throws, never passes: the area is not checked.
    return { checks: [ck('citation.references_unverified', 'note', null, `The references could not be checked: ${clip(err?.message || 'error', 100)}.`)], area: 'not_checked' };
  }
}
