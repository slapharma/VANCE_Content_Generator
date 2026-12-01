import assert from 'node:assert/strict';
import { describe, it, afterEach, mock } from 'node:test';
import { createHandler } from './telegram.js';
import { memoryKv, checkedItem, contentWrites, fakeRes } from '../../factcheck/fixtures/enforce-helpers.js';

// Phase 5a: the Telegram approve button and the fact-check gate. This is a new file: the existing
// telegram.test.js is left as it is. The handler takes its kv as an argument.

process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret';
process.env.TELEGRAM_BOT_TOKEN = 'bot-token';

const CONTENT = { id: 'c1', status: 'in_review', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null };
const JOB = { id: 'j1', ruleId: 'r1', contentId: 'c1', status: 'pending_review' };

afterEach(() => mock.restoreAll());

async function tap(content, mode) {
  const store = memoryKv({ 'content:c1': content, 'automation:job:j1': JOB, 'automation:rule:r1': { id: 'r1', publish: { wordpress: true } } }, { mode });
  const fetched = [];
  mock.method(globalThis, 'fetch', async (url, opts) => { fetched.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null }); return { ok: true, status: 200, json: async () => ({}) }; });
  const res = fakeRes();
  await createHandler(store)(
    { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-secret' }, body: { callback_query: { id: 'cq1', data: 'approve:j1' } } },
    res,
  );
  return { store, fetched, out: res.out, savedContent: store.values.get('content:c1'), savedJob: store.values.get('automation:job:j1') };
}

const publishCalls = fetched => fetched.filter(f => f.url.endsWith('/api/publish'));

describe('Telegram approve button in enforce mode', () => {
  it('(a) an item with no report is refused: a short reply with the reason, nothing written, nothing published', async () => {
    const { store, fetched, out, savedJob } = await tap(CONTENT, 'enforce');
    assert.equal(out.code, 200);
    const reply = fetched.find(f => f.url.includes('answerCallbackQuery'));
    assert.ok(reply, 'the reply must be sent');
    assert.match(reply.body.text, /no_report/);
    assert.equal(publishCalls(fetched).length, 0);
    assert.deepEqual(store.writes, []);
    assert.equal(savedJob.status, 'pending_review');
  });

  it('(b) a pass report for an older body is refused: the job stays open', async () => {
    const { store, fetched, savedJob } = await tap({ ...checkedItem(CONTENT), body: 'Edited after the check.' }, 'enforce');
    assert.match(fetched.find(f => f.url.includes('answerCallbackQuery')).body.text, /body_changed/);
    assert.equal(publishCalls(fetched).length, 0);
    assert.deepEqual(contentWrites(store), []);
    assert.equal(savedJob.status, 'pending_review');
  });

  it('(c) a current passing report: the content is approved and the publish call is made', async () => {
    const { fetched, savedContent, savedJob } = await tap(checkedItem(CONTENT), 'enforce');
    assert.equal(savedContent.status, 'approved');
    assert.equal(savedJob.approvedBy, 'telegram');
    assert.equal(publishCalls(fetched).length, 1);
  });

  it('(d) in shadow mode an item with no report is approved and published exactly as before', async () => {
    const { fetched, savedContent, savedJob } = await tap(CONTENT, 'shadow');
    assert.equal(savedContent.status, 'approved');
    assert.equal(savedJob.approvedBy, 'telegram');
    assert.equal(publishCalls(fetched).length, 1);
    assert.match(fetched.find(f => f.url.includes('answerCallbackQuery')).body.text, /Approved/);
  });
});
