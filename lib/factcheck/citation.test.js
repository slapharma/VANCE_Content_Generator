import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCitation } from './citation.js';

// Accented letters are built from code points, so this file holds no escapes or invisible characters.
const A_ACUTE = String.fromCharCode(0xe1);

const DOI = '10.1234/test.2024.001';
const CITATION = [
  'Title: Calprotectin in a trial',
  'Authors: Karlowicz K, Smith J, Lee A',
  'Journal: Journal of Test Medicine',
  'Year: 2024',
  'Volume: 15',
  'Issue: 6',
  'Pages: 1476-1485',
  'PMID: 98765',
  'DOI: ' + DOI,
].join('\n');

const PACKET = { kind: 'pubmed', citation: CITATION, pmid: '98765', doi: DOI, year: 2024, abstract: null, rawText: null, fullText: null };

const REFERENCE = 'Karlowicz K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';

function bodyWithReference(reference) {
  return 'Calprotectin fell in the trial.\n\n## References\n\n' + reference;
}

function failures(checks) {
  return checks.filter(c => c.result === 'fail');
}

test('a body that cites the source paper has no failed check', () => {
  const checks = checkCitation({ title: 'T', body: bodyWithReference(REFERENCE) }, PACKET);
  assert.deepEqual(failures(checks), []);
});

test('a reference with the full journal name including "of" passes the journal check', () => {
  const checks = checkCitation({ title: 'T', body: bodyWithReference(REFERENCE) }, PACKET);
  const journal = checks.find(c => c.id === 'citation.journal_year');
  assert.equal(journal.result, 'pass');
});

test('a different first author, journal and year is a defect 1 failure', () => {
  const body = bodyWithReference('Okafor B, Diaz R. Other study. Gut Reports. 2019;3(2):45-50.');
  const checks = checkCitation({ title: 'T', body }, PACKET);
  const bad = failures(checks);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].id, 'citation.author');
  assert.equal(bad[0].defect, 1);
});

test('a DOI in the body that differs from the source DOI is a defect 1 failure', () => {
  const body = 'The paper is at doi: 10.1234/other.2021.777 for readers.\n\n' + bodyWithReference(REFERENCE);
  const checks = checkCitation({ title: 'T', body }, PACKET);
  const doi = checks.find(c => c.id === 'citation.doi');
  assert.equal(doi.result, 'fail');
  assert.equal(doi.defect, 1);
  assert.ok(doi.detail.includes('10.1234/other.2021.777'), doi.detail);
});

test('a PMID in a PubMed link that differs from the source PMID is a defect 1 failure', () => {
  const body = 'See https://pubmed.ncbi.nlm.nih.gov/11111111/ for the paper.\n\n' + bodyWithReference(REFERENCE);
  const checks = checkCitation({ title: 'T', body }, PACKET);
  const pmid = checks.find(c => c.id === 'citation.pmid');
  assert.equal(pmid.result, 'fail');
  assert.equal(pmid.defect, 1);
});

test('a DOI in a different case with a trailing full stop is the same DOI', () => {
  const body = 'Source: doi: 10.1234/TEST.2024.001.\n\n' + bodyWithReference(REFERENCE);
  const checks = checkCitation({ title: 'T', body }, PACKET);
  assert.equal(checks.some(c => c.id === 'citation.doi' && c.result === 'fail'), false);
});

test('a DOI followed by a trailing comma is the same DOI', () => {
  const body = 'Source: doi: 10.1234/test.2024.001, as listed.\n\n' + bodyWithReference(REFERENCE);
  const checks = checkCitation({ title: 'T', body }, PACKET);
  assert.equal(checks.some(c => c.id === 'citation.doi' && c.result === 'fail'), false);
});

test('an author surname with an accent matches the same name written without it', () => {
  const packet = { ...PACKET, citation: 'Authors: M' + A_ACUTE + 'lkov' + A_ACUTE + ' J, Lee A\nYear: 2024' };
  const body = bodyWithReference('Malkova J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6).');
  const checks = checkCitation({ title: 'T', body }, packet);
  assert.equal(checks.some(c => c.id === 'citation.author' && c.result === 'fail'), false);
});

test('"et al." after the first author still names that author', () => {
  const body = bodyWithReference('Karlowicz et al. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6).');
  const checks = checkCitation({ title: 'T', body }, PACKET);
  assert.equal(checks.some(c => c.id === 'citation.author' && c.result === 'fail'), false);
});

test('a text packet gives one note and no failed check', () => {
  const checks = checkCitation({ title: 'T', body: bodyWithReference(REFERENCE) }, { kind: 'text', citation: CITATION });
  assert.equal(checks.length, 1);
  assert.equal(checks[0].id, 'citation.not_applicable');
  assert.equal(checks[0].result, 'note');
  assert.equal(checks[0].defect, null);
});

test('a manual packet gives one note and no failed check', () => {
  const checks = checkCitation({ title: 'T', body: bodyWithReference(REFERENCE) }, { kind: 'manual', citation: CITATION });
  assert.deepEqual(checks.map(c => c.id), ['citation.not_applicable']);
});

test('a missing packet gives one note and does not throw', () => {
  const checks = checkCitation({ title: 'T', body: bodyWithReference(REFERENCE) }, null);
  assert.deepEqual(checks.map(c => c.id), ['citation.not_applicable']);
});

test('a packet with no citation lines does not throw and fails nothing', () => {
  const packet = { kind: 'pubmed', citation: null, pmid: null, doi: null, year: null };
  const checks = checkCitation({ title: 'T', body: bodyWithReference(REFERENCE) }, packet);
  assert.deepEqual(failures(checks), []);
});

test('an empty body gives a reference note, flags that nothing was compared, and does not throw', () => {
  const checks = checkCitation({ title: 'T', body: '' }, PACKET);
  assert.deepEqual(checks.map(c => c.id), ['citation.reference', 'citation.not_compared']);
  assert.equal(checks[0].result, 'note');
});

test('a missing body does not throw', () => {
  const checks = checkCitation({ title: 'T', body: null }, PACKET);
  assert.deepEqual(checks.map(c => c.id), ['citation.reference', 'citation.not_compared']);
});

test('a reference with a matching DOI and no reference line still counts as compared', () => {
  const checks = checkCitation({ title: 'T', body: 'See doi: ' + DOI + ' for the paper.' }, PACKET);
  assert.equal(checks.some(c => c.id === 'citation.not_compared'), false);
});

test('a journal name with an apostrophe matches its abbreviation without one', () => {
  const packet = { ...PACKET, citation: CITATION.replace('Journal of Test Medicine', "Journal of Crohn's & Colitis") };
  const body = bodyWithReference('Karlowicz K, Smith J. Calprotectin in a trial. J Crohns Colitis. 2024;15(6):1476-1485.');
  const j = checkCitation({ title: 'T', body }, packet).find(c => c.id === 'citation.journal_year');
  assert.equal(j.result, 'pass');
});

test('same first author, a different journal and a different volume is a defect 1 failure', () => {
  const body = bodyWithReference('Karlowicz K, Smith J. Another paper. Gut Reports. 2024;99(6):10-20.');
  const j = checkCitation({ title: 'T', body }, PACKET).find(c => c.id === 'citation.journal_year');
  assert.equal(j.result, 'fail');
  assert.equal(j.defect, 1);
});

test('a curly apostrophe in the source journal name matches its abbreviation without one', () => {
  const packet = { ...PACKET, citation: CITATION.replace('Journal of Test Medicine', 'Journal of Crohn' + String.fromCharCode(0x2019) + 's & Colitis') };
  const body = bodyWithReference('Karlowicz K, Smith J. Calprotectin in a trial. J Crohns Colitis. 2024;15(6):1476-1485.');
  const j = checkCitation({ title: 'T', body }, packet).find(c => c.id === 'citation.journal_year');
  assert.equal(j.result, 'pass');
});

test('the same first author with a different journal, a different year and a different volume is a defect 1 failure', () => {
  const body = bodyWithReference('Karlowicz K, Smith J. Another paper. Gut Reports. 2019;99(6):10-20.');
  const checks = checkCitation({ title: 'T', body }, PACKET);
  const j = checks.find(c => c.id === 'citation.journal_year');
  assert.equal(j.result, 'fail');
  assert.equal(j.defect, 1);
  assert.match(j.detail, /2019;99/);
});

test('an MDPI style reference with the source year, volume and journal passes the journal check', () => {
  const packet = { ...PACKET, year: 2023, citation: CITATION.replace('Journal of Test Medicine', 'Nutrients').replace('Year: 2024', 'Year: 2023') };
  const body = bodyWithReference('Karlowicz, K.; Smith, J. Calprotectin in a trial. Nutrients 2023, 15, 1476.');
  const j = checkCitation({ title: 'T', body }, packet).find(c => c.id === 'citation.journal_year');
  assert.equal(j.result, 'pass');
});

test('an article with no reference line and no DOI or PMID gets the not_compared flag, and no failed check', () => {
  const checks = checkCitation({ title: 'T', body: 'Calprotectin fell in the trial.' }, PACKET);
  assert.equal(checks.some(c => c.id === 'citation.not_compared'), true);
  assert.deepEqual(failures(checks), []);
});

test('an MDPI style reference is read for its year and volume', () => {
  const packet = { ...PACKET, citation: CITATION.replace('Journal of Test Medicine', 'Nutrients').replace('Volume: 15', 'Volume: 15') };
  const body = bodyWithReference('Karlowicz, K.; Smith, J. Calprotectin in a trial. Nutrients 2023, 15, 1476.');
  const j = checkCitation({ title: 'T', body }, packet).find(c => c.id === 'citation.journal_year');
  assert.equal(j.result, 'note');
  assert.ok(j.detail.includes('year'), j.detail);
});

test('a prose line with a year, a semicolon and a count is not a reference line', () => {
  const checks = checkCitation({ title: 'T', body: 'Recruitment ran in 2019; 45 patients joined.' }, PACKET);
  assert.equal(checks.some(c => c.id === 'citation.reference'), true);
});
