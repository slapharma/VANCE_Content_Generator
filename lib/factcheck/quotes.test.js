import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlTitle, makeContains, normaliseQuoteText, quoteRelatesTo, MIN_QUOTE_CHARS } from './quotes.js';

// A test helper for the quote control only (the claims judging itself is tested in claims.test.js):
// a supported or contradicted claim whose quote is not in the source becomes "unsupported".
function controlClaims(claims, { sourceText }) {
  const inSource = makeContains(sourceText);
  let quoteFailures = 0;
  const out = claims.map(c => {
    if ((c.verdict === 'supported' || c.verdict === 'contradicted') && (!c.quote || !inSource(c.quote, MIN_QUOTE_CHARS))) {
      quoteFailures++;
      return { ...c, verdict: 'unsupported', quote: '', controlNote: 'the verifier gave a quote that is not in the source' };
    }
    return c;
  });
  return { claims: out, quoteFailures };
}

// Typography characters are built from code points, so this file holds no escapes or invisible characters.
const LEFT_DQ = String.fromCharCode(0x201c);
const RIGHT_DQ = String.fromCharCode(0x201d);
const RIGHT_SQ = String.fromCharCode(0x2019);
const EN_DASH = String.fromCharCode(0x2013);
const EM_DASH = String.fromCharCode(0x2014);
const NBSP = String.fromCharCode(0xa0);
const SOFT_HYPHEN = String.fromCharCode(0xad);
const TAB = String.fromCharCode(9);
const NEWLINE = String.fromCharCode(10);
const L_STROKE = String.fromCharCode(0x142);
const O_ACUTE = String.fromCharCode(0xf3);

const SOURCE = 'Results: Calprotectin fell by 35 percent in the active arm. Adverse events were mild.';
const ARTICLE = 'Calprotectin fell by 35 percent in the active arm. Adverse events were mild.';
const EXCERPT = 'Calprotectin fell by 35 percent in the active arm.';
const QUOTE = 'Calprotectin fell by 35 percent in the active arm.';

test('normaliseQuoteText leaves plain text unchanged', () => {
  assert.equal(normaliseQuoteText('Calprotectin fell.'), 'Calprotectin fell.');
});

test('normaliseQuoteText trims the ends and collapses runs of spaces', () => {
  assert.equal(normaliseQuoteText('  a   b  '), 'a b');
});

test('normaliseQuoteText of null is an empty string', () => {
  assert.equal(normaliseQuoteText(null), '');
});

test('normaliseQuoteText does not change case', () => {
  assert.equal(normaliseQuoteText('Calprotectin'), 'Calprotectin');
});

test('makeContains is false for a needle shorter than the minimum, even when it is in the text', () => {
  const contains = makeContains('the patients were treated');
  assert.equal(contains('the', 12), false);
});

test('makeContains is false for every needle when the text is missing', () => {
  const contains = makeContains(null);
  assert.equal(contains(QUOTE, 12), false);
});

test('accepts a quote that is an exact substring of the source', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: QUOTE, designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'supported');
  assert.equal(out.claims[0].quote, QUOTE);
  assert.equal(out.quoteFailures, 0);
});

test('rejects a quote that differs from the source by one word', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: 'Calprotectin rose by 35 percent in the active arm.', designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
  assert.equal(out.quoteFailures, 1);
});

test('rejects a quote that differs from the source by one digit', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: 'Calprotectin fell by 36 percent in the active arm.', designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
});

test('rejects a quote that differs from the source only by letter case', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: 'calprotectin fell by 35 percent in the active arm.', designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
});

test('accepts straight quote marks in the quote for curly quote marks in the source', () => {
  const source = 'The authors wrote ' + LEFT_DQ + 'calprotectin fell' + RIGHT_DQ + ' by 35 percent in the active arm.';
  const article = 'The authors wrote "calprotectin fell" by 35 percent in the active arm.';
  const quote = 'The authors wrote "calprotectin fell" by 35 percent in the active arm.';
  const out = controlClaims(
    [{ excerpt: article, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: article },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('accepts curly quote marks in the quote for straight quote marks in the source', () => {
  const source = 'The authors wrote "calprotectin fell" by 35 percent in the active arm.';
  const article = 'The authors wrote "calprotectin fell" by 35 percent in the active arm.';
  const quote = 'The authors wrote ' + LEFT_DQ + 'calprotectin fell' + RIGHT_DQ + ' by 35 percent in the active arm.';
  const out = controlClaims(
    [{ excerpt: article, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: article },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('accepts a curly apostrophe in the source for a straight apostrophe in the quote', () => {
  const source = 'The trial' + RIGHT_SQ + 's primary endpoint was calprotectin in the active arm.';
  const article = "The trial's primary endpoint was calprotectin in the active arm.";
  const quote = "The trial's primary endpoint was calprotectin in the active arm.";
  const out = controlClaims(
    [{ excerpt: article, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: article },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('accepts an en dash in the source for a hyphen in the quote', () => {
  const source = 'Two groups: active' + EN_DASH + 'placebo were compared.';
  const article = 'Two groups: active-placebo were compared.';
  const quote = 'Two groups: active-placebo were compared.';
  const out = controlClaims(
    [{ excerpt: article, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: article },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('accepts an em dash in the source for a hyphen in the quote', () => {
  const source = 'Two groups: active' + EM_DASH + 'placebo were compared.';
  const article = 'Two groups: active-placebo were compared.';
  const quote = 'Two groups: active-placebo were compared.';
  const out = controlClaims(
    [{ excerpt: article, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: article },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('accepts a run of spaces, a tab and a line break in the source for one space in the quote', () => {
  const source = 'Calprotectin fell' + NEWLINE + NEWLINE + '   by 35 percent in the active arm.';
  const quote = 'Calprotectin fell by' + TAB + '35 percent in the active arm.';
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('accepts a no-break space in the source for a normal space in the quote', () => {
  const source = 'Calprotectin' + NBSP + 'fell by 35 percent in the active arm.';
  const quote = 'Calprotectin fell by 35 percent in the active arm.';
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('ignores a soft hyphen in the source, so a quote without it is accepted', () => {
  const source = 'Calpro' + SOFT_HYPHEN + 'tectin fell by 35 percent in the active arm.';
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: QUOTE, designIssue: null }],
    { sourceText: source, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('a Polish letter with a stroke in the quote matches the same letter in the source', () => {
  const source = 'Patients from ' + L_STROKE + 'odz reported a fall in calprotectin.';
  const article = 'Patients from ' + L_STROKE + 'odz reported a fall in calprotectin.';
  const quote = 'Patients from ' + L_STROKE + 'odz reported a fall in calprotectin.';
  const out = controlClaims(
    [{ excerpt: article, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: article },
  );
  assert.equal(out.claims[0].verdict, 'supported');
});

test('a plain l in the quote does not match a stroked l in the source', () => {
  const source = 'Patients from ' + L_STROKE + 'odz reported a fall in calprotectin.';
  const article = 'Patients from ' + L_STROKE + 'odz reported a fall in calprotectin.';
  const quote = 'Patients from lodz reported a fall in calprotectin.';
  const out = controlClaims(
    [{ excerpt: article, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: article },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
});

test('a Polish o with an acute accent in the quote does not match a plain o in the source', () => {
  const source = 'Patients from Lodz reported a fall in calprotectin.';
  const article = 'Patients from Lodz reported a fall in calprotectin.';
  const quote = 'Patients from L' + O_ACUTE + 'dz reported a fall in calprotectin.';
  const out = controlClaims(
    [{ excerpt: article, verdict: 'supported', quote, designIssue: null }],
    { sourceText: source, articleText: article },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
});

test('a fabricated quote on a supported claim becomes unsupported with an empty quote', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: 'Calprotectin rose by 90 percent in every arm.', designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
  assert.equal(out.claims[0].quote, '');
  assert.equal(out.claims[0].controlNote, 'the verifier gave a quote that is not in the source');
});

test('a fabricated quote on a contradicted claim becomes unsupported', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'contradicted', quote: 'Calprotectin rose by 90 percent in every arm.', designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
  assert.equal(out.quoteFailures, 1);
});

test('an empty quote on a supported claim becomes unsupported', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: '', designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
  assert.equal(out.quoteFailures, 1);
});

test('an empty quote on a contradicted claim becomes unsupported', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'contradicted', quote: '', designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
});

test('a quote shorter than the minimum is not accepted even when it is in the source', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: '35 percent', designIssue: null }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
});

test('when the source text is missing, no supported claim keeps its verdict', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: QUOTE, designIssue: null }],
    { sourceText: null, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].verdict, 'unsupported');
});

test('keeps the design issue on a claim whose quote is accepted', () => {
  const out = controlClaims(
    [{ excerpt: EXCERPT, verdict: 'supported', quote: QUOTE, designIssue: 'cohort' }],
    { sourceText: SOURCE, articleText: ARTICLE },
  );
  assert.equal(out.claims[0].designIssue, 'cohort');
});

test('controlTitle keeps a title quote that is in the source and marks it verified', () => {
  const out = controlTitle({ verdict: 'overstated', quote: QUOTE, detail: 'Too strong.' }, { sourceText: SOURCE });
  assert.equal(out.quote, QUOTE);
  assert.equal(out.quoteVerified, true);
});

test('controlTitle clears a title quote that is not in the source', () => {
  const out = controlTitle({ verdict: 'overstated', quote: 'Calprotectin cured every patient in the trial.', detail: 'Too strong.' }, { sourceText: SOURCE });
  assert.equal(out.quote, '');
  assert.equal(out.quoteVerified, false);
  assert.equal(out.verdict, 'overstated');
});

test('controlTitle of a missing title returns it unchanged', () => {
  assert.equal(controlTitle(null, { sourceText: SOURCE }), null);
});

// ── Word boundary ───────────────────────────────────────────────────────────

test('a quote that starts with a digit does not match inside a longer number', () => {
  const contains = makeContains('Remission was 15.2% in the group at week 8.');
  assert.equal(contains('5.2% in the group', MIN_QUOTE_CHARS), false);
});

test('the same quote matches when the source holds it as a whole number', () => {
  const contains = makeContains('Remission was 5.2% in the group at week 8.');
  assert.equal(contains('5.2% in the group', MIN_QUOTE_CHARS), true);
});

test('a quote that ends in a letter does not match when a letter follows it in the source', () => {
  const contains = makeContains('The group had a remission rate of 5 percentage points.');
  assert.equal(contains('a remission rate of 5 percent', MIN_QUOTE_CHARS), false);
});

test('a quote that starts or ends with punctuation needs no boundary', () => {
  const contains = makeContains('xx(remission in 12 weeks)yy');
  assert.equal(contains('(remission in 12 weeks)', MIN_QUOTE_CHARS), true);
});

test('the quote "5.2% in the group" is not found inside "15.2% in the group"', () => {
  const contains = makeContains('Remission was 15.2% in the group at week 8.');
  assert.equal(contains('5.2% in the group', MIN_QUOTE_CHARS), false);
});

test('"in the treatment group" is not found inside "within the treatment groups" (letter before and after)', () => {
  const contains = makeContains('Effects were seen within the treatment groups only.');
  assert.equal(contains('in the treatment group', MIN_QUOTE_CHARS), false);
});

test('a quote of exactly MIN_QUOTE_CHARS characters is accepted, one character fewer is refused', () => {
  const contains = makeContains('Calprotectin fell by 35%. Adverse events were mild.');
  assert.equal(contains('fell by 35%.', MIN_QUOTE_CHARS), true); // 12 characters
  assert.equal(contains('fell by 35%', MIN_QUOTE_CHARS), false); // 11 characters
});

test('a quote with a leading and a trailing double quote mark is found in the source', () => {
  const contains = makeContains('He wrote "calprotectin fell by 35 percent" in the report.');
  assert.equal(contains('"calprotectin fell by 35 percent"', MIN_QUOTE_CHARS), true);
});

test('a source curly apostrophe matches a quote straight apostrophe, and the reverse', () => {
  const curly = makeContains('The patient' + RIGHT_SQ + 's gut settled.');
  const straight = makeContains("The patient's gut settled.");
  assert.equal(curly("The patient's gut settled.", MIN_QUOTE_CHARS), true);
  assert.equal(straight('The patient' + RIGHT_SQ + 's gut settled.', MIN_QUOTE_CHARS), true);
});

test('an en dash range in the source matches a hyphen range in the quote, and the reverse', () => {
  const dashSource = makeContains('Doses of 12' + EN_DASH + '16 weeks were given.');
  const hyphenSource = makeContains('Doses of 12-16 weeks were given.');
  assert.equal(dashSource('Doses of 12-16 weeks', MIN_QUOTE_CHARS), true);
  assert.equal(hyphenSource('Doses of 12' + EN_DASH + '16 weeks', MIN_QUOTE_CHARS), true);
});

test('a no-break space in the quote matches a normal space in the source', () => {
  const contains = makeContains('Calprotectin fell by 35 percent.');
  assert.equal(contains('Calprotectin' + NBSP + 'fell by 35 percent.', MIN_QUOTE_CHARS), true);
});

test('a quote whose first letter is in the other case is not found, even with the rest identical', () => {
  const contains = makeContains('Calprotectin fell by 35 percent.');
  assert.equal(contains('calprotectin fell by 35 percent.', MIN_QUOTE_CHARS), false);
});

// ── Relevance of a quote to a sentence ──────────────────────────────────────

test('a sentence with a number needs one of its numbers in the quote', () => {
  assert.equal(quoteRelatesTo('Calprotectin fell by 35 percent in the active arm.', 'Calprotectin fell by 35 percent in the active arm.').ok, true);
  const other = quoteRelatesTo('Calprotectin fell by 35 percent in the active arm.', 'Adverse events were mild and transient in both arms.');
  assert.equal(other.ok, false);
  assert.match(other.why, /numbers/);
});

test('a decimal written with a comma in the quote matches the sentence decimal point, and the reverse', () => {
  assert.equal(quoteRelatesTo('The dose was 61.49 units.', 'The dose was 61,49 units in total.').ok, true);
  assert.equal(quoteRelatesTo('The dose was 61,49 units.', 'The dose was 61.49 units in total.').ok, true);
});

test('a decimal that differs in its last place is not the same number', () => {
  assert.equal(quoteRelatesTo('The dose was 61.49 units.', 'The dose was 61.48 units in total.').ok, false);
});

test('a sentence with a number written as a word is not a numeric sentence: a quote with no digit is not refused for it', () => {
  // numbers.js reads number words on the source side only; the relevance rule reads digits.
  assert.equal(quoteRelatesTo('Patients were followed for twelve weeks.', 'Patients were followed for a long time.').ok, true);
});

test('a bare small integer with no unit is not a number for the relevance rule', () => {
  // "3 arms" has no unit word after the 3, so the 3 is plain language and does not count.
  assert.equal(quoteRelatesTo('The study had 3 arms.', 'Patients were randomised to the arms.').ok, true);
});

test('a small integer followed by a count noun is a number: the quote must hold it', () => {
  // "patients" is a unit word, so "3 patients" is a number and the quote needs a 3.
  assert.equal(quoteRelatesTo('3 patients improved in the trial.', 'Improvement was seen in the trial.').ok, false);
});

test('a year in the sentence is not a number for the relevance rule', () => {
  const out = quoteRelatesTo('The trial was reported in 2019.', 'The trial was reported in full in 2020.');
  assert.equal(out.ok, true);
  assert.equal(out.weak, false);
});

test('a real quote about something else is not relevant to a sentence with numbers', () => {
  assert.equal(quoteRelatesTo('Remission was 58% at week 12.', 'Patients were randomised to the active or the control arm.').ok, false);
});

test('a sentence with no number and high word overlap with the quote is not weak', () => {
  // Six content words in the sentence; the quote shares four, which is at least the 40 percent need of three.
  const sentence = 'Adverse events were mild and transient in both treatment arms.';
  const out = quoteRelatesTo(sentence, 'Adverse events were mild in both arms.');
  assert.equal(out.ok, true);
  assert.equal(out.weak, false);
});

test('a sentence with no number and low word overlap is ok and weak, so the reviewer is told to read both', () => {
  // Low overlap is a hint, not a failure: the verdict stays with the verifier.
  const sentence = 'Adverse events were mild and transient in both treatment arms.';
  const out = quoteRelatesTo(sentence, 'Mild effects only.');
  assert.equal(out.ok, true);
  assert.equal(out.weak, true);
  assert.match(out.why, /shares 1 of 6 content words/);
});

test('a sentence with one or two content words is not weak when one of them is in the quote', () => {
  const out = quoteRelatesTo('Safety was good.', 'No safety signal was seen in the trial.');
  assert.equal(out.ok, true);
  assert.equal(out.weak, false);
});

test('a sentence with one or two content words is ok and weak when none of them is in the quote', () => {
  const out = quoteRelatesTo('Safety was good.', 'The weather was warm in the town.');
  assert.equal(out.ok, true);
  assert.equal(out.weak, true);
});

test('a sentence with no content word and no number is ok and weak, because there is nothing to compare', () => {
  const out = quoteRelatesTo('It did so.', 'It did so in the trial and the group.');
  assert.equal(out.ok, true);
  assert.equal(out.weak, true);
  assert.match(out.why, /no content word/);
});

test('words are compared on their first 5 letters, with accents folded', () => {
  assert.equal(quoteRelatesTo('Inflammation was reduced markedly.', 'A marked reduction of inflammatory activity was seen.').ok, true);
});
