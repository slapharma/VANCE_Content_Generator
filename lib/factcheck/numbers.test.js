import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkNumbers } from './numbers.js';

// Typography characters are built from code points, so this file holds no escapes or invisible characters.
const MICRO = String.fromCharCode(0xb5);

const ABSTRACT = 'Results: Calprotectin fell by 35 percent in the active arm.';

function packet({ abstract = null, rawText = null, fullText = null } = {}) {
  return { kind: 'pubmed', abstract, rawText, fullText };
}

function failures(checks) {
  return checks.filter(c => c.result === 'fail');
}

function ids(checks) {
  return checks.map(c => c.id);
}

test('a body number that the source has gives a pass and no failure', () => {
  const checks = checkNumbers({ title: 'T', body: 'Calprotectin fell by 35 percent in the active arm.', category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.deepEqual(failures(checks), []);
  assert.equal(checks.find(c => c.id === 'numbers.in_source').result, 'pass');
});

test('a Clinical Review with no number in the body is a defect 4 failure when the source has numbers', () => {
  const checks = checkNumbers({ title: 'T', body: 'This review discusses the mechanism of the disease.', category: 'clinical-reviews' }, packet({ abstract: ABSTRACT }));
  const empty = checks.find(c => c.id === 'numbers.empty_body');
  assert.equal(empty.result, 'fail');
  assert.equal(empty.defect, 4);
});

test('a non-review article with no number in the body is not a defect 4 case', () => {
  const checks = checkNumbers({ title: 'T', body: 'This article discusses the mechanism of the disease.', category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.equal(ids(checks).includes('numbers.empty_body'), false);
});

test('a Clinical Review that has a number in the body does not get a defect 4 failure', () => {
  const checks = checkNumbers({ title: 'T', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews' }, packet({ abstract: ABSTRACT }));
  assert.equal(checks.find(c => c.id === 'numbers.empty_body').result, 'pass');
});

test('a percentage that the source does not have is a defect 6 failure', () => {
  const checks = checkNumbers({ title: 'T', body: 'Calprotectin fell by 58 percent in the active arm.', category: 'news' }, packet({ abstract: ABSTRACT }));
  const bad = failures(checks);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].defect, 6);
  assert.equal(bad[0].id, 'numbers.pct');
});

test('a derived percentage with an unstated denominator is a defect 6 failure that says derived', () => {
  const source = 'Of the 12 patients, 7 responded to treatment.';
  const checks = checkNumbers({ title: 'T', body: '7/12 (58%) responded to treatment.', category: 'news' }, packet({ abstract: source }));
  const bad = failures(checks);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].defect, 6);
  assert.ok(bad[0].detail.includes('derived'), bad[0].detail);
});

test('a ratio the source writes as 7/12 is not a failure', () => {
  const checks = checkNumbers({ title: 'T', body: '7/12 responded to treatment.', category: 'news' }, packet({ abstract: '7/12 patients responded to treatment.' }));
  assert.deepEqual(failures(checks), []);
});

test('a number that is in the abstract but not in the full text is a defect 7 failure', () => {
  const checks = checkNumbers(
    { title: 'T', body: 'Calprotectin fell by 35 percent in the active arm.', category: 'news' },
    packet({ abstract: ABSTRACT, fullText: 'Results: Calprotectin fell by 34 percent in the active arm.' }),
  );
  const bad = failures(checks);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].defect, 7);
});

test('a number in the abstract is not a defect 7 failure when there is no full text', () => {
  const checks = checkNumbers({ title: 'T', body: 'Calprotectin fell by 35 percent in the active arm.', category: 'news' }, packet({ abstract: ABSTRACT, fullText: null }));
  assert.deepEqual(failures(checks), []);
});

test('61.49 in the body equals 61,49 in the source', () => {
  const checks = checkNumbers({ title: 'T', body: 'The score was 61,49 units.', category: 'news' }, packet({ abstract: 'The score was 61.49 units.' }));
  assert.deepEqual(failures(checks), []);
});

test('61,49 in the body equals 61.49 in the source, the other way round', () => {
  const checks = checkNumbers({ title: 'T', body: 'The score was 61.49 units.', category: 'news' }, packet({ abstract: 'The score was 61,49 units.' }));
  assert.deepEqual(failures(checks), []);
});

test('61.48 in the body is a defect 6 failure when the source has 61.49', () => {
  const checks = checkNumbers({ title: 'T', body: 'The score was 61.48 units.', category: 'news' }, packet({ abstract: 'The score was 61.49 units.' }));
  assert.deepEqual(failures(checks).map(c => [c.id, c.defect]), [['numbers.num', 6]]);
});

test('an HbA1c comparison sign is not an html tag: 93% is still checked when the source lacks it', () => {
  const body = 'HbA1c <7% had a 93% remission rate at week 12 and were aged >65.';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: 'Results: Calprotectin fell by 35 percent in the active arm.' }));
  assert.equal(failures(checks).some(c => c.defect === 6 && c.detail === '93% is not in the source.'), true, JSON.stringify(failures(checks)));
});

test('a real html tag is stripped and the number inside it is checked as plain text', () => {
  const checks = checkNumbers({ title: 'T', body: '<strong>42%</strong> of patients improved.', category: 'news' }, packet({ abstract: 'Calprotectin fell by 35 percent in the active arm.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['42% is not in the source.']);
});

test('a list marker "12." before a sentence is not read as a number', () => {
  const checks = checkNumbers({ title: 'T', body: '12. Treatment was given to the group.', category: 'news' }, packet({ abstract: 'Calprotectin fell by 35 percent in the active arm.' }));
  assert.deepEqual(failures(checks), []);
});

test('the numbers after "Table" and "Figure" are labels, not results', () => {
  const checks = checkNumbers({ title: 'T', body: 'Results are in Table 14 and Figure 12 of the paper.', category: 'news' }, packet({ abstract: 'Calprotectin fell by 35 percent in the active arm.' }));
  assert.deepEqual(failures(checks), []);
});

test('an ISO date and a slash date in the body are not numbers or ratios', () => {
  const checks = checkNumbers({ title: 'T', body: 'The first visit was on 2019-03-12 and the second on 12/05/2023.', category: 'news' }, packet({ abstract: 'Calprotectin fell by 35 percent in the active arm.' }));
  assert.deepEqual(failures(checks), []);
});

test('58 percent in the body equals 58% in the source', () => {
  const checks = checkNumbers({ title: 'T', body: 'Relief was 58 percent.', category: 'news' }, packet({ abstract: 'Relief was 58% of patients.' }));
  assert.deepEqual(failures(checks), []);
});

test('58 % in the body equals 58% in the source', () => {
  const checks = checkNumbers({ title: 'T', body: 'Relief was 58 %.', category: 'news' }, packet({ abstract: 'Relief was 58% of patients.' }));
  assert.deepEqual(failures(checks), []);
});

test('p<0.05 in the source equals p < .05 in the body', () => {
  const checks = checkNumbers({ title: 'T', body: 'The difference was significant (p < .05).', category: 'news' }, packet({ abstract: 'The difference was significant (p<0.05).' }));
  assert.deepEqual(failures(checks), []);
});

test('twelve weeks in the source equals 12 weeks in the body', () => {
  const checks = checkNumbers({ title: 'T', body: 'The trial ran for 12 weeks.', category: 'news' }, packet({ abstract: 'The trial ran for twelve weeks.' }));
  assert.deepEqual(failures(checks), []);
});

test('a number with a micro sign unit is matched by its digits alone', () => {
  const checks = checkNumbers({ title: 'T', body: 'Dose was 500 ' + MICRO + 'g daily.', category: 'news' }, packet({ abstract: 'Dose was 500 mg daily.' }));
  assert.deepEqual(failures(checks), []);
});

test('numbers inside the article reference lines are ignored', () => {
  const body = 'Calprotectin fell by 35 percent in the active arm.\n\n## References\n\nKarlowicz K, Smith J. Journal of Test Medicine. 2024;15(6):1476-1485.';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.deepEqual(failures(checks), []);
});

test('a year in running text is ignored', () => {
  const checks = checkNumbers({ title: 'T', body: 'Calprotectin fell by 35 percent in the active arm. The trial ran in 2019.', category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.deepEqual(failures(checks), []);
});

test('a bare small number in words is not compared', () => {
  const checks = checkNumbers({ title: 'T', body: 'Two groups were compared. Calprotectin fell by 35 percent.', category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.deepEqual(failures(checks), []);
});

test('a text of 300000 digits returns in under 2 seconds', () => {
  const body = '1'.repeat(300000);
  const started = Date.now();
  const checks = checkNumbers({ title: 'T', body, category: 'clinical-reviews' }, packet({ abstract: ABSTRACT }));
  const took = Date.now() - started;
  assert.ok(took < 2000, `took ${took} ms`);
  assert.ok(Array.isArray(checks));
});

test('a text of 300000 whitespace characters returns in under 2 seconds', () => {
  const body = ' '.repeat(300000);
  const started = Date.now();
  const checks = checkNumbers({ title: 'T', body, category: 'clinical-reviews' }, packet({ abstract: ABSTRACT }));
  const took = Date.now() - started;
  assert.ok(took < 2000, `took ${took} ms`);
  assert.equal(checks.find(c => c.id === 'numbers.empty_body').result, 'fail');
});

test('a packet with null fields and a null body does not throw', () => {
  const checks = checkNumbers({ title: null, body: null, category: 'news' }, { kind: 'pubmed', abstract: null, rawText: null, fullText: null });
  assert.deepEqual(ids(checks), ['numbers.no_source']);
  assert.equal(checks[0].result, 'note');
});

test('a packet with empty strings and no article fields does not throw', () => {
  const checks = checkNumbers({}, { abstract: '', rawText: '', fullText: '' });
  assert.deepEqual(ids(checks), ['numbers.no_source']);
});

// ── Cleaning and label rules ────────────────────────────────────────────────

test('a comparison sign is not an html tag: the number after it is still checked', () => {
  const body = 'In patients with HbA1c <7% the response was 93% in those aged >65.';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.ok(failures(checks).some(c => c.detail.startsWith('93%')), JSON.stringify(failures(checks)));
});

test('a real html tag is still removed before the numbers are read', () => {
  const body = '<span class="x">Calprotectin fell by 35 percent in the active arm.</span>';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.deepEqual(failures(checks), []);
});

test('a list marker is not read as a number of its own', () => {
  const body = '12. Calprotectin fell by 35 percent in the active arm.';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.deepEqual(failures(checks), []);
});

test('a number after Table, Figure or Step is a label, not a result', () => {
  const body = 'Calprotectin fell by 35 percent (Table 14, Figure 22, Step 31).';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.deepEqual(failures(checks), []);
});

test('an ISO date and a slash date are not free numbers', () => {
  const body = 'Calprotectin fell by 35 percent. Recruited 2019-03-12 and reviewed 12/05/2023.';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.deepEqual(failures(checks), []);
});

// ── A percentage must be a percentage in the source ─────────────────────────

test('a whole-number percentage fails when the source has that number only as a count', () => {
  const src = packet({ abstract: 'The trial randomised 40 patients with Crohn disease to butyrate or placebo.' });
  const checks = checkNumbers({ title: 'T', body: 'The drug cured 40% of patients with Crohn disease.', category: 'news' }, src);
  const f = failures(checks);
  assert.equal(f.length, 1, JSON.stringify(f));
  assert.equal(f[0].defect, 6);
  assert.ok(f[0].detail.includes('not as a percentage'), f[0].detail);
});

test('a whole-number percentage passes when the source writes it as a percentage, with a sign or the word', () => {
  for (const abstract of ['Remission was reached in 40% of patients.', 'Remission was reached in 40 percent of patients.', 'Remission in 8/20 (40%) patients.']) {
    const checks = checkNumbers({ title: 'T', body: 'Remission was reached in 40% of patients.', category: 'news' }, packet({ abstract }));
    assert.deepEqual(failures(checks), [], abstract);
  }
});

test('a decimal percentage can match a table value that has no percent sign', () => {
  const src = packet({ abstract: 'Muscle mass differed between groups.', fullText: 'Muscle mass 5 Time 51.86 10.70 61.49 5.46 0.01' });
  const checks = checkNumbers({ title: 'T', body: 'Muscle mass was 61.49% in the active group and 51.86% in controls.', category: 'news' }, src);
  assert.deepEqual(failures(checks), []);
});

// ── A tag-shaped span cannot hide numbers ───────────────────────────────────

test('a span that looks like a tag but holds numbers is not removed: its numbers are checked', () => {
  const body = 'In the trial <b 12 patients died and 97% recovered> overall.';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: ABSTRACT }));
  const details = failures(checks).map(c => c.detail).join(' | ');
  assert.ok(details.includes('97%'), details);
  assert.ok(details.includes('12'), details);
});

test('a span with an unknown tag name is not removed', () => {
  const body = 'Overall <zz remission was 97% at the end> of the trial.';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.ok(failures(checks).some(c => c.detail.includes('97%')), JSON.stringify(failures(checks)));
});

// ── A claim inside a reference-shaped line still has its statistics checked ──

test('a percentage, a ratio or a p-value inside a reference-shaped line is checked', () => {
  const src = packet({ abstract: 'The trial enrolled 12 patients.' });
  const lines = ['Smith J. 97 percent of 500 patients had no relapse. Gut 2019;45:12',
    'Smith J. Cures 97 of 100 patients. Gut 2019;45:12', 'Smith J. The effect was clear at p<0.001. Gut 2019;45:12'];
  for (const body of lines) {
    const f = failures(checkNumbers({ title: 'T', body, category: 'news' }, src));
    assert.ok(f.length >= 1 && f.every(c => c.defect === 6), body + ' -> ' + JSON.stringify(f));
  }
});

test('the year, volume and pages of a real reference line are not reported', () => {
  const src = packet({ abstract: 'The trial enrolled 12 patients.' });
  const NL = String.fromCharCode(10);
  const body = ['The trial enrolled 12 patients.', '', '## References', '', 'Smith J, Lee K. A trial of butyrate. Gut. 2019 Jan;45(2):112-118. doi:10.1000/gut.2019.45'].join(NL);
  assert.deepEqual(failures(checkNumbers({ title: 'T', body, category: 'news' }, src)), []);
});

test('a statistic on an identifier line under a Source heading is checked', () => {
  const src = packet({ abstract: 'The trial enrolled 12 patients.' });
  const NL = String.fromCharCode(10);
  const body = ['## Source', '', '97% of patients were cured (PMID 12345678).'].join(NL);
  assert.ok(failures(checkNumbers({ title: 'T', body, category: 'news' }, src)).some(c => c.detail.includes('97%')));
});

// ── A heading that is itself a citation is a reference (lines.js), so its volume and pages are exempt ──

test('a citation heading with a volume and pages the source does not have gives no failure', () => {
  const src = packet({ abstract: 'The trial enrolled 40 patients.' });
  const body = '### Leibovitzh H, Fliss Isakov N, Werner L, Thurm T, Hirsch A, Cohen NA, Maharshak N. Journal of Dietary Supplements. 2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
  assert.deepEqual(failures(checkNumbers({ title: 'T', body, category: 'news' }, src)), []);
});

test('a claim in a heading that also holds a citation shape is number-checked', () => {
  const src = packet({ abstract: 'The trial enrolled 12 patients.' });
  const body = '### Smith J, Lee K showed 97% of 500 patients cured. Gut 2019;45:12-18';
  const details = failures(checkNumbers({ title: 'T', body, category: 'news' }, src)).map(c => c.detail);
  assert.ok(details.includes('97% is not in the source.'), details.join(' | '));
  assert.ok(details.includes('500 is not in the source.'), details.join(' | '));
});

test('a wrong volume in a reference-shaped heading is not number-checked (control: reference lines are exempt)', () => {
  const src = packet({ abstract: 'The trial enrolled 40 patients.' });
  const body = '### Smith J, Lee K. Gut. 2019;99:12-18';
  assert.deepEqual(failures(checkNumbers({ title: 'T', body, category: 'news' }, src)), []);
});

test('a heading that holds a claim and a citation tail is still number-checked (control: no hiding a figure)', () => {
  const src = packet({ abstract: 'The trial enrolled 40 patients.' });
  const body = '### Smith J. Calprotectin fell 412-fold in 3000 patients and 87 died. Gut. 2019;45:12-18';
  const details = failures(checkNumbers({ title: 'T', body, category: 'news' }, src)).map(c => c.detail);
  assert.ok(details.includes('412 is not in the source.'), details.join(' | '));
  assert.ok(details.includes('3000 is not in the source.'), details.join(' | '));
});

test('the same wrong volume in a content sentence is number-checked (control: content is checked)', () => {
  const src = packet({ abstract: 'The trial enrolled 40 patients.' });
  const body = 'The butyrate trial (Gut 2019;99:12-18) helped patients.';
  const details = failures(checkNumbers({ title: 'T', body, category: 'news' }, src)).map(c => c.detail);
  assert.ok(details.includes('99 is not in the source.'), details.join(' | '));
});

// ── One percent sign closes a list of numbers (indexSource) ──

test('a number before a percent sign in a "vs." list is a percentage in the source', () => {
  const src = packet({ abstract: '(80 vs. 16.7%, respectively, p = 0.035)' });
  const body = '80% versus 16.7%';
  assert.deepEqual(failures(checkNumbers({ title: 'T', body, category: 'news' }, src)), []);
});

test('an "and" list does not make the earlier numbers percentages (control: doses, ages and counts)', () => {
  const src = packet({ abstract: 'Doses of 20 and 80% were used.' });
  const body = '20% of patients responded.';
  const details = failures(checkNumbers({ title: 'T', body, category: 'news' }, src)).map(c => c.detail);
  assert.deepEqual(details, ['20%: the source has this number, but not as a percentage.']);
});

test('a comma list does not make the earlier numbers percentages (control)', () => {
  const src = packet({ abstract: 'Ages 18, 25, 30, 40% of cases.' });
  const body = '30% of patients responded.';
  const details = failures(checkNumbers({ title: 'T', body, category: 'news' }, src)).map(c => c.detail);
  assert.deepEqual(details, ['30%: the source has this number, but not as a percentage.']);
});

test('a count in the source is not a percentage: "40 patients" does not cover "40%"', () => {
  const src = packet({ abstract: 'The trial enrolled 40 patients.' });
  const body = '40% of patients improved.';
  const details = failures(checkNumbers({ title: 'T', body, category: 'news' }, src)).map(c => c.detail);
  assert.deepEqual(details, ['40%: the source has this number, but not as a percentage.']);
});

test('a count before a list that ends in a percentage is not a percentage: "80 and 20 patients; 16.7%" does not cover "80%"', () => {
  const src = packet({ abstract: 'The trial had 80 and 20 patients; 16.7% responded.' });
  const body = '80% responded to treatment.';
  const details = failures(checkNumbers({ title: 'T', body, category: 'news' }, src)).map(c => c.detail);
  assert.deepEqual(details, ['80%: the source has this number, but not as a percentage.']);
});

// ── a journal reference is not article content (volume, issue and pages are not results) ──
const NLN = String.fromCharCode(10);
const REFAUTH = 'Leibovitzh H, Fliss Isakov N, Werner L, Thurm T, Hirsch A, Cohen NA, Maharshak N.';
const REF_LINE = REFAUTH + ' Journal of Dietary Supplements. 2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
const numFails = body => failures(checkNumbers({ body, category: 'clinical-reviews' }, packet({ abstract: 'Results: 40 patients took part for 12 weeks.' })));

test('the exact reference line gives no number failure', () => {
  assert.deepEqual(numFails('Calprotectin fell in 40 patients.' + NLN + NLN + REF_LINE), []);
});

test('a reference without a doi, and one with other authors and journal, give no number failure', () => {
  const noDoi = REFAUTH + ' Journal of Dietary Supplements. 2025;22(4):511-524.';
  const other = 'Smith J, Lee K, Brown M. Gut Microbes. 2021;13(1):1900-1915. doi:10.1080/19490976.2021.1234567';
  for (const r of [noDoi, other]) assert.deepEqual(numFails('Calprotectin fell in 40 patients.' + NLN + NLN + r), [], r);
});

test('the same reference wrapped onto two or three lines gives no number failure', () => {
  const two = REFAUTH + ' Journal of Dietary Supplements.' + NLN + '2025;22(4):511-524. doi:10.1080/19390211.2025.2498127';
  const three = REFAUTH + NLN + 'Journal of Dietary Supplements. 2025;22(4):511-524.' + NLN + 'doi:10.1080/19390211.2025.2498127';
  for (const r of [two, three]) assert.deepEqual(numFails('Calprotectin fell in 40 patients.' + NLN + NLN + r), [], r);
});

test('CONTROL: a content sentence with a number that is not in the source still fails', () => {
  const f = numFails('Calprotectin fell in 77 patients.' + NLN + NLN + REF_LINE);
  assert.equal(f.length, 1);
  assert.match(f[0].detail, /^77 is not in the source/);
});

test('CONTROL: "The trial ran 12 weeks (n=40) and 97% improved." stays content, so 97% fails', () => {
  const f = numFails('The trial ran 12 weeks (n=40) and 97% improved.' + NLN + NLN + REF_LINE);
  assert.deepEqual(f.map(c => c.detail.split(' ')[0]), ['97%']);
});

test('CONTROL: a wrapped pair that is not a citation is still number-checked', () => {
  const f = numFails(REFAUTH + ' Journal of Dietary Supplements.' + NLN + 'Calprotectin fell in 77 patients.');
  assert.deepEqual(f.map(c => c.detail.split(' ')[0]), ['77']);
});

test('a citation written as one markdown link, or with an accessed date, gives no number failure', () => {
  const link = '[' + REFAUTH + ' Journal of Dietary Supplements. 2025;22(4):511-524.](https://doi.org/10.1080/19390211.2025.2498127)';
  const accessed = REF_LINE + ' (accessed 3 May 2025)';
  for (const r of [link, accessed]) assert.deepEqual(numFails('Calprotectin fell in 40 patients.' + NLN + NLN + r), [], r);
});

test('CONTROL: a sentence that is a markdown link still fails when its number is not in the source', () => {
  const f = numFails('[Calprotectin fell in 77 patients](https://example.org/x)' + NLN + NLN + REF_LINE);
  assert.deepEqual(f.map(c => c.detail.split(' ')[0]), ['77']);
});

// ── defect 4: the citation numbers are not results ──────────────────────────
const REVIEW_ABS = 'Sodium butyrate is a short-chain fatty acid with anti-inflammatory effects. This review summarises its role in inflammatory bowel disease. No numerical outcome data are reported.';
const REVIEW_BODY = 'This narrative review describes sodium butyrate in inflammatory bowel disease. The abstract reports no numerical outcome data, so none are given here.';
const reviewArticle = { title: 'T', body: REVIEW_BODY, category: 'clinical-reviews' };
const emptyBody = checks => checks.find(c => c.id === 'numbers.empty_body');
const failsWith = (body, abstract) => failures(checkNumbers({ title: 'T', body, category: 'clinical-reviews' }, packet({ abstract })));

test('a review whose abstract has no figures is not a defect 4 failure when only the citation line has numbers', () => {
  const variants = [
    { abstract: REVIEW_ABS, rawText: 'Y. 2025;21(1):29-37. PMID: 42005939' + NLN + REVIEW_ABS },
    { abstract: 'Y 2025;21(1):29-37. ' + REVIEW_ABS, rawText: null },
    { abstract: REVIEW_ABS, rawText: null, fullText: 'Y 2025;21(1):29-37' },
    { abstract: REVIEW_ABS, rawText: ['Title: X', 'Journal: Y', 'Year: 2025', 'Volume: 21', 'Issue: 1', 'Pages: 29-37', 'PMID: 42005939', '', REVIEW_ABS].join(NLN) },
  ];
  variants.forEach((p, i) => assert.equal(emptyBody(checkNumbers(reviewArticle, packet(p))).result, 'pass', 'variant ' + i));
});

test('CONTROL: a trial abstract with figures still fails defect 4 when the article has none, citation line or not', () => {
  const abs = 'Calprotectin fell by 35 percent in 120 patients (p = 0.01).';
  for (const p of [{ abstract: abs }, { abstract: 'Y 2025;21(1):29-37. ' + abs }]) {
    const e = emptyBody(checkNumbers(reviewArticle, packet(p)));
    assert.equal(e.result, 'fail');
    assert.equal(e.defect, 4);
  }
});

test('a citation field label does not hide figures that follow on the same line', () => {
  const lines = [
    'Title: Trial of X. Abstract: 120 patients were randomised to 40 mg.',
    'Year: 2025; 120 patients were randomised.',
  ];
  for (const rawText of lines) {
    const e = emptyBody(checkNumbers(reviewArticle, packet({ abstract: '', rawText })));
    assert.equal(e.result, 'fail', rawText);
    assert.equal(e.defect, 4);
  }
});

test('CONTROL: a bare citation field line still hides its numbers', () => {
  for (const rawText of ['Volume: 21', 'Pages: 29-37', 'Year: 2025; 21(1)', 'Title: A review of butyrate in IBD']) {
    assert.equal(emptyBody(checkNumbers(reviewArticle, packet({ abstract: REVIEW_ABS, rawText: rawText + NLN + REVIEW_ABS }))).result, 'pass', rawText);
  }
});

test('a sample size written n=8 counts as a result number in the source', () => {
  for (const abstract of ['Pilot study, n=8; mean change 3 points.', 'Pilot study (N = 6).']) {
    const e = emptyBody(checkNumbers(reviewArticle, packet({ abstract })));
    assert.equal(e.result, 'fail', abstract);
    assert.equal(e.defect, 4);
  }
});

test('CONTROL: "n" without a sample size and a bare single digit still do not count', () => {
  for (const abstract of ['This review covers three studies in 2 sections.', 'Run n times, then stop.']) {
    assert.equal(emptyBody(checkNumbers(reviewArticle, packet({ abstract }))).result, 'pass', abstract);
  }
});

// ── defect 6: number words with hundred and thousand ────────────────────────
test('number words with hundred and thousand equal their digits in the source', () => {
  const cases = [
    ['400 mL of coconut water was given.', 'Four hundred mL of coconut water was given.'],
    ['250 patients took part.', 'Two hundred and fifty patients took part.'],
    ['125 patients took part.', 'One hundred twenty-five patients took part.'],
    ['2000 patients took part.', 'Two thousand patients took part.'],
  ];
  for (const [body, abstract] of cases) assert.deepEqual(failsWith(body, abstract), [], body);
});

test('CONTROL: a hundred compound does not make a wrong number pass', () => {
  const f = failsWith('450 mL of coconut water was given.', 'Four hundred mL of coconut water was given.');
  assert.deepEqual(f.map(c => c.detail.split(' ')[0]), ['450']);
});

test('a text of 100000 repeated number words returns in under 2 seconds', () => {
  const t0 = Date.now();
  checkNumbers({ title: 'T', body: 'x', category: 'news' }, packet({ abstract: 'four hundred and fifty '.repeat(25000) }));
  assert.ok(Date.now() - t0 < 2000);
});

// ── trial registry ids are identifiers ──────────────────────────────────────
test('a trial registry id in the article is not judged as a ratio or a number', () => {
  for (const id of ['CTRI/2019/03/01827', 'EudraCT 2015-001234-56', 'NCT 01234567', 'NCT01234567', 'ChiCTR-IOR-17012345']) {
    assert.deepEqual(failsWith('Patients improved by 30 percent. The trial was registered (' + id + ').', 'Patients improved by 30 percent.'), [], id);
  }
});

test('CONTROL: a number beside a registry id is still checked', () => {
  const f = failsWith('The trial (CTRI/2019/03/01827) enrolled 77 patients.', 'Patients improved by 30 percent.');
  assert.deepEqual(f.map(c => c.detail.split(' ')[0]), ['77']);
});

// ── defect 4: where the source figures sit, and which tokens count as results ──
const NLX = String.fromCharCode(10);
const NOT_A_RESULT_ABS = 'Pages: 29-37' + NLX + 'Volume: 21' + NLX + 'No numerical outcome data are reported.';

test('a review fails defect 4 when the only source figures are in the full text', () => {
  const checks = checkNumbers(reviewArticle, packet({ abstract: REVIEW_ABS, fullText: 'Calprotectin fell by 35 percent in 120 patients.' }));
  assert.equal(emptyBody(checks).result, 'fail');
  assert.equal(emptyBody(checks).defect, 4);
});

test('a review fails defect 4 when the only source figures are in the raw text', () => {
  const checks = checkNumbers(reviewArticle, packet({ abstract: REVIEW_ABS, rawText: 'Calprotectin fell by 35 percent in 120 patients.' }));
  assert.equal(emptyBody(checks).result, 'fail');
  assert.equal(emptyBody(checks).defect, 4);
});

test('a result on the same line as a journal locator still counts toward defect 4', () => {
  const checks = checkNumbers(reviewArticle, packet({ abstract: 'Gut. 2025;21(1):29-37 reported 35 percent of patients.' }));
  assert.equal(emptyBody(checks).result, 'fail');
  assert.equal(emptyBody(checks).defect, 4);
});

test('"12(3)" with no colon after it is a result, not a locator, so it counts toward defect 4', () => {
  const checks = checkNumbers(reviewArticle, packet({ abstract: '12(3) patients were enrolled.' }));
  assert.equal(emptyBody(checks).result, 'fail');
});

test('a ratio written 3:1 is not a result, so a review with only that ratio passes defect 4', () => {
  const checks = checkNumbers(reviewArticle, packet({ abstract: 'The ratio of 3:1 was seen in the study.' }));
  assert.equal(emptyBody(checks).result, 'pass');
});

test('Pages and Volume lines in the abstract do not count toward defect 4', () => {
  const checks = checkNumbers(reviewArticle, packet({ abstract: NOT_A_RESULT_ABS }));
  assert.equal(emptyBody(checks).result, 'pass');
});

test('numbers that appear only in the reference lines of a review do not count as article numbers for defect 4', () => {
  const body = 'This review has no figures.' + NLX + NLX + 'Smith J, Lee K. Gut. 2019;45(2):112-118.';
  const checks = checkNumbers({ title: 'T', body, category: 'clinical-reviews' }, packet({ abstract: 'Calprotectin fell by 35 percent in 120 patients.' }));
  assert.equal(emptyBody(checks).result, 'fail');
});

test('a review whose body writes its numbers as words is not judged to have no number', { todo: 'known bug: words-only numbers are not tokens, so defect 4 fails (see report)' }, () => {
  const body = 'Twelve patients received butyrate for twelve weeks.';
  const checks = checkNumbers({ title: 'T', body, category: 'clinical-reviews' }, packet({ abstract: 'Calprotectin fell by 35 percent in 120 patients.' }));
  assert.equal(emptyBody(checks).result, 'pass');
});

test('a review with no body at all fails defect 4 when the source has figures', () => {
  const checks = checkNumbers({ title: 'T', category: 'clinical-reviews' }, packet({ abstract: 'Calprotectin fell by 35 percent in 120 patients.' }));
  assert.equal(emptyBody(checks).result, 'fail');
  assert.equal(emptyBody(checks).defect, 4);
});

// ── number words: hundred, and, sums and long runs ──────────────────────────

test('"a hundred" on its own is 100 in the source', () => {
  const checks = checkNumbers({ title: 'T', body: '100 patients took part.', category: 'news' }, packet({ abstract: 'A hundred patients took part.' }));
  assert.deepEqual(failures(checks), []);
});

test('"one hundred and five" is 105 in the source', () => {
  const checks = checkNumbers({ title: 'T', body: '105 patients took part.', category: 'news' }, packet({ abstract: 'One hundred and five patients took part.' }));
  assert.deepEqual(failures(checks), []);
});

test('the sum of two spelled numbers is not a source number: 27 from "twelve and fifteen" fails', () => {
  const checks = checkNumbers({ title: 'T', body: '27 patients took part.', category: 'news' }, packet({ abstract: 'Twelve and fifteen patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['27 is not in the source.']);
});

test('a text of 30 long lines of "twenty-" compounds returns in under 2 seconds', () => {
  const line = 'twenty-'.repeat(2800);
  const started = Date.now();
  checkNumbers({ title: 'T', body: 'x', category: 'news' }, packet({ abstract: (line + NLX).repeat(30) }));
  assert.ok(Date.now() - started < 2000);
});

// ── trial registry ids beside result numbers ───────────────────────────────

test('a result number beside a trial id is still checked: 95 is flagged when the source lacks it', () => {
  const checks = checkNumbers({ title: 'T', body: 'The trial (CTRI/2019/03/01827) enrolled 95 patients.', category: 'news' }, packet({ abstract: 'Patients improved by 30 percent.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['95 is not in the source.']);
});

test('a result number beside a trial id is not flagged when the source has it', () => {
  const checks = checkNumbers({ title: 'T', body: 'The trial (CTRI/2019/03/01827) enrolled 95 patients.', category: 'news' }, packet({ abstract: 'Enrolment was 95 patients.' }));
  assert.deepEqual(failures(checks), []);
});

test('a fabricated number in the same sentence as a spaced NCT id is flagged, and the id is not', () => {
  const checks = checkNumbers({ title: 'T', body: 'Registered as NCT 01234567; 77 patients were enrolled.', category: 'news' }, packet({ abstract: 'Patients improved by 30 percent.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['77 is not in the source.']);
});

// ── one check per number per sentence ──────────────────────────────────────

test('the same wrong number twice in one sentence is reported once', () => {
  const checks = checkNumbers({ title: 'T', body: 'Calprotectin fell 58 percent and then 58 percent again.', category: 'news' }, packet({ abstract: 'Relief was 35 percent.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['58 percent is not in the source.']);
});

test('the same wrong number in two sentences is reported twice', () => {
  const checks = checkNumbers({ title: 'T', body: 'Calprotectin fell 58 percent. Then it rose 58 percent again.', category: 'news' }, packet({ abstract: 'Relief was 35 percent.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['58 percent is not in the source.', '58 percent is not in the source.']);
});

// ── boundaries: small numbers, years, zero denominators ────────────────────

test('a bare 9 is not compared but a bare 10 is', () => {
  const checks = checkNumbers({ title: 'T', body: 'The trial had 9 groups and 10 groups.', category: 'news' }, packet({ abstract: 'Relief was 35 percent.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['10 is not in the source.']);
});

test('2100 with no unit is a year and is not compared', () => {
  const checks = checkNumbers({ title: 'T', body: 'The trial ended in 2100.', category: 'news' }, packet({ abstract: 'Relief was 35 percent.' }));
  assert.deepEqual(failures(checks), []);
});

test('2101 with no unit is above the year range and is compared', () => {
  const checks = checkNumbers({ title: 'T', body: 'The trial ended in 2101.', category: 'news' }, packet({ abstract: 'The trial ended in 2019.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['2101 is not in the source.']);
});

test('a number in the year range followed by a unit is a count, not a year', () => {
  const checks = checkNumbers({ title: 'T', body: '1900 patients were enrolled.', category: 'news' }, packet({ abstract: 'Relief was 35 percent.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['1900 is not in the source.']);
});

test('a ratio with a zero denominator is not read as a ratio', () => {
  const checks = checkNumbers({ title: 'T', body: 'The ratio was 7/0 in the group.', category: 'news' }, packet({ abstract: 'The ratio was 7 in the group.' }));
  assert.deepEqual(failures(checks), []);
});

// ── text that is not plain ASCII ───────────────────────────────────────────

test('emoji around a number do not stop it being checked', () => {
  const EMOJI_SMILE = String.fromCodePoint(0x1F642);
  const EMOJI_CHART = String.fromCodePoint(0x1F4C8);
  const body = 'Relief ' + EMOJI_SMILE + ' was 58 percent ' + EMOJI_CHART + ' overall.';
  const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract: 'Relief was 35 percent.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['58 percent is not in the source.']);
});

// ── state and the pass line ────────────────────────────────────────────────

test('checkNumbers does not change the article or the packet it is given', () => {
  const article = { title: 'T', body: 'Calprotectin fell by 58 percent in 120 patients.', category: 'clinical-reviews' };
  const src = packet({ abstract: ABSTRACT, fullText: 'Results: Calprotectin fell by 34 percent.' });
  const before = JSON.stringify([article, src]);
  checkNumbers(article, src);
  assert.equal(JSON.stringify([article, src]), before);
});

test('no in_source pass is emitted when a number fails', () => {
  const checks = checkNumbers({ title: 'T', body: 'Calprotectin fell by 58 percent.', category: 'news' }, packet({ abstract: ABSTRACT }));
  assert.equal(checks.find(c => c.id === 'numbers.in_source'), undefined);
});

// ── compound number words: edges that must not over-read or under-read ──────
test('CONTROL: "thousands of" is not a number, so 1000 in the article is not in the source', () => {
  const checks = checkNumbers({ title: 'T', body: '1000 patients took part.', category: 'news' }, packet({ abstract: 'Thousands of patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['1000 is not in the source.']);
});

test('CONTROL: "two hundred and fifty" is 250, so 200 in the article is not in the source', () => {
  const checks = checkNumbers({ title: 'T', body: '200 patients took part.', category: 'news' }, packet({ abstract: 'Two hundred and fifty patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['200 is not in the source.']);
});

test('CONTROL: "one hundred and five" is 105, so 100 in the article is not in the source', () => {
  const checks = checkNumbers({ title: 'T', body: '100 patients took part.', category: 'news' }, packet({ abstract: 'One hundred and five patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['100 is not in the source.']);
});

test('CONTROL: "one thousand two hundred" is 1200, so 1100 in the article is not in the source', () => {
  const checks = checkNumbers({ title: 'T', body: '1100 patients took part.', category: 'news' }, packet({ abstract: 'One thousand two hundred patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['1100 is not in the source.']);
});

test('CONTROL: "two thousand and twenty-four" is 2024, so 2025 in the article is not in the source', () => {
  const checks = checkNumbers({ title: 'T', body: '2025 patients took part.', category: 'news' }, packet({ abstract: 'Two thousand and twenty-four patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['2025 is not in the source.']);
});

// A bare "hundred" or "thousand" needs a number word or "a"/"an" before it to give a value.
test('"several hundred" or "a few hundred" in the source does not make 100 a source number', () => {
  for (const abstract of ['Several hundred patients took part.', 'A few hundred patients took part.', 'Hundred patients took part.']) {
    const checks = checkNumbers({ title: 'T', body: '100 patients took part.', category: 'news' }, packet({ abstract }));
    assert.deepEqual(failures(checks).map(c => c.detail), ['100 is not in the source.'], abstract);
  }
});

test('"a hundred" and "an" before a thousand still give 100 and 1000', () => {
  for (const [body, abstract] of [['100 patients took part.', 'A hundred patients took part.'], ['1000 patients took part.', 'About a thousand patients took part.']]) {
    const checks = checkNumbers({ title: 'T', body, category: 'news' }, packet({ abstract }));
    assert.deepEqual(failures(checks), [], abstract);
  }
});

test('"several thousand" in the source does not make 1000 a source number', () => {
  const checks = checkNumbers({ title: 'T', body: '1000 patients took part.', category: 'news' }, packet({ abstract: 'Several thousand patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['1000 is not in the source.']);
});

test('known bug: "nine hundred ninety-nine" in the source does not make 99 a source number', { todo: 'known bug: the words of a compound run keep their own values, so "ninety-nine" inside "nine hundred ninety-nine" gives 99, which the source does not state' }, () => {
  const checks = checkNumbers({ title: 'T', body: '99 patients took part.', category: 'news' }, packet({ abstract: 'Nine hundred ninety-nine patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['99 is not in the source.']);
});

test('known bug: "one hundred twenty-five" in the source does not make 25 a source number', { todo: 'known bug: same cause as the 99 case: "twenty-five" inside "one hundred twenty-five" gives 25, so a dropped hundred passes' }, () => {
  const checks = checkNumbers({ title: 'T', body: '25 patients took part.', category: 'news' }, packet({ abstract: 'One hundred twenty-five patients took part.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['25 is not in the source.']);
});

// ── registry ids: the mask must not hide a result in the same sentence ──────
test('CONTROL: a fabricated percentage in the same sentence as an EudraCT id is still flagged', () => {
  const checks = checkNumbers({ title: 'T', body: 'Trial EudraCT 2004-123456-12 found 96% improvement.', category: 'news' }, packet({ abstract: 'The trial reported 95 per cent improvement.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['96% is not in the source.']);
});

test('CONTROL: a result written before an NCT id in the same sentence is still checked', () => {
  const checks = checkNumbers({ title: 'T', body: '95% of patients (NCT01234567) improved.', category: 'news' }, packet({ abstract: 'Forty patients improved.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['95% is not in the source.']);
});

test('known bug: a count joined to a ChiCTR id by a hyphen is still checked', { todo: 'known bug: the ChiCTR pattern is greedy over hyphens, so "-45" after the id is masked with it and the count is never judged' }, () => {
  const checks = checkNumbers({ title: 'T', body: 'ChiCTR2000012345-45 patients were enrolled.', category: 'news' }, packet({ abstract: 'Forty patients were enrolled.' }));
  assert.deepEqual(failures(checks).map(c => c.detail), ['45 is not in the source.']);
});
