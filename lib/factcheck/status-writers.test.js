import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Phase 5a guard. Every place that moves a CONTENT item forward must call assertFactChecked
// (lib/factcheck/enforce.js) before it writes. This test scans api/ and lib/ and fails when a
// file that could write such a status is not named below. A new writer added later turns this
// test red until its author either calls the gate and lists the file as "gated", or lists it as
// "exempt" with the reason. The scan is deliberately wide (it also catches files that only READ a
// status): a false alarm costs one allow-list line, a missed writer costs an unchecked article.
//
// A file is flagged when its code (comments removed) holds either
//   - one of the words in_review, approved, scheduled or published as a quoted string, or
//   - a write to a content item: .set(`content:...
// Test files are not scanned.
//
// Limit: a write whose key is built in a variable first (const key = `content:${id}`; kv.set(key, ...))
// is not seen by the second rule. The first rule still sees a literal status in such a file.
// Files that were checked by hand and are NOT listed because they hold neither pattern:
// lib/factcheck/correct.js (writes text and factCheck, never a status), lib/factcheck/mode.js,
// the automation job files (job statuses), lib/social/handlers/cron.js and carousel-on-publish.js.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATED = { gated: true };
const exempt = reason => ({ exempt: reason });

const ALLOW = {
  // Writers that move a content item forward: each must import and call assertFactChecked.
  'api/content/[id].js': GATED,                        // PUT status change
  'api/content/index.js': GATED,                       // admin backfill (draft to in_review)
  'api/publish/index.js': GATED,                       // the last stop before WordPress
  'api/review/[token].js': GATED,                      // reviewer approval link
  'api/review/send.js': GATED,                         // send for review
  'api/schedule/index.js': GATED,                      // schedule
  'lib/automation/handlers/approve.js': GATED,         // automation approval (email, manual, timeout)
  'lib/automation/handlers/telegram.js': GATED,        // Telegram approve button
  'lib/automation/handlers/run.js': GATED,             // new article: review branch and auto-publish branch

  // Not a forward move of a content item.
  'api/content/archive.js': exempt('writes the archived flag on a post that is already published, never the status'),
  'api/content/[id]/apply-revision.js': exempt('writes status draft (a move back) with the revised text'),
  'api/content/[id]/comment.js': exempt('writes a comment on the item; the status is not changed'),
  'api/content/[id]/fact-check.js': exempt('writes factCheck only and never the status'),
  'api/content/[id]/fact-check-correct.js': exempt('writes the approved corrected text and its report, never the status'),
  'lib/factcheck/history.js': exempt('writes factCheckHistory only; the status words are history entry types'),
  'api/cron/publish.js': exempt('reads scheduled items and calls /api/publish, which is gated'),
  'lib/factcheck/shadow.js': exempt('writes factCheck only and never the status'),
  'lib/factcheck/enforce.js': exempt('the gate itself: the words are target names'),
  'lib/factcheck/slim.js': exempt('builds the small report for the page; the status word is a gate target name'),
  'lib/social/handlers/deploy.js': exempt('social kit status, not a content item'),
  'lib/social/carousel-store.js': exempt('carousel status, not a content item'),
  'lib/social/carousel-post.js': exempt('carousel post status, not a content item'),
  'lib/social/handlers/carousel.js': exempt('carousel fields (the approved flag on a carousel), not a content item'),
  'lib/sources/google-sheets.js': exempt('spreadsheet header names such as "published", not a content status'),
};

const FLAG_STATUS = /['"`](in_review|approved|scheduled|published)['"`]/;
const FLAG_WRITE = /\.set\(\s*[`'"]content:/;

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.js') && !name.endsWith('.test.js')) out.push(full);
  }
  return out;
}

function scan() {
  const found = new Map();
  for (const top of ['api', 'lib']) {
    for (const file of walk(path.join(ROOT, top))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      const code = stripComments(readFileSync(file, 'utf8'));
      const why = [];
      if (FLAG_STATUS.test(code)) why.push('a status word');
      if (FLAG_WRITE.test(code)) why.push('a write to a content item');
      if (why.length) found.set(rel, why.join(' and '));
    }
  }
  return found;
}

describe('every writer of a content status is accounted for', () => {
  const found = scan();

  it('control: the scan finds the known writers, so it can see a file', () => {
    for (const rel of ['api/publish/index.js', 'api/schedule/index.js', 'lib/automation/handlers/run.js']) {
      assert.ok(found.has(rel), `the scan must flag ${rel}`);
    }
  });

  it('control: the detector flags a new writer that is not in the list', () => {
    const sample = "await kv.set(`content:${id}`, { ...item, status: 'approved' });";
    assert.ok(FLAG_STATUS.test(stripComments(sample)));
    assert.ok(FLAG_WRITE.test(stripComments(sample)));
    assert.ok(!FLAG_STATUS.test(stripComments("// moves the item to 'approved'\nconst a = 1;")), 'a comment is not a writer');
  });

  it('no file that could write a content status is missing from the allow-list', () => {
    const missing = [...found].filter(([rel]) => !ALLOW[rel]).map(([rel, why]) => `${rel} (${why})`);
    assert.deepEqual(missing, [], `Not in the allow-list of status-writers.test.js. If the file moves a content item forward, call assertFactChecked before the write and add it as GATED. Otherwise add it as exempt(<reason>).\n${missing.join('\n')}`);
  });

  it('every allow-list entry names a file that still exists and is still flagged (no stale entries)', () => {
    const stale = Object.keys(ALLOW).filter(rel => !found.has(rel));
    assert.deepEqual(stale, []);
  });

  it('every GATED file imports enforce.js and calls assertFactChecked', () => {
    for (const [rel, entry] of Object.entries(ALLOW)) {
      if (!entry.gated) continue;
      const src = readFileSync(path.join(ROOT, rel), 'utf8');
      assert.match(src, /from\s+['"][./]*(?:[^'"]*\/)?factcheck\/enforce\.js['"]/, `${rel} must import factcheck/enforce.js`);
      assert.match(src, /(assertFactChecked|chooseFactCheckRoute)\(/, `${rel} must call assertFactChecked`);
    }
  });

  it('every exempt entry gives a reason', () => {
    for (const [rel, entry] of Object.entries(ALLOW)) {
      if (entry.gated) continue;
      assert.equal(typeof entry.exempt, 'string', rel);
      assert.ok(entry.exempt.length >= 10, `${rel} needs a reason`);
    }
  });
});
