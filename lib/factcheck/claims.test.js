import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSentenceAnswer, judgeSentences, hasStudyCue, hasNegation, isAbsenceStatement } from './claims.js';

const SOURCE = 'Results: Calprotectin fell by 35 percent in the active arm. Adverse events were mild and transient in both arms.';
const S1 = { i: 1, text: 'Calprotectin fell by 35 percent in the active arm.' };
const S2 = { i: 2, text: 'Adverse events were mild and transient in both arms.' };
const Q1 = 'Calprotectin fell by 35 percent in the active arm.';
const Q2 = 'Adverse events were mild and transient in both arms.';

function entry(i, v, q = '', design = '') {
  return { i, v, q, design };
}

function judge(sentences, rows) {
  const entries = new Map(rows.map(r => [r.i, { v: r.v, q: r.q || '', design: r.design || '' }]));
  return judgeSentences({ sentences, entries, sourceText: SOURCE });
}

// ── validateSentenceAnswer ──────────────────────────────────────────────────

test('validateSentenceAnswer accepts exactly one entry for every index', () => {
  const out = validateSentenceAnswer([entry(2, 'none'), entry(1, 'supported', Q1)], 2);
  assert.equal(out.ok, true);
  assert.deepEqual([...out.entries.keys()].sort(), [1, 2]);
  assert.deepEqual(out.entries.get(1), { v: 'supported', q: Q1, design: '' });
});

test('validateSentenceAnswer rejects an answer that is not a list', () => {
  assert.equal(validateSentenceAnswer({}, 2).ok, false);
  assert.equal(validateSentenceAnswer(undefined, 2).ok, false);
});

test('validateSentenceAnswer names the missing indexes, at most 5, and fills nothing in', () => {
  const out = validateSentenceAnswer([entry(1, 'none')], 9);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'the verifier gave no verdict for sentence 2, 3, 4, 5, 6 and 3 more');
});

test('validateSentenceAnswer rejects a duplicate index', () => {
  const out = validateSentenceAnswer([entry(1, 'none'), entry(1, 'none'), entry(2, 'none')], 2);
  assert.equal(out.ok, false);
  assert.match(out.reason, /sentence 1 more than one verdict/);
});

test('validateSentenceAnswer rejects an index outside 1..N, zero, a fraction and a string', () => {
  for (const bad of [0, 3, -1, 1.5, '1', null]) {
    const out = validateSentenceAnswer([entry(bad, 'none'), entry(2, 'none')], 2);
    assert.equal(out.ok, false, `index ${JSON.stringify(bad)} must be refused`);
  }
});

test('validateSentenceAnswer rejects an unknown verdict, one with the wrong case, and a missing one', () => {
  for (const bad of ['maybe', 'Supported', '', undefined, 7]) {
    const out = validateSentenceAnswer([entry(1, bad)], 1);
    assert.equal(out.ok, false, `verdict ${JSON.stringify(bad)} must be refused`);
  }
});

test('validateSentenceAnswer rejects a q that is not text', () => {
  for (const bad of [35, {}, ['x'], true]) {
    const out = validateSentenceAnswer([{ i: 1, v: 'supported', q: bad }], 1);
    assert.equal(out.ok, false, `q ${JSON.stringify(bad)} must be refused`);
  }
});

test('validateSentenceAnswer reads a missing or null q as an empty quote', () => {
  assert.equal(validateSentenceAnswer([{ i: 1, v: 'none' }], 1).entries.get(1).q, '');
  assert.equal(validateSentenceAnswer([{ i: 1, v: 'none', q: null, design: null }], 1).entries.get(1).design, '');
});

test('validateSentenceAnswer rejects a design note that is not text', () => {
  assert.equal(validateSentenceAnswer([{ i: 1, v: 'none', design: 3 }], 1).ok, false);
});

test('validateSentenceAnswer rejects an entry that is not an object', () => {
  assert.equal(validateSentenceAnswer(['1'], 1).ok, false);
  assert.equal(validateSentenceAnswer([[1]], 1).ok, false);
  assert.equal(validateSentenceAnswer([null], 1).ok, false);
});

test('validateSentenceAnswer cuts a quote to 800 characters and a design note to 300', () => {
  const out = validateSentenceAnswer([{ i: 1, v: 'supported', q: 'q'.repeat(5000), design: 'd'.repeat(5000) }], 1);
  assert.equal(out.entries.get(1).q.length, 800);
  assert.equal(out.entries.get(1).design.length, 300);
});

test('validateSentenceAnswer keeps only the known fields', () => {
  const out = validateSentenceAnswer([{ i: 1, v: 'none', q: '', design: '', excerpt: 'invented article text' }], 1);
  assert.deepEqual(Object.keys(out.entries.get(1)).sort(), ['design', 'q', 'v']);
});

test('validateSentenceAnswer names one missing index out of 30 and no other', () => {
  const rows = Array.from({ length: 30 }, (_, k) => k + 1).filter(i => i !== 17).map(i => entry(i, 'none'));
  const out = validateSentenceAnswer(rows, 30);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'the verifier gave no verdict for sentence 17');
});

test('validateSentenceAnswer gives the outside-range reason for a negative index', () => {
  const out = validateSentenceAnswer([entry(-1, 'none'), entry(1, 'none')], 1);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'a verdict has an index outside 1 to 1');
});

test('validateSentenceAnswer treats a __proto__ key in an answer as plain data', () => {
  const raw = JSON.parse('[{"i":1,"v":"none","q":"","__proto__":{"v":"supported"}}]');
  const out = validateSentenceAnswer(raw, 1);
  assert.equal(out.ok, true);
  assert.equal(out.entries.get(1).v, 'none');
  assert.equal(({}).v, undefined);
});

// ── judgeSentences: the mapping ─────────────────────────────────────────────

test('a supported sentence with a real quote that is about it is a pass and carries the server sentence', () => {
  const { checks } = judge([S1], [entry(1, 'supported', Q1)]);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].id, 'claims.supported');
  assert.equal(checks[0].result, 'pass');
  assert.equal(checks[0].excerpt, S1.text);
  assert.equal(checks[0].quote, Q1);
  assert.equal(checks[0].index, 1);
});

test('a supported sentence with a quote that is not in the source is a defect 3 failure', () => {
  const { checks } = judge([S1], [entry(1, 'supported', 'Calprotectin rose by 90 percent in every arm.')]);
  assert.equal(checks[0].result, 'fail');
  assert.equal(checks[0].defect, 3);
  assert.match(checks[0].detail, /not in the source/);
});

test('a supported sentence with an empty quote, or a quote under 12 characters, is a defect 3 failure', () => {
  assert.equal(judge([S1], [entry(1, 'supported', '')]).checks[0].defect, 3);
  assert.equal(judge([S1], [entry(1, 'supported', '35 percent')]).checks[0].defect, 3);
});

test('a supported sentence whose quote is real but about something else is a defect 3 failure that says so', () => {
  const { checks } = judge([S1], [entry(1, 'supported', Q2)]);
  assert.equal(checks[0].result, 'fail');
  assert.equal(checks[0].defect, 3);
  assert.match(checks[0].detail, /not about this sentence/);
});

test('a contradicted sentence is a defect 2 failure and keeps a real quote', () => {
  const { checks } = judge([S1], [entry(1, 'contradicted', Q1)]);
  assert.equal(checks[0].id, 'claims.contradicted');
  assert.equal(checks[0].defect, 2);
  assert.equal(checks[0].quote, Q1);
});

test('a contradicted sentence whose quote is not in the source stays a defect 2 failure and says so', () => {
  const { checks } = judge([S1], [entry(1, 'contradicted', 'The source says the opposite of this.')]);
  assert.equal(checks[0].result, 'fail');
  assert.equal(checks[0].defect, 2);
  assert.equal(checks[0].quote, null);
  assert.match(checks[0].detail, /quote is not in the source/);
});

test('a contradicted sentence is not held to the relevance control', () => {
  const { checks } = judge([S1], [entry(1, 'contradicted', Q2)]);
  assert.equal(checks[0].defect, 2);
  assert.equal(checks[0].quote, Q2);
});

test('an unsupported sentence is a defect 3 failure with no quote', () => {
  const { checks } = judge([S1], [entry(1, 'unsupported')]);
  assert.equal(checks[0].defect, 3);
  assert.equal(checks[0].quote, null);
});

test('a background sentence with no study cue is a note and is listed for the number downgrade', () => {
  const s = { i: 1, text: 'Butyrate is a short chain fatty acid made by gut bacteria.' };
  const out = judge([s], [entry(1, 'background')]);
  assert.equal(out.checks[0].result, 'note');
  assert.equal(out.checks[0].defect, null);
  assert.deepEqual(out.backgroundNoCue, [s.text]);
});

test('a background sentence with a study cue is a defect 3 failure', () => {
  const s = { i: 1, text: 'Patients were followed for twelve weeks.' };
  const out = judge([s], [entry(1, 'background')]);
  assert.equal(out.checks[0].result, 'fail');
  assert.equal(out.checks[0].defect, 3);
  assert.match(out.checks[0].detail, /reads as a claim about the study/);
  assert.deepEqual(out.backgroundNoCue, []);
});

test('a none sentence with no number and no cue gives no check', () => {
  const s = { i: 1, text: 'Read on to find out more.' };
  assert.deepEqual(judge([s], [entry(1, 'none')]).checks, []);
});

test('a none sentence that holds a number is a defect 3 failure', () => {
  const s = { i: 1, text: 'Calprotectin fell by 35 percent.' };
  const out = judge([s], [entry(1, 'none')]);
  assert.equal(out.checks[0].defect, 3);
});

test('a none sentence with a study cue is a defect 3 failure', () => {
  const s = { i: 1, text: 'The trial was randomised and double blind.' };
  assert.equal(judge([s], [entry(1, 'none')]).checks[0].defect, 3);
});

test('a design note adds a defect 5 failure next to the sentence result', () => {
  const { checks } = judge([S1], [entry(1, 'supported', Q1, 'cohort')]);
  assert.deepEqual(checks.map(c => c.id), ['claims.supported', 'claims.design']);
  assert.equal(checks[1].defect, 5);
  assert.equal(checks[1].detail, 'Study-design wording: cohort');
  assert.equal(checks[1].quote, Q1);
});

test('a design note on a none or background sentence is still a defect 5 failure', () => {
  const s = { i: 1, text: 'Read on.' };
  const { checks } = judge([s], [entry(1, 'none', '', 'multicentre')]);
  assert.deepEqual(checks.map(c => c.defect), [5]);
});

test('judgeSentences keeps the order of the sentences and cuts the text to 220 characters', () => {
  const long = { i: 2, text: 'Patients recovered ' + 'x'.repeat(500) };
  const out = judge([S1, long], [entry(1, 'supported', Q1), entry(2, 'unsupported')]);
  assert.deepEqual(out.checks.map(c => c.index), [1, 2]);
  assert.equal(out.checks[1].excerpt.length, 220);
});

test('NEGATIVE CONTROL: every sentence with a number labelled supported with an off-topic real quote ends as failures', () => {
  // Both sentences hold a number. Q2 is a real quote from the source, but it holds neither number.
  const S5 = { i: 2, text: 'Remission was 58 percent at week 12.' };
  const out = judge([S1, S5], [entry(1, 'supported', Q2), entry(2, 'supported', Q2)]);
  assert.deepEqual(out.checks.map(c => c.result), ['fail', 'fail']);
  assert.deepEqual(out.checks.map(c => c.defect), [3, 3]);
  assert.match(out.checks[0].detail, /not about this sentence/);
});

test('a supported sentence with no number and an off-topic real quote is a pass that says to read both', () => {
  // No number and few shared words: a weak hint, not a failure (see quotes.js).
  const out = judge([S2], [entry(2, 'supported', Q1)]);
  assert.equal(out.checks[0].result, 'pass');
  assert.match(out.checks[0].detail, /read both/);
});

// ── hasStudyCue ─────────────────────────────────────────────────────────────

test('hasStudyCue finds each kind of cue', () => {
  const cues = [
    'This study enrolled adults.', 'The trial ran for a year.', 'The authors say so.', 'Participants gave consent.',
    'Patients were treated daily.', 'Patients received a capsule.', 'It was randomised.', 'It was randomized.',
    'The placebo arm did worse.', 'The control group did worse.', 'Treatment group results differ.',
    'At baseline the scores were similar.', 'The primary endpoint was met.', 'At follow-up they were well.',
    'The difference was statistically clear.', 'The effect was significant.', 'The p-value was low.',
    'It was p<0.05 for all.', 'It was p = 0.04 overall.', 'About 40% improved.', 'Up to 5 % fewer.',
  ];
  for (const c of cues) assert.equal(hasStudyCue(c), true, c);
});

test('hasStudyCue does not fire on a general statement', () => {
  const plain = [
    'Butyrate is made by gut bacteria.', 'Fibre feeds the colon.', 'The gut lining is one cell thick.',
    'Stress and stepping out of routine can affect digestion.', 'A sign without digits is not a cue: %.',
  ];
  for (const c of plain) assert.equal(hasStudyCue(c), false, c);
});

test('hasStudyCue reads word endings and the word "percent"', () => {
  for (const c of ['Placebos were not used.', 'Enrolment was 40 patients.', 'Calprotectin fell by 35 percent in the active arm.',
    'The difference reached significance.', 'Remission was 12 per cent higher.']) {
    assert.equal(hasStudyCue(c), true, c);
  }
});

test('hasStudyCue uses word boundaries: "preplacebo" and "patients wereabouts" are not cues', () => {
  assert.equal(hasStudyCue('The word preplacebo is made up.'), false);
  assert.equal(hasStudyCue('A step > 3 in the stairs.'), false);
});

test('hasStudyCue matches a cue in capitals, a p-value with = or <, a percent with a space, and a percent before a digit', () => {
  assert.equal(hasStudyCue('The result was Significant.'), true);
  assert.equal(hasStudyCue('It was p<0.05 overall.'), true);
  assert.equal(hasStudyCue('It was p = 0.01 overall.'), true);
  assert.equal(hasStudyCue('Rates were % 42 in all groups.'), true);
});

test('hasStudyCue is false for general statements that hold none of the cue words', () => {
  assert.equal(hasStudyCue('IBS affects quality of life.'), false);
  assert.equal(hasStudyCue('The gut microbiome is diverse.'), false);
});

// ── hasNegation ─────────────────────────────────────────────────────────────

test('hasNegation finds a negative statement', () => {
  assert.equal(hasNegation('The abstract does not report adverse events.'), true);
  assert.equal(hasNegation('No data on dosing were given.'), true);
  assert.equal(hasNegation('Adverse events were not stated.'), true);
  assert.equal(hasNegation("The result wasn't reported."), true);
  assert.equal(hasNegation('Dosing was given without food.'), true);
  assert.equal(hasNegation('Safety cannot be judged from the abstract.'), true);
});

test('hasNegation does not fire on words that only start with a negative', () => {
  assert.equal(hasNegation('The effect was noted in week 12.'), false);
  assert.equal(hasNegation('The notice was sent to nobody in northern sites.'), false);
});

test('hasNegation reads the other ways to say that something is not there', () => {
  for (const s of ['Nothing was reported about safety.', 'Dosing was omitted from the abstract.',
    'Data on dosing are lacking.', 'The dose is unclear.', 'Tolerability data are missing.']) {
    assert.equal(hasNegation(s), true, s);
  }
});

// ── Verdict mapping: absent, background, none, design ───────────────────────

test('an absent sentence that is a negative statement is a note, not a failure', () => {
  const s = { i: 1, text: 'The abstract does not report adverse events.' };
  const { checks } = judge([s], [entry(1, 'absent')]);
  assert.equal(checks[0].id, 'claims.absent');
  assert.equal(checks[0].result, 'note');
  assert.equal(checks[0].defect, null);
});

test('an absent sentence that is not a negative statement is a defect 3 failure', () => {
  const s = { i: 1, text: 'Adverse events were mild.' };
  const { checks } = judge([s], [entry(1, 'absent')]);
  assert.equal(checks[0].result, 'fail');
  assert.equal(checks[0].defect, 3);
  assert.match(checks[0].detail, /it is a claim/);
});

test('absent cannot hide a negative CLAIM: a sentence about what happened is a defect 3 failure', () => {
  for (const text of ['No serious adverse events occurred.', 'There was no difference between groups.',
    'The supplement did not cause any harm.', 'Nobody in the active arm relapsed, and no one withdrew.']) {
    const { checks } = judge([{ i: 1, text }], [entry(1, 'absent')]);
    assert.deepEqual([checks[0].result, checks[0].defect], ['fail', 3], text);
  }
});

test('isAbsenceStatement is true only for a negative sentence about what is reported', () => {
  for (const text of ['The abstract does not report adverse events.', 'No adverse event or tolerability data are reported.',
    'The abstract does not distinguish primary from secondary endpoints.', 'No further demographic details are reported.',
    'Data on dosing are lacking.', 'The dose is unclear.']) {
    assert.equal(isAbsenceStatement(text), true, text);
  }
  for (const text of ['No serious adverse events occurred.', 'There was no difference between groups.',
    'Adverse events were reported in both arms.', 'The trial reported a clear benefit.']) {
    assert.equal(isAbsenceStatement(text), false, text);
  }
});

test('a design note on a contradicted sentence adds a defect 5 failure after the defect 2 failure', () => {
  const { checks } = judge([S1], [entry(1, 'contradicted', Q1, 'cohort')]);
  assert.deepEqual(checks.map(c => c.id), ['claims.contradicted', 'claims.design']);
  assert.deepEqual(checks.map(c => c.defect), [2, 5]);
});
