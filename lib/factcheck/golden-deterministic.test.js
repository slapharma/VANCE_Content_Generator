import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parsePubmedArticle, fetchPmcFullText } from '../sources/pubmed-record.js';
import { runFactCheck } from './gate.js';

// The golden set is local data and is not in git. Set GOLDEN_DIR to its folder to run these checks.
// Without GOLDEN_DIR the file reports one skipped test with the reason. With GOLDEN_DIR set, a
// missing or unreadable folder is a failure, not a skip.
//
// Only the deterministic checks run here (citation, numbers). The verifier is not called, so the
// claims and title areas are not checked. No article text is printed.

const DIR = process.env.GOLDEN_DIR;
const SKIP = DIR ? false : 'GOLDEN_DIR is not set: point it at the local golden set folder to run these checks';
const DETERMINISTIC = [1, 4, 6, 7];

function read(rel) {
  return fs.readFileSync(path.join(DIR, rel), 'utf8');
}

// The same citation lines lib/sources/title-lookup.js writes. Copied here because the eval script
// that holds the original builds its packet at import time and cannot be imported.
function citationLines(rec) {
  return [
    `Title: ${rec.title}`,
    rec.authors?.length ? `Authors: ${rec.authors.join(', ')}` : '',
    rec.journal ? `Journal: ${rec.journal}` : '',
    rec.year ? `Year: ${rec.year}` : '',
    rec.volume ? `Volume: ${rec.volume}` : '',
    rec.issue ? `Issue: ${rec.issue}` : '',
    rec.pages ? `Pages: ${rec.pages}` : '',
    `PMID: ${rec.pmid}`,
    rec.doi ? `DOI: ${rec.doi}` : '',
  ].filter(Boolean).join('\n');
}

// Builds the packet the way scripts/factcheck-eval.mjs does, from the PubMed XML and the PMC XML.
async function buildPacket(fixture) {
  const xml = read(`sources/pubmed_${fixture.sourcePmid}.xml`);
  const block = xml.match(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/)?.[0];
  assert.ok(block, `no PubmedArticle in pubmed_${fixture.sourcePmid}.xml`);
  const rec = parsePubmedArticle(block);
  const citation = citationLines(rec);
  const packet = {
    version: 1, kind: 'pubmed', sourceType: 'bibliography', title: rec.title, url: null,
    doi: rec.doi || null, pmid: rec.pmid, pmcid: fixture.sourcePmcid || null,
    citation, abstract: rec.abstract, rawText: `CITATION RECORD:\n${citation}\n\nABSTRACT:\n${rec.abstract}`,
    fullText: null, fullTextStatus: fixture.sourcePmcid ? null : 'no_pmcid', fetchedAt: new Date().toISOString(),
  };
  if (fixture.sourcePmcid) {
    const pmcXml = read(`sources/pmc_${fixture.sourcePmcid}.xml`);
    const stub = async () => ({ ok: true, status: 200, text: async () => pmcXml, headers: { get: () => null } });
    const { status, text } = await fetchPmcFullText(fixture.sourcePmcid, stub);
    packet.fullTextStatus = status;
    packet.fullText = status === 'fetched' ? text : null;
  }
  return packet;
}

const fixtures = DIR ? JSON.parse(read('manifest.json')).articles : [];

if (!fixtures.length) {
  test('golden set: deterministic checks', { skip: SKIP }, () => {});
}

// One test per fixture. Generated from the manifest at load time, so each fixture is its own test.
for (const fx of fixtures) {
  test(`deterministic checks on ${fx.file} (${fx.variant}) find the expected defects`, async () => {
    const article = JSON.parse(read(fx.file));
    const packet = await buildPacket(fx);
    const report = await runFactCheck({
      item: { title: article.title, body: article.body, category: article.category },
      packet,
      skipVerifierReason: 'deterministic checks only',
    });
    const found = report.checks.filter(c => c.result === 'fail' && DETERMINISTIC.includes(c.defect)).map(c => c.defect);
    const expected = (fx.defects || []).filter(d => DETERMINISTIC.includes(d));

    if (fx.variant === 'good') {
      assert.deepEqual(found, [], 'a good version must have no deterministic fail');
    } else {
      const missing = expected.filter(d => !found.includes(d));
      assert.deepEqual(missing, [], `expected defect classes not found; found ${JSON.stringify([...new Set(found)])}`);
    }
  });
}
