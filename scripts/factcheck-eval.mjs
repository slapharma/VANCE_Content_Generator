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
//
// HERO MODE (Phase 3): add --hero to check the golden hero images (manifest "heroes") instead of
// the articles. It uses checkHero from lib/factcheck/hero.js with the vision model
// (env FACTCHECK_VISION_MODEL, or --model <slug>). --only <name> runs one image, by file name
// without the extension (for example bad_text_brand). The offline pattern is the same:
//   --hero --dump-prompts <dir>  writes <dir>/<name>.hero.prompt.txt for each image and makes no
//                                call. A human or another model looks at heroes/<name>.jpg and
//                                answers the prompt. The prompt holds no article text.
//   --hero --answers <dir>       reads <dir>/<name>.hero.answer.json and makes no call. The answer
//                                is the JSON object the prompt asks for.
// The table shows expected and got (pass, fail or not_checked) and the defect numbers found.
// Exit code 1 when a result differs from the manifest, or a bad image misses its defect number.
// --only <id8> applies to articles; in hero mode it names an image.
// No article text and no source text is printed unless --show is given. No environment value is printed.
//
// CORRECTION MODE (Phase 4): add --correct to run the correction loop (lib/factcheck/correct.js)
// on each article. For each fixture it runs the gate, and when the gate blocks, the corrector and the
// full re-check (at most --rounds rounds, 1 or 2, default 2). The table shows the verdict before, the
// verdict after, the rounds, the number of edits and the reason when the result is blocked. Each edit
// is printed as one line (round, area, sentence number, defect, remove or rewrite). The text of an edit
// is printed only with --show. The corrector model is env FACTCHECK_CORRECTOR_MODEL, or --corrector-model <slug>.
// The offline pattern is the same, one file for each model call, all in the --answers directory:
//   <id8>.<variant>.answer.json             the verifier answer for the first check (the file the normal mode uses)
//   <id8>.<variant>.correct.r<N>.answer.json the corrector answer for round N: {"c":[{"i":3,"action":"remove","text":"","quote":""}]}
//   <id8>.<variant>.recheck<N>.answer.json   the verifier answer for the re-check after round N
// Run it again and again with both --answers <dir> and --dump-prompts <dir2>: each run goes as far as it
// has answers, writes the prompt of the first call that has none to <dir2>/<same name>.prompt.txt, and stops
// there (that fixture shows as blocked with the reason "prompt written"). A prompt file holds article and
// source text: write it outside the repository. The corrector is reached from this script and from tests only.
// Exit code 1 in --correct mode when a good fixture is changed, or a fixture with defect class 1 (wrong paper)
// is not left blocked with no applied edit. An incomplete offline run is not judged.

import fs from 'node:fs';
import path from 'node:path';
import { parsePubmedArticle, fetchPmcFullText } from '../lib/sources/pubmed-record.js';
import { runFactCheck } from '../lib/factcheck/gate.js';
import { makeVerifier, pickVerifierModel } from '../lib/factcheck/verifier.js';
import { correctArticle } from '../lib/factcheck/correct.js';
import { makeCorrector, pickCorrectorModel } from '../lib/factcheck/corrector.js';
import { checkableSentences } from '../lib/factcheck/sentences.js';
import { checkHero } from '../lib/factcheck/hero.js';
import { makeVisionVerifier, pickVisionModel } from '../lib/factcheck/vision.js';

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
if (only && fixtures.length === 0 && !flag('hero')) {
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

if (flag('hero')) {
  const heroes = JSON.parse(readText('manifest.json')).heroes || [];
  const nameOf = h => path.basename(h.file, path.extname(h.file));
  const chosen = only ? heroes.filter(h => nameOf(h) === only) : heroes;
  if (chosen.length === 0) {
    console.error(only ? `No hero image named "${only}" in the manifest.` : 'The manifest has no heroes.');
    process.exit(2);
  }
  const visionModel = pickVisionModel(arg('model') ? { FACTCHECK_VISION_MODEL: arg('model') } : process.env);
  const offline = Boolean(dumpDir || answersDir);
  let current = '';
  const heroVerify = offline
    ? async prompt => {
        if (dumpDir) {
          fs.mkdirSync(dumpDir, { recursive: true });
          fs.writeFileSync(path.join(dumpDir, `${current}.hero.prompt.txt`), prompt, 'utf8');
          throw new Error('prompt written to a file, no model call');
        }
        return fs.readFileSync(path.join(answersDir, `${current}.hero.answer.json`), 'utf8');
      }
    : makeVisionVerifier({ model: visionModel, timeoutMs });
  const heroRows = [];
  for (const h of chosen) {
    const name = nameOf(h);
    // The name becomes a file name in the offline modes: letters, digits, "_" and "-" only.
    if (!SAFE_NAME.test(name)) {
      console.error('A hero file name in the manifest has a character that is not allowed in a file name.');
      process.exit(2);
    }
    current = name;
    const result = await checkHero({ image: fs.readFileSync(path.join(dir, h.file)), category: h.category, verifier: heroVerify });
    const got = result.status === 'not_checked' ? 'not_checked' : result.pass ? 'pass' : 'fail';
    const wantDefect = h.expected === 'fail' ? h.defect : null;
    const bad = !dumpDir && (got !== h.expected || (wantDefect != null && !result.failedDefects.includes(wantDefect)));
    heroRows.push({
      image: name, category: h.category, expected: h.expected, got,
      defect: wantDefect ?? '-', found: result.failedDefects.join(',') || '-',
      note: got === 'not_checked' ? String(result.reason || '').slice(0, 60) : '', bad,
    });
  }
  const heroCols = ['image', 'category', 'expected', 'got', 'defect', 'found', 'note'];
  const hw = Object.fromEntries(heroCols.map(c => [c, Math.max(c.length, ...heroRows.map(r => String(r[c]).length))]));
  const hline = r => heroCols.map(c => String(r[c]).padEnd(hw[c])).join('  ');
  console.log(hline(Object.fromEntries(heroCols.map(c => [c, c]))));
  for (const r of heroRows) console.log(hline(r));
  if (dumpDir) console.log(`\n${heroRows.length} prompt(s) written to ${dumpDir}. Answer each in <name>.hero.answer.json, then run again with --answers.`);
  console.log(`images: ${heroRows.length}   result differs from the manifest: ${heroRows.filter(r => r.bad).length}   model: ${offline ? 'offline' : visionModel}`);
  process.exit(heroRows.some(r => r.bad) ? 1 : 0);
}

if (flag('correct')) {
  const rounds = Number.isFinite(Number(arg('rounds'))) && arg('rounds') ? Number(arg('rounds')) : 2;
  const offline = Boolean(dumpDir || answersDir);
  const correctorModel = pickCorrectorModel(arg('corrector-model') ? { FACTCHECK_CORRECTOR_MODEL: arg('corrector-model') } : process.env);
  // One offline model call: the answer file when it exists, else the prompt is written (when --dump-prompts is
  // given) and the call fails, which makes the fixture blocked with the reason "prompt written".
  const offlineCall = (base, prompt) => {
    const answerFile = answersDir ? path.join(answersDir, `${base}.answer.json`) : null;
    if (answerFile && fs.existsSync(answerFile)) return fs.readFileSync(answerFile, 'utf8');
    if (dumpDir) {
      fs.mkdirSync(dumpDir, { recursive: true });
      fs.writeFileSync(path.join(dumpDir, `${base}.prompt.txt`), prompt, 'utf8');
      throw new Error('prompt written to a file, no model call');
    }
    throw new Error(`no answer file ${base}.answer.json`);
  };
  const realVerifier = offline ? null : makeVerifier({ model: picked.model, timeoutMs });
  const realCorrector = offline ? null : makeCorrector({ model: correctorModel, timeoutMs });
  const cRows = [];
  for (const fx of fixtures) {
    if (!SAFE_NAME.test(String(fx.id8)) || !SAFE_NAME.test(String(fx.variant))) {
      console.error('A fixture id or variant in the manifest has a character that is not allowed in a file name.');
      process.exit(2);
    }
    const base = `${fx.id8}.${fx.variant}`;
    const article = JSON.parse(readText(fx.file));
    const packet = await buildPacket(fx);
    const item = { title: article.title, body: article.body, category: article.category };
    let rechecks = 0;
    let corrections = 0;
    const verifyAs = name => (offline ? async prompt => offlineCall(name, prompt) : realVerifier);
    const before = await runFactCheck({ item, packet, verify: verifyAs(base), model: picked.model, mode: 'shadow' });
    const out = await correctArticle({
      item, source: packet, report: before, maxRounds: rounds,
      runCheck: async ({ item: edited, packet: p }) => runFactCheck({ item: edited, packet: p, verify: verifyAs(`${base}.recheck${++rechecks}`), model: picked.model, mode: 'shadow' }),
      corrector: offline ? async prompt => offlineCall(`${base}.correct.r${++corrections}`, prompt) : realCorrector,
    });
    const applied = out.edits.filter(e => e.applied).length;
    const wrongPaperKept = !(fx.defects || []).includes(1) || (out.verdict === 'blocked' && applied === 0);
    const goodKept = fx.variant !== 'good' || out.verdict !== 'corrected';
    cRows.push({
      fixture: base, before: `${before.verdict}${before.reason ? `:${before.reason}` : ''}`, after: out.verdict, rounds: out.rounds,
      edits: out.edits.length, applied, note: String(out.reason || '').slice(0, 70),
      bad: !dumpDir && !(wrongPaperKept && goodKept),
    });
    for (const e of out.edits) {
      const act = e.area === 'citation' ? 'replace reference' : e.after === '' ? 'remove' : 'rewrite';
      console.log(`    [${base}] r${e.round} ${e.area} i=${e.i ?? '-'} d${e.defect ?? '-'} ${act}${e.applied ? '' : ' (not applied)'}`);
      if (show) { console.log(`        before: ${e.before}`); if (e.after) console.log(`        after:  ${e.after}`); }
    }
  }
  const ccols = ['fixture', 'before', 'after', 'rounds', 'edits', 'applied', 'note'];
  const cw = Object.fromEntries(ccols.map(c => [c, Math.max(c.length, ...cRows.map(r => String(r[c]).length))]));
  const cline = r => ccols.map(c => String(r[c]).padEnd(cw[c])).join('  ');
  console.log(cline(Object.fromEntries(ccols.map(c => [c, c]))));
  for (const r of cRows) console.log(cline(r));
  if (dumpDir) console.log(`\nThe first call with no answer file was written to ${dumpDir}. Answer it as <same name>.answer.json in the answers directory, then run again.`);
  console.log(`fixtures: ${cRows.length}   corrected: ${cRows.filter(r => r.after === 'corrected').length}   blocked: ${cRows.filter(r => r.after === 'blocked').length}   not judged or wrong: ${cRows.filter(r => r.bad).length}   models: ${offline ? 'offline' : `${picked.model} / ${correctorModel}`}`);
  process.exit(cRows.some(r => r.bad) ? 1 : 0);
}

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
