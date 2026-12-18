import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parsePubmedArticle, fetchPmcFullText } from '../sources/pubmed-record.js';
import { runFactCheck, applyVerdict } from './gate.js';
import { checkableSentences } from './sentences.js';
import { correctArticle } from './correct.js';

// The golden set is local data and is not in git. Set GOLDEN_DIR to its folder to run these checks.
// Without GOLDEN_DIR the file reports one skipped test with the reason. With GOLDEN_DIR set, a
// missing or unreadable folder is a failure, not a skip.
//
// THE STUBS PROVE WIRING ONLY. The corrector here is a stub that removes each failed sentence, and
// the re-check is a stub that passes when the failed sentences are gone. Neither says anything about
// how well a real model corrects, or how a real verifier judges the edited text. Those need the
// offline run of scripts/factcheck-eval.mjs --correct. No article text is printed.

const DIR = process.env.GOLDEN_DIR;
const SKIP = DIR ? false : 'GOLDEN_DIR is not set: point it at the local golden set folder to run these checks';

const read = rel => fs.readFileSync(path.join(DIR, rel), 'utf8');
const sha256 = s => createHash('sha256').update(String(s ?? ''), 'utf8').digest('hex');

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

async function buildPacket(fixture) {
  const xml = read(`sources/pubmed_${fixture.sourcePmid}.xml`);
  const block = xml.match(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/)?.[0];
  assert.ok(block, `no PubmedArticle in pubmed_${fixture.sourcePmid}.xml`);
  const rec = parsePubmedArticle(block);
  const citation = citationLines(rec);
  const packet = {
    version: 1, kind: 'pubmed', sourceType: 'bibliography', title: rec.title, url: null,
    doi: rec.doi || null, pmid: rec.pmid, pmcid: fixture.sourcePmcid || null, year: rec.year || null,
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

// The deterministic report (citation and numbers) is the real one. The claims and title areas
// are set to "checked" and a claims fail is added for each sentence that holds a quote the
// fixture names as defect 3: this is the report a verifier that found the known defects would give.
async function reportWithKnownClaimsFails(item, packet, doc) {
  const report = await runFactCheck({ item, packet, skipVerifierReason: 'deterministic checks only' });
  const { sentences } = checkableSentences(item.body);
  const failed = [];
  for (const d of doc.defects) {
    if (d.defect !== 3 || typeof d.quote !== 'string') continue;
    for (const s of sentences) if (s.text.includes(d.quote) && !failed.some(f => f.i === s.i)) failed.push(s);
  }
  for (const s of failed) {
    report.checks.unshift({ id: 'claims.unsupported', area: 'claims', result: 'fail', defect: 3, detail: 'The source does not say this.', quote: null, excerpt: s.text.slice(0, 220), index: s.i });
  }
  report.counts.fail += failed.length;
  report.areas.claims = 'checked';
  report.areas.title = 'checked';
  report.reason = null;
  applyVerdict(report);
  return { report, failed };
}

const fixtures = DIR ? JSON.parse(read('manifest.json')).articles : [];

if (!fixtures.length) {
  test('golden set: correction wiring', { skip: SKIP }, () => {});
}

const vernia = fixtures.find(f => f.sourcePmid === '7654893' && f.variant === 'bad');
const banaszak = fixtures.find(f => f.sourcePmid === '40635319' && f.variant === 'bad');

if (DIR) {
  test('golden: the Vernia 1995 bad fixture becomes corrected with a STUB corrector and a STUB re-check (wiring only)', async () => {
    assert.ok(vernia, 'the Vernia 1995 bad fixture (source PMID 7654893) is not in the manifest');
    const doc = JSON.parse(read(vernia.file));
    const packet = await buildPacket(vernia);
    const item = { title: doc.title, body: doc.body, category: doc.category };
    const { report, failed } = await reportWithKnownClaimsFails(item, packet, doc);
    assert.equal(report.verdict, 'blocked');
    assert.ok(failed.length >= 1, 'the fixture names at least one defect 3 sentence');

    let calls = 0;
    const corrector = async (prompt) => {
      calls++;
      const listed = [...prompt.slice(prompt.indexOf('SENTENCES TO CORRECT:')).matchAll(/^\[(\d+)\]/gm)].map(m => Number(m[1]));
      return JSON.stringify({ c: listed.map(i => ({ i, action: 'remove', text: '', quote: '' })) });
    };
    // STUB re-check: a pass when none of the failed sentences is left, built with the right hashes.
    const runCheck = async ({ item: edited }) => {
      const left = failed.some(s => edited.body.includes(s.text));
      const base = await runFactCheck({ item: edited, packet, skipVerifierReason: 'stub' });
      if (left) return base;
      return {
        ...base, verdict: 'pass', reason: null, counts: { ...base.counts, fail: 0 },
        areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' },
        bodyHash: sha256(edited.body), titleHash: sha256(edited.title),
      };
    };
    const out = await correctArticle({ item, source: packet, report, runCheck, corrector });
    assert.equal(out.verdict, 'corrected');
    assert.equal(calls, 1);
    assert.equal(out.edits.length, failed.length);
    assert.equal(out.edits.every(e => e.applied && e.after === '' && e.defect === 3), true);
    for (const s of failed) assert.equal(out.body.includes(s.text), false, 'a failed sentence is gone');
    assert.equal(/\n\n\n/.test(out.body) && !/\n\n\n/.test(item.body), false, 'no double blank line was made');
    // Everything that was not failed is still there: the reference and every other checkable sentence.
    const { sentences: before } = checkableSentences(item.body);
    const { sentences: after } = checkableSentences(out.body);
    assert.equal(after.length, before.length - failed.length);
    const keep = new Set(after.map(s => s.text));
    for (const s of before) if (!failed.some(f => f.i === s.i)) assert.equal(keep.has(s.text), true, 'an untouched sentence was lost');
    assert.ok(out.body.length < item.body.length);
    assert.equal(out.title, item.title);
  });

  test('golden: the Banaszak wrong-paper fixture stays blocked, with no corrector call, whatever the stubs say (wiring only)', async () => {
    assert.ok(banaszak, 'the Banaszak bad fixture (source PMID 40635319) is not in the manifest');
    const doc = JSON.parse(read(banaszak.file));
    const packet = await buildPacket(banaszak);
    const item = { title: doc.title, body: doc.body, category: doc.category };

    let calls = 0;
    const corrector = async () => { calls++; return '{"c":[]}'; };
    const stubPass = async ({ item: edited }) => ({
      verdict: 'pass', reason: null, counts: { pass: 1, fail: 0, note: 0 },
      areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' },
      bodyHash: sha256(edited.body), titleHash: sha256(edited.title), checks: [], notes: [],
    });

    // 1. The deterministic report: citation.author fails (the reference is a different paper).
    const deterministic = await runFactCheck({ item, packet, skipVerifierReason: 'deterministic checks only' });
    assert.equal(deterministic.checks.some(c => c.id === 'citation.author' && c.result === 'fail'), true);
    // 2. The same report with the claims and title areas marked checked, so ONLY the wrong-paper rule can block it.
    const checked = structuredClone(deterministic);
    checked.areas.claims = 'checked';
    checked.areas.title = 'checked';
    checked.reason = null;
    applyVerdict(checked);
    assert.equal(checked.reason, 'checks_failed');

    for (const report of [deterministic, checked]) {
      const out = await correctArticle({ item, source: packet, report, runCheck: stubPass, corrector });
      assert.equal(out.verdict, 'blocked');
      assert.deepEqual(out.edits, []);
      assert.equal(out.body, item.body);
      assert.equal(out.title, item.title);
    }
    assert.match((await correctArticle({ item, source: packet, report: checked, runCheck: stubPass, corrector })).reason, /different paper/);
    assert.equal(calls, 0, 'the corrector is never called for a wrong-paper article');
  });
}
