import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { correctArticle, applyCorrection, planCorrection } from './correct.js';
import { runFactCheck } from './gate.js';
import { snapshotBody, logEvent } from '../article-history.js';

// The gate, the sentence splitter and the number rules are the real ones. The two model calls (the
// verifier and the corrector) are stubs. Every test here is a failure path or a boundary of the loop.

const sha256 = s => createHash('sha256').update(String(s ?? ''), 'utf8').digest('hex');

const A1 = 'Calprotectin fell by 35 percent in the active arm.';
const A2 = 'The trial enrolled 40 patients with ulcerative colitis.';
const A3 = 'Adverse events were mild.';
const ABSTRACT = [A1, A2, A3].join(' ');
const CITATION = [
  'Title: Calprotectin in a trial',
  'Authors: Karlowicz K, Smith J, Lee A',
  'Journal: Journal of Test Medicine',
  'Year: 2024',
  'Volume: 15',
  'Issue: 6',
  'Pages: 1476-1485',
  'PMID: 98765',
].join('\n');
const REFERENCE = 'Karlowicz K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';
const BAD1 = 'The supplement cured colitis in 90 percent of patients.';
const PACKET = { kind: 'pubmed', pmid: '98765', doi: null, year: '2024', citation: CITATION, abstract: ABSTRACT, rawText: null, fullText: null, fullTextStatus: 'no_pmcid' };

const article = (sentences, reference = REFERENCE) => `${sentences.join('\n\n')}\n\n## References\n\n${reference}`;
const itemOf = (body, title = 'Calprotectin trial') => ({ title, body, category: 'clinical-reviews' });

function promptSentences(prompt) {
  const block = prompt.slice(prompt.indexOf('<<<ARTICLE-'));
  return [...block.matchAll(/^\[(\d+)\] (.*)$/gm)].map(m => ({ i: Number(m[1]), text: m[2] }));
}

// Sentences that hold "cured" or "remission" are unsupported. A sentence that holds an abstract
// sentence is supported. The rest is "none". The title is ok unless it says "cures".
function contentVerify({ alwaysFirstBad = false } = {}) {
  return async prompt => {
    const s = promptSentences(prompt).map(({ i, text }) => {
      if ((alwaysFirstBad && i === 1) || /cured|remission/i.test(text)) return { i, v: 'unsupported', q: '', design: '' };
      const quote = [A1, A2, A3].map(a => a.replace(/\.$/, '')).find(q => text.includes(q));
      return quote ? { i, v: 'supported', q: quote, design: '' } : { i, v: 'none', q: '', design: '' };
    });
    return JSON.stringify({ s, title: { v: 'ok', q: '', detail: '' } });
  };
}

const recheckWith = verify => async args => runFactCheck({ ...args, verify, mode: 'shadow' });

// A corrector stub that counts its calls. `answer(prompt, listed, callNumber)` returns the answer text.
function stubCorrector(answer) {
  const calls = [];
  const fn = async prompt => {
    calls.push(prompt);
    const listed = [...prompt.slice(prompt.indexOf('SENTENCES TO CORRECT:')).matchAll(/^\[(\d+)\]/gm)].map(m => Number(m[1]));
    return answer(prompt, listed, calls.length);
  };
  fn.calls = calls;
  return fn;
}
const removeAll = () => stubCorrector((p, listed) => JSON.stringify({ c: listed.map(i => ({ i, action: 'remove', text: '', quote: '' })) }));

async function setup(sentences, { reference = REFERENCE, verify = contentVerify() } = {}) {
  const item = itemOf(article(sentences, reference));
  const report = await runFactCheck({ item, packet: PACKET, verify, mode: 'shadow' });
  return { item, report, packet: PACKET, recheck: recheckWith(verify), verify };
}

// An article whose sentence 1 is always unsupported: the re-check never passes, however many are removed.
async function stubbornSetup() {
  const stubborn = contentVerify({ alwaysFirstBad: true });
  const fillers = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima'].map(w => `The ${w} section describes the plan.`);
  const item = { title: 'Calprotectin trial', body: article([A1, BAD1, ...fillers]), category: 'other' };
  const report = await runFactCheck({ item, packet: PACKET, verify: stubborn, mode: 'shadow' });
  assert.equal(report.verdict, 'blocked');
  return { item, report, packet: PACKET, stubborn };
}

// ── Property B: a blocked result returns the ORIGINAL body and title, byte for byte ──

test('a re-check that passes a DIFFERENT body hash is not accepted: the original body and title come back', async () => {
  const { item, report, packet } = await setup([A1, BAD1, A2]);
  const out = await correctArticle({
    item, source: packet, report, corrector: removeAll(), maxRounds: 1,
    runCheck: async ({ item: it }) => ({ verdict: 'pass', reason: null, counts: { pass: 1, fail: 0, note: 0 }, areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' }, bodyHash: sha256('some other body'), titleHash: sha256(it.title), checks: [], notes: [], edits: [] }),
  });
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.body, item.body);
  assert.equal(out.title, item.title);
});

test('a re-check that passes the right body but a DIFFERENT title hash is not accepted', async () => {
  const { item, report, packet } = await setup([A1, BAD1, A2]);
  const out = await correctArticle({
    item, source: packet, report, corrector: removeAll(), maxRounds: 1,
    runCheck: async ({ item: it }) => ({ verdict: 'pass', reason: null, counts: { pass: 1, fail: 0, note: 0 }, areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' }, bodyHash: sha256(it.body), titleHash: sha256('not the title'), checks: [], notes: [], edits: [] }),
  });
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.body, item.body);
});

test('a re-check that says pass but still counts a failure is not accepted', async () => {
  const { item, report, packet } = await setup([A1, BAD1, A2]);
  const out = await correctArticle({
    item, source: packet, report, corrector: removeAll(), maxRounds: 1,
    runCheck: async ({ item: it }) => ({ verdict: 'pass', reason: null, counts: { pass: 3, fail: 1, note: 0 }, areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' }, bodyHash: sha256(it.body), titleHash: sha256(it.title), checks: [], notes: [], edits: [] }),
  });
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.body, item.body);
});

test('a re-check that returns null or a string is blocked, and the original body comes back', async () => {
  const { item, report, packet } = await setup([A1, BAD1, A2]);
  for (const bad of [null, 'pass']) {
    const out = await correctArticle({ item, source: packet, report, corrector: removeAll(), maxRounds: 1, runCheck: async () => bad });
    assert.equal(out.verdict, 'blocked');
    assert.equal(out.body, item.body);
    assert.equal(out.title, item.title);
  }
});

test('a corrector that fails in round 2 returns the ORIGINAL body, not the round 1 edit', async () => {
  const { item, stubborn, report, packet } = await stubbornSetup();
  const corrector = stubCorrector((p, listed, n) => {
    if (n === 2) throw new Error('model down in round 2');
    return JSON.stringify({ c: listed.map(i => ({ i, action: 'remove', text: '', quote: '' })) });
  });
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheckWith(stubborn) });
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.rounds, 2);
  assert.equal(out.body, item.body, 'the round 1 removal is not returned');
  assert.match(out.reason, /corrector failed/);
});

test('a re-check that fails in round 2 returns the ORIGINAL body, not the round 1 edit', async () => {
  const { item, stubborn, report, packet } = await stubbornSetup();
  let rechecks = 0;
  const out = await correctArticle({
    item, source: packet, report, corrector: removeAll(), maxRounds: 2,
    runCheck: async a => { rechecks++; if (rechecks === 2) throw new Error('verifier down'); return runFactCheck({ ...a, verify: stubborn }); },
  });
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.body, item.body);
  assert.match(out.reason, /re-check failed/);
});

// A text packet has no citation to compare, so a body of one bad sentence can be emptied by the corrector.
const TEXT_PACKET = { kind: 'text', rawText: ABSTRACT, abstract: ABSTRACT, fullText: null };

test('with the real re-check, removing the only sentence (an empty body) is blocked and the original comes back', async () => {
  const item = itemOf(BAD1);
  const report = await runFactCheck({ item, packet: TEXT_PACKET, verify: contentVerify(), mode: 'shadow' });
  assert.equal(report.verdict, 'blocked');
  const out = await correctArticle({ item, source: TEXT_PACKET, report, corrector: removeAll(), runCheck: recheckWith(contentVerify()) });
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.body, BAD1);
});

test('a re-check that passes an EMPTY body is not returned as corrected (the loop does not rely only on runFactCheck)', async () => {
  const item = itemOf(BAD1);
  const report = await runFactCheck({ item, packet: TEXT_PACKET, verify: contentVerify(), mode: 'shadow' });
  const out = await correctArticle({
    item, source: TEXT_PACKET, report, corrector: removeAll(), maxRounds: 1,
    runCheck: async ({ item: it }) => ({ verdict: 'pass', reason: null, counts: { pass: 1, fail: 0, note: 0 }, areas: { citation: 'not_applicable', numbers: 'checked', claims: 'checked', title: 'checked' }, bodyHash: sha256(it.body), titleHash: sha256(it.title), checks: [], notes: [], edits: [] }),
  });
  assert.notEqual(out.verdict, 'corrected', `returned body: ${JSON.stringify(out.body)}`);
  assert.equal(out.body, BAD1);
});

// ── Property C: zero corrector calls and zero re-checks for an article that was not checked ──

test('a report whose title area was not checked gets no corrector call', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = removeAll();
  const out = await correctArticle({ item, source: packet, report: { ...report, areas: { ...report.areas, title: 'not_checked' } }, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'blocked');
  assert.equal(corrector.calls.length, 0);
  assert.equal(out.body, item.body);
});

test('a report with reason not_checked gets no corrector call, even with failed checks listed', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = removeAll();
  const out = await correctArticle({ item, source: packet, report: { ...report, reason: 'not_checked' }, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'blocked');
  assert.equal(corrector.calls.length, 0);
});

test('a report for a different title than the item gets no corrector call', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = removeAll();
  const out = await correctArticle({ item: { ...item, title: 'A new title' }, source: packet, report, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'blocked');
  assert.equal(corrector.calls.length, 0);
});

test('a packet of kind none gets no corrector call and no re-check', async () => {
  const { item, report, recheck } = await setup([A1, BAD1, A2]);
  const corrector = removeAll();
  let rechecks = 0;
  const out = await correctArticle({ item, source: { kind: 'none', reason: 'no_source_text' }, report, corrector, runCheck: async a => { rechecks++; return recheck(a); } });
  assert.equal(out.verdict, 'blocked');
  assert.equal(corrector.calls.length, 0);
  assert.equal(rechecks, 0);
});

test('a citation that was not compared gets no corrector call', async () => {
  const item = itemOf(`${BAD1}\n\n${A1}`);
  const report = await runFactCheck({ item, packet: PACKET, verify: contentVerify() });
  assert.equal(report.areas.citation, 'not_checked');
  const corrector = removeAll();
  const out = await correctArticle({ item, source: PACKET, report, corrector, runCheck: async () => { throw new Error('must not run'); } });
  assert.equal(out.verdict, 'blocked');
  assert.equal(corrector.calls.length, 0);
});

// ── Property D: the model never chooses what is edited ─────────────────────

test('the model cannot name the text to search for: a "before" field is ignored and only the server sentence is removed', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = stubCorrector((p, listed) => JSON.stringify({ c: listed.map(i => ({ i, action: 'remove', text: '', quote: '', before: A1 })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'corrected');
  assert.equal(out.body, article([A1, A2]));
});

test('an answer for a sentence number given as a string rejects the round, and no edit is made', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = stubCorrector((p, listed, n) => JSON.stringify({ c: listed.map(i => ({ i: n === 1 ? String(i) : i, action: 'remove', text: '', quote: '' })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'corrected', 'round 2 answers correctly');
  assert.equal(out.rounds, 2);
  assert.equal(out.body, article([A1, A2]));
});

test('a rewrite that the re-check still rejects is not kept: round 2 removes it, and the body has no rejected text', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = stubCorrector((p, listed) => JSON.stringify({ c: listed.map(i => ({ i, action: 'rewrite', text: 'Remission fell by 35 percent in the active arm.', quote: 'Calprotectin fell by 35 percent in the active arm' })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(corrector.calls.length, 2);
  assert.equal(out.verdict, 'corrected');
  assert.equal(out.rounds, 2);
  assert.equal(out.body, article([A1, A2]));
  // The round 1 rewrite is not in the returned body, so it must not be logged as applied.
  assert.equal(out.edits.filter(e => e.applied === true && e.after !== '').length, 0, `applied rewrite that is not in the body: ${JSON.stringify(out.edits)}`);
  // B12: one net edit per original sentence: before is the original, after is empty, both rounds are noted.
  assert.equal(out.edits.length, 1);
  assert.equal(out.edits[0].before, BAD1);
  assert.equal(out.edits[0].after, '');
  assert.deepEqual(out.edits[0].rounds, [1, 2]);
});

test('a rewrite that round 2 rewrites again is one net edit: before is the original, after is the final text', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = stubCorrector((p, listed, n) => JSON.stringify({ c: listed.map(i => ({
    i, action: 'rewrite', text: n === 1 ? 'Remission fell by 35 percent in the active arm.' : 'Calprotectin fell by 35 percent in the active arm in the trial.',
    quote: 'Calprotectin fell by 35 percent in the active arm',
  })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'corrected', out.reason);
  assert.equal(out.edits.length, 1);
  assert.equal(out.edits[0].before, BAD1);
  assert.equal(out.edits[0].after, 'Calprotectin fell by 35 percent in the active arm in the trial.');
  assert.deepEqual(out.edits[0].rounds, [1, 2]);
  assert.equal(out.body.includes(out.edits[0].after), true);
});

test('B1 end to end: a journal-shaped rewrite is not put into the body, and the real re-check passes without it', async () => {
  const packet = { ...PACKET, abstract: `${ABSTRACT} Scores were 15 and 6 in 1476 patients in 2024.` };
  const verify = contentVerify();
  const item = itemOf(article([A1, BAD1, A2]));
  const report = await runFactCheck({ item, packet, verify, mode: 'shadow' });
  assert.equal(report.verdict, 'blocked');
  const shaped = 'Lee K, Park J. Adverse events were mild. Gut 2024;15(6):1476.';
  const corrector = stubCorrector((p, listed) => JSON.stringify({ c: listed.map(i => ({ i, action: 'rewrite', text: shaped, quote: 'Scores were 15 and 6 in 1476 patients in 2024' })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheckWith(verify) });
  assert.equal(out.body.includes('Gut 2024'), false, `journal-shaped text in the body: ${JSON.stringify(out.body)}`);
  assert.equal(out.verdict, 'corrected');
  assert.equal(out.body, article([A1, A2]));
});

test('a rewrite that repeats another sentence of the body is not read as one numbered sentence: it becomes a remove', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = stubCorrector((p, listed) => JSON.stringify({ c: listed.map(i => ({ i, action: 'rewrite', text: A2, quote: A2.replace(/\.$/, '') })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'corrected', out.reason);
  assert.equal(out.body, article([A1, A2]));
  assert.equal(out.edits[0].after, '');
});

test('B11 boundary: 1 sentence kept of 13 is below the one-half floor and is blocked, also when the re-check says pass', async () => {
  const sentences = [A1, ...Array.from({ length: 12 }, (_, k) => `The ${['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'][k]}x group had cured colitis ${60 + k} times.`)];
  const { item, report, packet } = await setup(sentences);
  // The re-check says pass for any body. Removing all 13 would leave none; the plan lists at most 12, so remove 12 and keep A1: 1 of 13 is kept.
  const out = await correctArticle({
    item, source: packet, report, corrector: removeAll(), maxRounds: 1,
    runCheck: async ({ item: it }) => ({ verdict: 'pass', reason: null, counts: { pass: 1, fail: 0, note: 0 }, areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' }, bodyHash: sha256(it.body), titleHash: sha256(it.title), checks: [], notes: [], edits: [] }),
  });
  assert.equal(out.verdict, 'blocked');
  assert.match(out.reason, /too little checkable text/);
  assert.equal(out.body, item.body);
});

test('the one-half floor: 2 sentences kept of 4 is corrected, and 1 kept of 3 is blocked', async () => {
  const pass = async ({ item: it }) => ({ verdict: 'pass', reason: null, counts: { pass: 1, fail: 0, note: 0 }, areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' }, bodyHash: sha256(it.body), titleHash: sha256(it.title), checks: [], notes: [], edits: [] });
  const half = await setup([A1, ...failing(2), A2]);
  const kept = await correctArticle({ item: half.item, source: half.packet, report: half.report, corrector: removeAll(), maxRounds: 1, runCheck: pass });
  assert.equal(kept.verdict, 'corrected', kept.reason);
  const less = await setup([A1, ...failing(2)]);
  const lost = await correctArticle({ item: less.item, source: less.packet, report: less.report, corrector: removeAll(), maxRounds: 1, runCheck: pass });
  assert.equal(lost.verdict, 'blocked');
  assert.match(lost.reason, /too little checkable text/);
});

test('an over-long rewrite (a huge text in the answer) is removed, not inserted', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = stubCorrector((p, listed) => JSON.stringify({ c: listed.map(i => ({ i, action: 'rewrite', text: `Adverse events were mild ${'z'.repeat(5000)}`, quote: 'Adverse events were mild' })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'corrected');
  assert.equal(out.body, article([A1, A2]));
});

test('a whitespace-only rewrite is removed, not inserted', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const corrector = stubCorrector((p, listed) => JSON.stringify({ c: listed.map(i => ({ i, action: 'rewrite', text: '   ', quote: 'Adverse events were mild' })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'corrected');
  assert.equal(out.body, article([A1, A2]));
});

test('a rewrite that is a reference-shaped heading is not accepted into the corrected body', async () => {
  // The quote relates to the label ("findings"), so only the splitter rule can refuse the rewrite.
  const packet = { ...PACKET, abstract: `${ABSTRACT} The findings of the trial were mild.` };
  const verify = contentVerify();
  const item = itemOf(article([A1, BAD1, A2]));
  const report = await runFactCheck({ item, packet, verify, mode: 'shadow' });
  const corrector = stubCorrector((p, listed) => JSON.stringify({ c: listed.map(i => ({ i, action: 'rewrite', text: '**Key findings**', quote: 'The findings of the trial were mild' })) }));
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheckWith(verify) });
  assert.equal(out.body.includes('Key findings'), false, `label heading accepted into body: ${JSON.stringify(out.body)}`);
  assert.equal(out.verdict, 'corrected');
  assert.equal(out.body, article([A1, A2]));
});

// ── Property E and the round limit ────────────────────────────────────────

test('maxRounds 0 is read as one round', async () => {
  const { item, report, packet, stubborn } = await stubbornSetup();
  const corrector = removeAll();
  const out = await correctArticle({ item, source: packet, report, maxRounds: 0, corrector, runCheck: recheckWith(stubborn) });
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.rounds, 1);
  assert.equal(corrector.calls.length, 1);
});

test('maxRounds that is not a number is read as the default of 2 rounds', async () => {
  const { item, report, packet, stubborn } = await stubbornSetup();
  const corrector = removeAll();
  const out = await correctArticle({ item, source: packet, report, maxRounds: 'many', corrector, runCheck: recheckWith(stubborn) });
  assert.equal(out.rounds, 2);
  assert.equal(corrector.calls.length, 2);
});

test('a rejected answer is asked again once in round 2, and then the loop ends with two calls', async () => {
  const { item, report, packet, stubborn } = await stubbornSetup();
  let calls = 0;
  const out = await correctArticle({ item, source: packet, report, maxRounds: 2, corrector: async () => { calls++; return 'not json'; }, runCheck: recheckWith(stubborn) });
  assert.equal(out.verdict, 'blocked');
  assert.equal(calls, 2, 'a rejected answer is asked again in round 2, then the loop ends');
  assert.equal(out.body, item.body);
});

// ── MAX_TARGETS boundary ──────────────────────────────────────────────────

const failing = n => Array.from({ length: n }, (_, k) => `The supplement cured colitis in ${50 + k} percent of cases.`);

test('12 failed sentences reach the corrector in one call; in an article of 13 the result is blocked, because too little is kept', async () => {
  const { item, report, packet, recheck } = await setup([A1, ...failing(12)]);
  const corrector = removeAll();
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(corrector.calls.length, 1);
  assert.equal(out.verdict, 'blocked');
  assert.match(out.reason, /too little checkable text/);
  assert.equal(out.body, item.body);
});

test('13 failed sentences are blocked before any corrector call', async () => {
  const { item, report, packet, recheck } = await setup([A1, ...failing(13)]);
  const corrector = removeAll();
  const out = await correctArticle({ item, source: packet, report, corrector, runCheck: recheck });
  assert.equal(out.verdict, 'blocked');
  assert.equal(corrector.calls.length, 0);
  assert.equal(out.body, item.body);
});

test('planCorrection gives 12 targets and refuses 13, with the same report', async () => {
  const twelve = await setup([A1, ...failing(12)]);
  const thirteen = await setup([A1, ...failing(13)]);
  const p12 = planCorrection({ item: twelve.item, source: PACKET, report: twelve.report });
  const p13 = planCorrection({ item: thirteen.item, source: PACKET, report: thirteen.report });
  assert.equal(p12.ok, true);
  assert.equal(p12.targets.length, 12);
  assert.equal(p13.ok, false);
  assert.match(p13.reason, /too many/);
});

// ── Empty body and a re-check that holds only A1 ──────────────────────────

test('the input item and the input report are not changed by a corrected run', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const before = JSON.stringify([item, report]);
  await correctArticle({ item, source: packet, report, corrector: removeAll(), runCheck: recheck });
  assert.equal(JSON.stringify([item, report]), before);
});

test('the input item and the input report are not changed by a blocked run', async () => {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const before = JSON.stringify([item, report]);
  await correctArticle({ item, source: packet, report, corrector: async () => { throw new Error('x'); }, runCheck: recheck });
  assert.equal(JSON.stringify([item, report]), before);
});

test('every edit of a blocked run is recorded as not applied', async () => {
  const { item, report, packet } = await setup([A1, BAD1, A2]);
  const out = await correctArticle({
    item, source: packet, report, corrector: removeAll(), maxRounds: 1,
    runCheck: async () => ({ verdict: 'blocked', reason: 'checks_failed', counts: { pass: 1, fail: 1, note: 0 }, areas: {}, checks: [] }),
  });
  assert.equal(out.verdict, 'blocked');
  assert.ok(out.edits.length >= 1);
  assert.equal(out.edits.every(e => e.applied === false), true);
});

// ── applyCorrection ───────────────────────────────────────────────────────

function fakeKv(initial) {
  const store = new Map(Object.entries(initial));
  const calls = [];
  return {
    store, calls,
    get: async k => { calls.push(['get', k]); return store.has(k) ? structuredClone(store.get(k)) : null; },
    set: async (k, v) => { calls.push(['set', k]); store.set(k, structuredClone(v)); return 'OK'; },
  };
}

async function correctedResult() {
  const { item, report, packet, recheck } = await setup([A1, BAD1, A2]);
  const result = await correctArticle({ item, source: packet, report, runCheck: recheck, corrector: removeAll() });
  assert.equal(result.verdict, 'corrected');
  return { item, result };
}

test('applyCorrection writes nothing when the snapshot throws', async () => {
  const { item, result } = await correctedResult();
  const kv = fakeKv({ 'content:c1': { id: 'c1', ...item, versions: [], auditLog: [] } });
  const out = await applyCorrection({ id: 'c1', result, kv, snapshotBody: () => { throw new Error('snapshot disk full'); }, logEvent });
  assert.equal(out.applied, false);
  assert.match(out.reason, /snapshot disk full/);
  assert.equal(kv.calls.some(c => c[0] === 'set'), false);
  assert.equal(kv.store.get('content:c1').body, item.body);
});

test('applyCorrection writes nothing when logEvent throws (the event comes before the save)', async () => {
  const { item, result } = await correctedResult();
  const kv = fakeKv({ 'content:c1': { id: 'c1', ...item, versions: [], auditLog: [] } });
  const out = await applyCorrection({ id: 'c1', result, kv, snapshotBody, logEvent: () => { throw new Error('log down'); } });
  assert.equal(out.applied, false);
  assert.match(out.reason, /log down/);
  assert.equal(kv.calls.some(c => c[0] === 'set'), false);
  assert.equal(kv.store.get('content:c1').body, item.body);
});

test('applyCorrection reports applied false when the save itself throws', async () => {
  const { item, result } = await correctedResult();
  const kv = { get: async () => ({ id: 'c1', ...item, versions: [], auditLog: [] }), set: async () => { throw new Error('kv write failed'); } };
  const out = await applyCorrection({ id: 'c1', result, kv, snapshotBody, logEvent });
  assert.equal(out.applied, false);
  assert.match(out.reason, /kv write failed/);
});

test('applyCorrection with an unreadable date writes nothing', async () => {
  const { item, result } = await correctedResult();
  const kv = fakeKv({ 'content:c1': { id: 'c1', ...item, versions: [], auditLog: [] } });
  const out = await applyCorrection({ id: 'c1', result, kv, snapshotBody, logEvent, now: 'not a date' });
  assert.equal(out.applied, false);
  assert.equal(kv.calls.some(c => c[0] === 'set'), false);
});

test('applyCorrection applied a second time is refused as text_changed, and the version list does not grow', async () => {
  const { item, result } = await correctedResult();
  const kv = fakeKv({ 'content:c1': { id: 'c1', ...item, versions: [], auditLog: [] } });
  const first = await applyCorrection({ id: 'c1', result, kv, snapshotBody, logEvent });
  assert.equal(first.applied, true);
  const second = await applyCorrection({ id: 'c1', result, kv, snapshotBody, logEvent });
  assert.deepEqual(second, { applied: false, reason: 'text_changed' });
  assert.equal(kv.store.get('content:c1').versions.length, 1);
  assert.equal(kv.store.get('content:c1').auditLog.length, 1);
});

test('applyCorrection with a body that is only whitespace is refused as incomplete_result', async () => {
  const { item, result } = await correctedResult();
  const kv = fakeKv({ 'content:c1': { id: 'c1', ...item } });
  const out = await applyCorrection({ id: 'c1', result: { ...result, body: '   \n  ' }, kv, snapshotBody, logEvent });
  assert.deepEqual(out, { applied: false, reason: 'incomplete_result' });
  assert.equal(kv.calls.some(c => c[0] === 'set'), false);
});

test('applyCorrection with an id that is not a string is refused before any read', async () => {
  const { result } = await correctedResult();
  const kv = fakeKv({});
  const out = await applyCorrection({ id: 42, result, kv, snapshotBody, logEvent });
  assert.deepEqual(out, { applied: false, reason: 'no id' });
  assert.equal(kv.calls.length, 0);
});

// ── A removal must not change which sentences the re-check reads ──────────

test('removing a claim heading that ended the reference section is blocked: the line after it would no longer be read', async () => {
  const NL = String.fromCharCode(10);
  const claimHeading = 'Remission cured colitis in all cases';
  const tail = 'Smith J, Lee K reported calm results in 2019 overall.';
  const body = [A1, '', '## References', '', REFERENCE, '', `## ${claimHeading}`, '', tail, ''].join(NL);
  const item = { title: 'T', body };
  const report = {
    verdict: 'blocked', reason: 'checks_failed', areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' },
    counts: { pass: 1, fail: 1, note: 0 }, bodyHash: sha256(body), titleHash: sha256('T'),
    checks: [{ id: 'claims.unsupported', area: 'claims', result: 'fail', defect: 3, index: 2, detail: 'not in the source', excerpt: claimHeading }],
  };
  const plan = planCorrection({ item, source: PACKET, report });
  assert.equal(plan.ok, true, plan.reason);
  let rechecks = 0;
  const pass = async ({ item: it }) => { rechecks++; return { verdict: 'pass', reason: null, counts: { pass: 1, fail: 0, note: 0 }, areas: { citation: 'checked', numbers: 'checked', claims: 'checked', title: 'checked' }, bodyHash: sha256(it.body), titleHash: sha256(it.title), checks: [], notes: [], edits: [] }; };
  const out = await correctArticle({ item, source: PACKET, report, corrector: removeAll(), runCheck: pass });
  assert.equal(out.verdict, 'blocked');
  assert.match(out.reason, /changes which sentences the re-check reads/);
  assert.equal(rechecks, 0, 'the body is not sent to the re-check');
  assert.equal(out.body, body);
});
