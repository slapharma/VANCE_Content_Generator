import assert from 'node:assert/strict';
import { describe, it, afterEach, mock } from 'node:test';
import { createHandler } from './telegram.js';
import { memoryKv, checkedItem, contentWrites, fakeRes } from '../../factcheck/fixtures/enforce-helpers.js';
import { FACTCHECK_MODE_KEY } from '../../factcheck/mode.js';

// Edge cases for the Telegram approve button under the fact-check gate (Phase 5a).

process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret';
process.env.TELEGRAM_BOT_TOKEN = 'bot-token';

const CONTENT = { id: 'c1', status: 'in_review', title: 'A title', body: 'Calprotectin fell by 35 percent.', category: 'clinical-reviews', heroImageUrl: null };
const JOB = { id: 'j1', ruleId: 'r1', contentId: 'c1', status: 'pending_review' };
const RULE = { id: 'r1', publish: { wordpress: true } };

afterEach(() => mock.restoreAll());

// Runs one approve tap. `seed` replaces the default content item when given (use null for no item).
async function tap({ content = CONTENT, mode = 'enforce', store: custom } = {}) {
  const seed = { 'automation:job:j1': JOB, 'automation:rule:r1': RULE };
  if (content) seed['content:c1'] = content;
  const store = custom || memoryKv(seed, { mode });
  const fetched = [];
  mock.method(globalThis, 'fetch', async (url, opts) => {
    fetched.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null });
    return { ok: true, status: 200, json: async () => ({}) };
  });
  const res = fakeRes();
  await createHandler(store)(
    { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-secret' }, body: { callback_query: { id: 'cq1', data: 'approve:j1' } } },
    res,
  );
  return { store, fetched, out: res.out, savedJob: store.values.get('automation:job:j1'), savedContent: store.values.get('content:c1') };
}

const replyText = fetched => fetched.find(f => f.url.includes('answerCallbackQuery'))?.body?.text ?? '';
const publishCalls = fetched => fetched.filter(f => f.url.endsWith('/api/publish'));

describe('approve tap: items that are already at or past the target', () => {
  it('a tap on an item already approved, with no report, is not refused: the job is approved (not a forward move)', async () => {
    const { savedJob, fetched } = await tap({ content: { ...CONTENT, status: 'approved' } });
    assert.equal(savedJob.approvedBy, 'telegram');
    assert.doesNotMatch(replyText(fetched), /Fact check required/);
  });

  it('a tap on an item already published leaves the content alone and approves the job', async () => {
    const { store, savedJob } = await tap({ content: { ...CONTENT, status: 'published' } });
    assert.equal(savedJob.approvedBy, 'telegram');
    assert.deepEqual(contentWrites(store), []);
  });
});

describe('approve tap: refusals', () => {
  it('a read error on the mode key refuses the tap (fail closed) and leaves the job open', async () => {
    const seed = { 'content:c1': CONTENT, 'automation:job:j1': JOB, 'automation:rule:r1': RULE };
    const store = memoryKv(seed);
    const realGet = store.get.bind(store);
    store.get = async key => { if (key === FACTCHECK_MODE_KEY) throw new Error('KV is down'); return realGet(key); };
    const { savedJob, fetched } = await tap({ store });
    assert.equal(savedJob.status, 'pending_review');
    assert.match(replyText(fetched), /no_report/);
    assert.equal(publishCalls(fetched).length, 0);
  });

  it('the reply to a refused tap names the reason code and holds no article text', async () => {
    const { fetched } = await tap({ content: { ...checkedItem(CONTENT), body: 'SECRET ARTICLE TEXT 35 percent.' } });
    const text = replyText(fetched);
    assert.match(text, /body_changed/);
    assert.ok(!text.includes('SECRET'), text);
  });

  it('a refused tap with a title changed after the check is refused as title_changed', async () => {
    const { savedJob, fetched } = await tap({ content: { ...checkedItem(CONTENT), title: 'A new title' } });
    assert.match(replyText(fetched), /title_changed/);
    assert.equal(savedJob.status, 'pending_review');
  });

  it('a refused tap writes no job and no content item, and sends no publish call', async () => {
    const { store, fetched } = await tap({ content: CONTENT });
    assert.deepEqual(store.writes, []);
    assert.equal(publishCalls(fetched).length, 0);
  });
});

describe('approve tap: no content item', () => {
  it('a tap when the content item is gone is not blocked by the gate and approves the job as before', async () => {
    const { savedJob } = await tap({ content: null });
    assert.equal(savedJob.approvedBy, 'telegram');
  });
});
