// scripts/factcheck-eval.mjs
//
// Runs the fact-check gate over the golden set and prints a table. Not a unit test and not
// deployed (scripts/ is not a build input).
//
//   node --env-file=<path to env> scripts/factcheck-eval.mjs --dir <golden dir>
//        [--model <slug>] [--deterministic-only] [--timeout <ms>] [--only <id8>] [--show]
//
// For each articles/*.json: build a source packet from sources/pubmed_<pmid>.xml (and the PMC
// full text from sources/pmc_<id>.xml when sourcePmcid is set), run runFactCheck, and compare
// the defect classes found with the fixture's expected defects. Exit code 1 when an expected
// defect class is missed or a good fixture is not a pass.
//
// Per fixture the table also shows: N (the checkable sentences the server numbered), vms (the
// verifier time in ms), ans (the length of the verifier answer in characters) and claims (the
// state of the claims area, with the reason when it is not checked). A totals line gives the
// min, median and max verifier time.
//
// With --deterministic-only the verifier is skipped, the model areas are not checked, and only
// defect classes 1, 4, 6 and 7 are compared.
// --timeout sets the verifier timeout (default 90000 here, so slow answers are measured, not cut).
// --only <id8> runs one fixture.
// No article text and no source text is printed unless --show is given. No environment value is printed.

import fs from 'node:fs';
import path from 'node:path';
import { parsePubmedArticle, fetchPmcFullText } from '../lib/sources/pubmed-record.js';
import { runFactCheck } from '../lib/factcheck/gate.js';
import { makeVerifier, pickVerifierModel } from '../lib/factcheck/verifier.js';
import { checkableSentences } from '../lib/factcheck/sentences.js';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = name => process.argv.includes(`--${name}`);

const dir = arg('dir');
if (!dir) {
  console.error('Usage: node --env-file=<env> scripts/factcheck-eval.mjs --dir <golden dir> [--model <slug>] [--deterministic-only] [--timeout <ms>] [--only <id8>] [--show]');
  process.exit(2);
}
const deterministicOnly = flag('deterministic-only');
const show = flag('show');
const only = arg('only');
const timeoutMs = Number.isFinite(Number(arg('timeout'))) && arg('timeout') ? Number(arg('timeout')) : 90000;
const DETERMINISTIC = new Set([1, 4, 6, 7]);

function readText(rel) {
  return fs.readFileSync(path.join(dir, rel), 'utf8');
}

// The same citation lines lib/sources/title-lookup.js writes.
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
  const xml = readText(`sources/pubmed_${fixture.sourcePmid}.xml`);
  const block = xml.match(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/)?.[0];
  if (!block) throw new Error(`no PubmedArticle in pubmed_${fixture.sourcePmid}.xml`);
  const rec = parsePubmedArticle(block);
  const citation = citationLines(rec);
  const packet = {
    version: 1, kind: 'pubmed', sourceType: 'bibliography', title: rec.title, url: null,
    doi: rec.doi || null, pmid: rec.pmid, pmcid: fixture.sourcePmcid || null,
    citation, abstract: rec.abstract, rawText: `CITATION RECORD:\n${citation}\n\nABSTRACT:\n${rec.abstract}`,
    fullText: null, fullTextStatus: fixture.sourcePmcid ? null : 'no_pmcid', fetchedAt: new Date().toISOString(),
  };
  if (fixture.sourcePmcid) {
    // Feed the file through a stub fetch, so the extraction is the one fetchPmcFullText uses.
    const pmcXml = readText(`sources/pmc_${fixture.sourcePmcid}.xml`);
    const stub = async () => ({ ok: true, status: 200, text: async () => pmcXml, headers: { get: () => null } });
    const { status, text } = await fetchPmcFullText(fixture.sourcePmcid, stub);
    packet.fullTextStatus = status;
    packet.fullText = status === 'fetched' ? text : null;
  }
  return packet;
}

const manifest = JSON.parse(readText('manifest.json')).articles;
const fixtures = only ? manifest.filter(f => String(f.id8) === only) : manifest;
if (only && fixtures.length === 0) {
  console.error(`No fixture with id8 "${only}" in the manifest.`);
  process.exit(2);
}
const picked = pickVerifierModel({ generatorModel: 'anthropic/claude-sonnet-5', env: arg('model') ? { FACTCHECK_MODEL: arg('model') } : process.env });
// Offline mode, for a machine with no model key:
//   --dump-prompts <dir>  writes each verifier prompt to <dir>/<id8>.<variant>.prompt.txt and makes no call.
//   --answers <dir>       reads the verifier answer from <dir>/<id8>.<variant>.answer.json and makes no call.
// An answer names sentences by number only, so it stays valid although the prompt nonce changes.
// A prompt file holds article and source text: write it outside the repository.
const dumpDir = arg('dump-prompts');
const answersDir = arg('answers');
for (const [name, value] of [['dump-prompts', dumpDir], ['answers', answersDir]]) {
  // A missing value must stop the run: without this, "--dump-prompts" as the last word made real model calls.
  if (flag(name) && (!value || value.startsWith('--'))) {
    console.error(`--${name} needs a directory.`);
    process.exit(2);
  }
}
const SAFE_NAME = /^[A-Za-z0-9_-]+$/;
let currentFixture = '';
const offlineVerify = async prompt => {
  if (dumpDir) {
    fs.mkdirSync(dumpDir, { recursive: true });
    fs.writeFileSync(path.join(dumpDir, `${currentFixture}.prompt.txt`), prompt, 'utf8');
    throw new Error('prompt written to a file, no model call');
  }
  return fs.readFileSync(path.join(answersDir, `${currentFixture}.answer.json`), 'utf8');
};
const realVerify = deterministicOnly ? null : (dumpDir || answersDir) ? offlineVerify : makeVerifier({ model: picked.model, timeoutMs });

// Wrap the verifier to measure its time and the length of its answer, for the fixture being run.
let lastCall = null;
const measuredVerify = realVerify && (async (prompt, opts) => {
  const t0 = Date.now();
  lastCall = { ms: null, chars: null };
  try {
    const text = await realVerify(prompt, opts);
    lastCall = { ms: Date.now() - t0, chars: text.length };
    return text;
  } catch (err) {
    lastCall = { ms: Date.now() - t0, chars: null };
    throw err;
  }
});

function claimsState(report) {
  if (report.areas.claims === 'checked') return 'checked';
  const note = (report.notes || []).find(n => n.startsWith('claims and title not checked') || n.startsWith('claims not checked'));
  const reason = note ? note.replace(/^claims (and title )?not checked:?\s*/, '') : 'no reason given';
  return `not_checked (${reason.slice(0, 70)})`;
}

const rows = [];
for (const fx of fixtures) {
  const article = JSON.parse(readText(fx.file));
  const packet = await buildPacket(fx);
  const item = { title: article.title, body: article.body, category: article.category };
  lastCall = null;
  // The fixture name becomes a file name in the offline modes: letters, digits, "_" and "-" only.
  if (!SAFE_NAME.test(String(fx.id8)) || !SAFE_NAME.test(String(fx.variant))) {
    console.error('A fixture id or variant in the manifest has a character that is not allowed in a file name.');
    process.exit(2);
  }
  currentFixture = `${fx.id8}.${fx.variant}`;
  const report = await runFactCheck({
    item, packet, verify: measuredVerify, model: deterministicOnly ? 'stub' : picked.model, mode: 'shadow',
    skipVerifierReason: deterministicOnly ? 'deterministic-only run' : null,
  });
  const expectedAll = new Set(fx.defects || []);
  const expected = new Set([...expectedAll].filter(d => !deterministicOnly || DETERMINISTIC.has(d)));
  const found = new Set(report.checks.filter(c => c.result === 'fail').map(c => c.defect).filter(d => d != null && (!deterministicOnly || DETERMINISTIC.has(d))));
  const missed = [...expected].filter(d => !found.has(d));
  const extra = [...found].filter(d => !expected.has(d));
  const failCount = report.counts.fail;
  const good = fx.variant === 'good';
  // In deterministic-only mode the verdict is always "blocked: not_checked" (the model areas are skipped), so a good
  // fixture is judged on having no deterministic fail.
  const goodOk = deterministicOnly ? failCount === 0 : report.verdict === 'pass';
  rows.push({
    fixture: `${fx.id8}.${fx.variant}`, expected: [...expected].sort().join(',') || '-', found: [...found].sort().join(',') || '-',
    missed: missed.join(',') || '-', extra: extra.join(',') || '-', fails: failCount, verdict: `${report.verdict}${report.reason ? `:${report.reason}` : ''}`,
    N: checkableSentences(article.body).sentences.length,
    vms: lastCall?.ms ?? '-', ans: lastCall?.chars ?? '-',
    claims: claimsState(report),
    ms: report.tookMs, bad: missed.length > 0 || (good && !goodOk),
  });
  if (show) {
    for (const c of report.checks.filter(x => x.result === 'fail')) console.log(`    [${fx.id8}.${fx.variant}] d${c.defect} ${c.id}: ${c.detail}`);
  }
}

const cols = ['fixture', 'expected', 'found', 'missed', 'extra', 'fails', 'verdict', 'N', 'vms', 'ans', 'claims', 'ms'];
const width = Object.fromEntries(cols.map(c => [c, Math.max(c.length, ...rows.map(r => String(r[c]).length))]));
const line = r => cols.map(c => String(r[c]).padEnd(width[c])).join('  ');
console.log(line(Object.fromEntries(cols.map(c => [c, c]))));
for (const r of rows) console.log(line(r));
const missedTotal = rows.filter(r => r.missed !== '-').length;
const badGood = rows.filter(r => r.fixture.endsWith('.good') && r.bad).length;
const times = rows.map(r => r.vms).filter(v => typeof v === 'number').sort((a, b) => a - b);
const median = times.length ? (times.length % 2 ? times[(times.length - 1) / 2] : Math.round((times[times.length / 2 - 1] + times[times.length / 2]) / 2)) : null;
console.log(`\nverifier time ms: ${times.length ? `min ${times[0]}   median ${median}   max ${times[times.length - 1]}   (${times.length} calls)` : 'no verifier call'}`);
console.log(`fixtures: ${rows.length}   with a missed defect class: ${missedTotal}   good fixtures not clean: ${badGood}   model: ${deterministicOnly ? 'none (deterministic only)' : picked.model}   timeout: ${deterministicOnly ? '-' : `${timeoutMs} ms`}`);
process.exit(rows.some(r => r.bad) ? 1 : 0);
