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
