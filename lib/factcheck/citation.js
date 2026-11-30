// lib/factcheck/citation.js
//
// Defect 1, "wrong paper cited". Deterministic: compares the article's reference with the
// source packet's citation record. A pure function of (article, packet).
//
// The generator once copied a reference from memory and cited a different paper by the same
// group. The DOI, PMID, first author, year and journal of the body must match the packet.

import { fold, words, clip } from './text.js';
import { classifyLines, volumeRef } from './lines.js';

const EXCERPT = 300;

const STOP = new Set(['of', 'and', 'the', 'for', 'in', 'on', 'a', 'an', 'to', 'de', 'la', 'et', 'der', 'und']);

const DOI_AT = /10\.\d{4,9}\/[^\s<>"'\]]{1,200}/g;
const PMID_AT = /\bPMID\b\s{0,3}:?\s{0,3}(\d{4,9})\b/gi;
const PUBMED_URL = /pubmed\.ncbi\.nlm\.nih\.gov\/(\d{4,9})/gi;

/** Parse the "Label: value" lines the source packet's citation text holds. */
export function parseCitation(citation) {
  const out = {};
  for (const raw of String(citation || '').split('\n')) {
    const at = raw.indexOf(':');
    if (at < 1) continue;
    const label = raw.slice(0, at).trim().toLowerCase();
    const value = raw.slice(at + 1).trim();
    if (value && ['title', 'authors', 'journal', 'year', 'volume', 'issue', 'pages', 'pmid', 'doi'].includes(label) && !(label in out)) {
      out[label] = value;
    }
  }
  return out;
}

/** "Di Paolo MC" -> "Di Paolo". The initials are the last token when it is 1 to 4 capital letters. */
export function surnameOf(author) {
  const tokens = String(author || '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && /^[A-Z]{1,4}$/.test(tokens[tokens.length - 1])) tokens.pop();
  return tokens.join(' ');
}

/** A DOI with the trailing sentence punctuation and any resolver prefix removed, lower case. */
export function cleanDoi(doi) {
  let d = String(doi || '').trim().toLowerCase();
  const at = d.indexOf('10.');
  if (at > 0) d = d.slice(at);
  return d.replace(/[\s.,;:)\]}>*_"'`]+$/, '');
}

/**
 * Lines that hold a reference: the lines under a "Reference(s)" heading, plus any line that has
 * the shape of a journal citation (see volumeRef in lines.js). Exported for numbers.js and
 * sentences.js, which skip them. The classification itself is in lines.js, so all three agree.
 */
export function referenceLines(body) {
  const section = [];
  const shaped = [];
  for (const l of classifyLines(body)) {
    if (l.kind !== 'reference') continue;
    (l.via === 'section' ? section : shaped).push(l.text);
  }
  return { section, shaped, all: [...section, ...shaped] };
}

function lineWith(body, needle) {
  const lines = String(body || '').split('\n');
  const hit = lines.find(l => l.includes(needle));
  return clip((hit || needle).trim(), EXCERPT);
}

function result(id, res, defect, detail, excerpt = null) {
  return { id, area: 'citation', result: res, defect, detail, quote: null, excerpt: excerpt ? clip(excerpt, EXCERPT) : null };
}

// Apostrophes are dropped on both sides before the words are split, so "Crohn's" and the
// abbreviation "Crohns" both become "crohns". The curly marks are built from code points.
const APOSTROPHES = new RegExp("['`" + String.fromCharCode(0x2019) + String.fromCharCode(0x2018) + String.fromCharCode(0xb4) + ']', 'g');
const dropApostrophes = s => String(s || '').replace(APOSTROPHES, '');

/** Do the words of an abbreviated journal name ("Dig Dis Sci") fit the full name in the packet? */
export function journalMatches(line, packetJournal) {
  let full = String(packetJournal || '').replace(/\([^)]*\)/g, ' ');
  const colon = full.indexOf(' : ');
  if (colon > 0) full = full.slice(0, colon);
  const sig = fold(dropApostrophes(full)).split(/[^a-z0-9]+/).filter(w => w && !STOP.has(w));
  if (!sig.length) return true; // nothing to compare
  // Stop words are dropped on both sides, so "Journal of Test Medicine" matches itself.
  const toks = fold(dropApostrophes(line)).split(/[^a-z0-9]+/).filter(w => w && !STOP.has(w));
  // A run of consecutive tokens, each the start of the matching journal word. A line that
  // writes the full name matches too, because a word is the start of itself.
  for (let i = 0; i + sig.length <= toks.length; i++) {
    let ok = true;
    for (let j = 0; j < sig.length; j++) {
      const t = toks[i + j];
      if (!(sig[j].startsWith(t) || t.startsWith(sig[j]))) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

/**
 * @param {{title?: string, body?: string}} article
 * @param {object} packet  the source packet
 * @returns {Array} check results
 */
export function checkCitation(article, packet) {
  const body = String(article?.body || '');
  if (!packet || packet.kind !== 'pubmed') {
    return [result('citation.not_applicable', 'note', null, 'The source is not a PubMed record, so the citation is not compared.')];
  }
  const cit = parseCitation(packet.citation);
  const packetDoi = cleanDoi(packet.doi || cit.doi);
  const packetPmid = String(packet.pmid || cit.pmid || '').trim();
  const checks = [];

  // 1. DOIs in the body.
  const bodyDois = [...new Set([...body.slice(0, 400000).matchAll(DOI_AT)].map(m => cleanDoi(m[0])))].filter(Boolean);
  if (packetDoi) {
    const wrong = bodyDois.filter(d => d !== packetDoi);
    if (wrong.length) {
      checks.push(result('citation.doi', 'fail', 1, `The article cites DOI ${wrong[0]}. The source paper's DOI is ${packetDoi}.`, lineWith(body, wrong[0])));
    } else if (bodyDois.length) {
      checks.push(result('citation.doi', 'pass', null, 'The DOI in the article is the source paper\'s DOI.'));
    }
  }

  // 2. PMIDs in the body.
  const bodyPmids = [...new Set([...body.slice(0, 400000).matchAll(PMID_AT), ...body.slice(0, 400000).matchAll(PUBMED_URL)].map(m => m[1]))];
  if (packetPmid) {
    const wrong = bodyPmids.filter(p => p !== packetPmid);
    if (wrong.length) {
      checks.push(result('citation.pmid', 'fail', 1, `The article cites PMID ${wrong[0]}. The source paper's PMID is ${packetPmid}.`, lineWith(body, wrong[0])));
    } else if (bodyPmids.length) {
      checks.push(result('citation.pmid', 'pass', null, 'The PMID in the article is the source paper\'s PMID.'));
    }
  }

  // 3. First author, year, journal in the reference lines.
  const refs = referenceLines(body);
  const authors = String(cit.authors || '').split(',').map(a => a.trim()).filter(Boolean);
  const surname = surnameOf(authors[0]);
  if (!refs.all.length) {
    checks.push(result('citation.reference', 'note', null, 'The article has no reference line to compare with the source paper.'));
    return withComparisonFlag(checks);
  }
  // The primary reference lines are the section under the heading when there is one.
  const primary = refs.section.length ? refs.section : refs.shaped;
  if (surname) {
    const needle = words(surname);
    const own = primary.find(l => words(l).includes(needle)) || refs.all.find(l => words(l).includes(needle));
    if (!own) {
      checks.push(result('citation.author', 'fail', 1,
        `The reference does not name the source paper's first author (${surname}). It cites a different paper.`, primary[0] || refs.all[0]));
    } else {
      checks.push(result('citation.author', 'pass', null, `The reference names the first author (${surname}).`));
      // Year and journal are compared on the line that names the author.
      const ym = volumeRef(own);
      const year = String(packet.year || cit.year || '').trim();
      const volume = String(cit.volume || '').trim();
      const yearBad = !!(ym && year && ym.year !== year);
      const volBad = !!(ym && volume && ym.volume !== volume);
      const journalBad = !!(cit.journal && !journalMatches(own, cit.journal));
      // The first author matches, so a wrong paper can still be a different paper by the same
      // group. It is a fail when the year and the volume both differ, or when the journal does
      // not match and the year or the volume differs.
      if ((yearBad && volBad) || (journalBad && (yearBad || volBad))) {
        checks.push(result('citation.journal_year', 'fail', 1,
          `The reference gives ${ym.year};${ym.volume}${journalBad ? ' and a journal that does not match' : ''}. The source paper is ${year}${volume ? `;${volume}` : ''}${cit.journal ? `, ${cit.journal}` : ''}.`, own));
      } else if (yearBad || journalBad || volBad) {
        checks.push(result('citation.journal_year', 'note', null,
          `The reference differs from the source record in ${[yearBad && 'year', volBad && 'volume', journalBad && 'journal'].filter(Boolean).join(', ')}. The first author matches, so this may be a form of the journal name or an online date.`, own));
      } else {
        checks.push(result('citation.journal_year', 'pass', null, 'The reference year, volume and journal match the source record.'));
      }
    }
  }
  return withComparisonFlag(checks);
}

/**
 * The citation area counts as checked only when a real comparison ran: at least one DOI, PMID,
 * author or journal check gave a pass or a fail. When none did (no reference line and no DOI or
 * PMID in the article, or a packet with nothing to compare with), a note with the id
 * "citation.not_compared" is added, and the gate maps it to "not_checked".
 */
function withComparisonFlag(checks) {
  if (checks.some(c => c.result === 'pass' || c.result === 'fail')) return checks;
  return [...checks, result('citation.not_compared', 'note', null, 'No citation comparison could run: the article or the source record has nothing to compare.')];
}
