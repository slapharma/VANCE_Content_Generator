// The Pipeline archive helpers in index.html: which items the board shows, and the sentence after
// an archive or restore. index.html has no module exports, so this test cuts the pure block out of
// the page between the two PIPELINE-ARCHIVE markers and runs it. The block must use no other page
// global. If it does, the load below throws a ReferenceError.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');

const BEGIN = '// PIPELINE-ARCHIVE-BEGIN';
const END = '// PIPELINE-ARCHIVE-END';

function loadHelpers() {
  const a = html.indexOf(BEGIN);
  const b = html.indexOf(END);
  assert.ok(a >= 0 && b > a, 'PIPELINE-ARCHIVE markers not found in index.html');
  const block = html.slice(a, b);
  return new Function(`${block}
    return { pipelineBoardItems, archiveResultText };`)();
}

const H = loadHelpers();

const COLUMNS = ['draft', 'in_review', 'approved', 'scheduled', 'published'];

const LIVE = { id: 'live', status: 'published', category: 'ibd-living' };
const ARCHIVED = { id: 'old', status: 'published', category: 'ibd-living', archived: true };
const DRAFT = { id: 'draft', status: 'draft', category: 'ibd-living' };
const OTHER_CAT = { id: 'other', status: 'published', category: 'infographics' };
const OTHER_CAT_ARCHIVED = { id: 'other-old', status: 'published', category: 'infographics', archived: true };
const TRASHED = { id: 'gone', status: 'trash', category: 'ibd-living' };
const ITEMS = [LIVE, ARCHIVED, DRAFT, OTHER_CAT, OTHER_CAT_ARCHIVED, TRASHED];

// ── pipelineBoardItems ──────────────────────────────────────────────────────

test('with the archived switch off, the board shows only items that are not archived', () => {
  const r = H.pipelineBoardItems(ITEMS, 'all', false, COLUMNS);
  assert.deepEqual(r.shown.map(i => i.id), ['live', 'draft', 'other']);
});

test('with the archived switch on, the board also shows the archived items', () => {
  const r = H.pipelineBoardItems(ITEMS, 'all', true, COLUMNS);
  assert.deepEqual(r.shown.map(i => i.id), ['live', 'old', 'draft', 'other', 'other-old']);
});

test('the category filter limits the board to that category', () => {
  const r = H.pipelineBoardItems(ITEMS, 'ibd-living', true, COLUMNS);
  assert.deepEqual(r.shown.map(i => i.id), ['live', 'old', 'draft']);
});

test('archivedCount counts the archived items in the chosen category only', () => {
  assert.equal(H.pipelineBoardItems(ITEMS, 'ibd-living', false, COLUMNS).archivedCount, 1);
  assert.equal(H.pipelineBoardItems(ITEMS, 'all', false, COLUMNS).archivedCount, 2);
});

test('a draft that still carries the flag stays on the board and is not counted as archived', () => {
  const flagged = { id: 'fd', status: 'draft', category: 'ibd-living', archived: true };
  const r = H.pipelineBoardItems([flagged], 'all', false, COLUMNS);
  assert.deepEqual(r.shown.map(i => i.id), ['fd']);
  assert.equal(r.archivedCount, 0);
});

test('archivedCount does not count a trashed item that carries the flag', () => {
  const trashedFlagged = { id: 'tf', status: 'trash', category: 'ibd-living', archived: true };
  assert.equal(H.pipelineBoardItems([trashedFlagged], 'all', true, COLUMNS).archivedCount, 0);
});

test('published holds only the live published items: no archived ones, even when the switch shows them', () => {
  const r = H.pipelineBoardItems(ITEMS, 'all', true, COLUMNS);
  assert.deepEqual(r.published.map(i => i.id), ['live', 'other']);
});

test('published respects the category filter', () => {
  const r = H.pipelineBoardItems(ITEMS, 'infographics', false, COLUMNS);
  assert.deepEqual(r.published.map(i => i.id), ['other']);
});

test('an item whose status is not a board column is left off the board', () => {
  const r = H.pipelineBoardItems(ITEMS, 'all', true, COLUMNS);
  assert.equal(r.shown.some(i => i.id === 'gone'), false);
});

test('an empty list gives empty results and a zero count', () => {
  const r = H.pipelineBoardItems([], 'all', true, COLUMNS);
  assert.deepEqual(r, { shown: [], archivedCount: 0, published: [] });
});

// ── archiveResultText ───────────────────────────────────────────────────────

test('one post archived is said in the singular', () => {
  assert.equal(H.archiveResultText({ archived: true, changed: ['a'], unchanged: [], skipped: [], missing: [], failed: [] }),
    '1 post archived');
});

test('several posts archived is said in the plural', () => {
  assert.equal(H.archiveResultText({ archived: true, changed: ['a', 'b'], unchanged: [], skipped: [], missing: [], failed: [] }),
    '2 posts archived');
});

test('a restore says the posts went back to the Pipeline', () => {
  assert.equal(H.archiveResultText({ archived: false, changed: ['a'], unchanged: [], skipped: [], missing: [], failed: [] }),
    '1 post restored to the Pipeline');
});

test('failed, missing and skipped posts are added up as the ones that could not be archived', () => {
  assert.equal(H.archiveResultText({ archived: true, changed: ['a'], unchanged: [], skipped: ['s'], missing: ['m'], failed: ['f'] }),
    '1 post archived. 3 could not be archived.');
});

test('none archived, and a skipped post, is said with the plural and the count', () => {
  assert.equal(H.archiveResultText({ archived: true, changed: [], unchanged: [], skipped: ['s'], missing: [], failed: [] }),
    '0 posts archived. 1 could not be archived.');
});

test('a post that was already archived is not counted as a failure', () => {
  assert.equal(H.archiveResultText({ archived: true, changed: [], unchanged: ['u'], skipped: [], missing: [], failed: [] }),
    '0 posts archived');
});

test('a restore that fails says could not be restored, not archived', () => {
  assert.equal(H.archiveResultText({ archived: false, changed: [], unchanged: [], skipped: [], missing: [], failed: ['f'] }),
    '0 posts restored to the Pipeline. 1 could not be restored.');
});
