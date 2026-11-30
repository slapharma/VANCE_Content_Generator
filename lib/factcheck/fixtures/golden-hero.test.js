import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkHero, heroRulesFor } from '../hero.js';

// The hero part of the golden set. The images are not in git (the repository is public).
// GOLDEN_DIR set, to any value, means "the data is required": a missing file is a failure.
// GOLDEN_DIR unset and no heroes/ folder next to this test: every test is skipped with a reason.
//
// WHAT THIS PROVES, AND WHAT IT DOES NOT. The vision model is a STUB here, wired per file: it
// answers by looking up the sha256 of the bytes it receives. So this test proves the plumbing
// (the six real files exist, are readable images, reach the model call byte for byte, and each
// verdict becomes a pass or a fail with the right defect number). It does NOT prove that a real
// model tells a bad image from a good one. That is the job of `scripts/factcheck-eval.mjs --hero`.

const ENV_DIR = process.env.GOLDEN_DIR;
const DATA_REQUIRED = ENV_DIR !== undefined;
const HERE = fileURLToPath(new URL('.', import.meta.url));
const DIR = DATA_REQUIRED ? (ENV_DIR === '' ? path.join(HERE, 'GOLDEN_DIR-is-empty') : ENV_DIR) : HERE;
const SKIP = !DATA_REQUIRED && !fs.existsSync(path.join(DIR, 'heroes'))
  ? 'golden-set hero images are not in this checkout: set GOLDEN_DIR to a folder that has them (see README.md)'
  : false;
const golden = (name, fn) => test(name, { skip: SKIP }, fn);

const FILES = {
  bad: ['bad_text_brand.jpg', 'bad_skin_instrument.jpg', 'bad_home_kitchen.jpg'],
  good: ['good_tablets.jpg', 'good_capsules.jpg', 'good_syringe.jpg'],
};
const BAD_RULES = { 8: ['no_readable_text', 'no_brand_or_logo'], 9: ['no_bare_skin', 'no_examination_instruments', 'no_face_or_person'], 10: ['no_domestic_scene', 'style_clinical'] };
const sha256 = b => createHash('sha256').update(b).digest('hex');
const read = name => fs.readFileSync(path.join(DIR, 'heroes', name));

function manifestHeroes() {
  const m = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf8'));
  return new Map(m.heroes.map(h => [path.basename(h.file), h]));
}

/** A stub vision model wired per file: it finds the file from the bytes it is given. */
function wiredVerifier(answerFor) {
  const byHash = new Map([...FILES.bad, ...FILES.good].map(f => [sha256(read(f)), f]));
  return async (prompt, { image }) => {
    const file = byHash.get(sha256(Buffer.from(image.base64, 'base64')));
    if (!file) throw new Error('the model was given bytes that are not a golden file');
    return answerFor(file, manifestHeroes().get(file));
  };
}

function answerWith(category, violated) {
  return JSON.stringify({ rules: heroRulesFor(category).rules.map(r => ({ rule: r.id, verdict: violated.includes(r.id) ? 'violated' : 'ok', evidence: 'stub' })) });
}

const perFile = (file, entry) => answerWith(entry.category, entry.expected === 'fail' ? BAD_RULES[entry.defect] : []);

golden('the six hero files exist, are JPEG images, and are listed in the manifest with the expected result', () => {
  const entries = manifestHeroes();
  for (const f of [...FILES.bad, ...FILES.good]) {
    const bytes = read(f);
    assert.ok(bytes.length > 100 * 1024, `${f} is too small`);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff], `${f} is not a JPEG`);
    const e = entries.get(f);
    assert.ok(e, `${f} is not in the manifest`);
    assert.equal(e.expected, FILES.bad.includes(f) ? 'fail' : 'pass', f);
  }
  assert.equal(new Set([...FILES.bad, ...FILES.good].map(f => sha256(read(f)))).size, 6, 'two files are the same image');
});

golden('a stub verifier wired per file gives fail for the 3 bad files (with their defect number) and pass for the 3 good files', async () => {
  const entries = manifestHeroes();
  const verifier = wiredVerifier(perFile);
  for (const f of FILES.bad) {
    const e = entries.get(f);
    const r = await checkHero({ image: read(f), category: e.category, verifier });
    assert.equal(r.pass, false, f);
    assert.equal(r.status, 'checked', f);
    assert.deepEqual(r.failedDefects, [e.defect], f);
    assert.equal(r.heroHash, sha256(read(f)), f);
  }
  for (const f of FILES.good) {
    const e = entries.get(f);
    const r = await checkHero({ image: read(f), category: e.category, verifier });
    assert.equal(r.pass, true, f);
    assert.deepEqual(r.failedDefects, [], f);
  }
});

golden('the same files give a pass when the stub is wired wrong, so the result comes from the verdicts and not from the file', async () => {
  const wrong = wiredVerifier((file, entry) => answerWith(entry.category, entry.expected === 'fail' ? [] : ['no_readable_text']));
  const entries = manifestHeroes();
  for (const f of FILES.bad) assert.equal((await checkHero({ image: read(f), category: entries.get(f).category, verifier: wrong })).pass, true, f);
  for (const f of FILES.good) assert.equal((await checkHero({ image: read(f), category: entries.get(f).category, verifier: wrong })).pass, false, f);
});

golden('an answer that omits one rule gives no pass on a good file', async () => {
  const entries = manifestHeroes();
  const omit = wiredVerifier((file, entry) => {
    const all = JSON.parse(answerWith(entry.category, []));
    all.rules.pop();
    return JSON.stringify(all);
  });
  for (const f of FILES.good) assert.equal((await checkHero({ image: read(f), category: entries.get(f).category, verifier: omit })).pass, false, f);
});
