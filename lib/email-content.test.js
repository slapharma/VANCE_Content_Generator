import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.JWT_SECRET = 'test-secret-32-chars-minimum-length!!';
const { renderArticleEmailContent, renderArticleEmailParts } = await import('./email-content.js');
const { buildApprovalEmail } = await import('../api/review/send.js');
const { sendNotifications } = await import('./automation/notify.js');

const B64 = Buffer.from('fake-jpeg-bytes').toString('base64');
const DATA_URI = `data:image/jpeg;base64,${B64}`;

test('data: URI hero becomes a cid reference plus one attachment', () => {
  const { html, attachments } = renderArticleEmailParts({ title: 'T', body: 'Hello', heroImageUrl: DATA_URI });
  assert.ok(html.includes('src="cid:hero-image"'));
  assert.ok(!html.includes('data:image'), 'no data: URI may reach the email html');
  assert.equal(attachments.length, 1);
  assert.deepEqual(attachments[0], {
    filename: 'hero.jpg', content: B64, content_type: 'image/jpeg', content_id: 'hero-image',
  });
});

test('http(s) hero is kept and adds no attachment', () => {
  const { html, attachments } = renderArticleEmailParts({ body: 'x', heroImageUrl: 'https://cdn.example.com/a.jpg?x=1&y=2' });
  assert.ok(html.includes('src="https://cdn.example.com/a.jpg?x=1&amp;y=2"'));
  assert.equal(attachments.length, 0);
});

test('malformed or unsupported data: URIs drop the image and never throw', () => {
  for (const bad of ['data:image/jpeg;base64,', 'data:image/jpeg;base64,@@@', 'data:text/html;base64,PGI+', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:']) {
    const { html, attachments } = renderArticleEmailParts({ body: 'Body text', heroImageUrl: bad });
    assert.equal(attachments.length, 0, bad);
    assert.ok(!html.includes('<img'), bad);
    assert.ok(html.includes('Body text'), bad);
  }
  assert.equal(renderArticleEmailParts({ heroImageUrl: 'data:image/png;base64,' }).html, '');
});

test('corrupt base64 (bad length, misplaced padding) and oversize heroes are dropped', () => {
  const tooBig = 'A'.repeat(10 * 1024 * 1024 + 4);
  for (const bad of ['data:image/jpeg;base64,AAA', 'data:image/jpeg;base64,AA=A', `data:image/jpeg;base64,${tooBig}`]) {
    const { html, attachments } = renderArticleEmailParts({ body: 'Body text', heroImageUrl: bad });
    assert.equal(attachments.length, 0);
    assert.ok(!html.includes('<img'));
  }
  const ok = renderArticleEmailParts({ body: 'b', heroImageUrl: 'data:image/jpeg;base64,AAAA' });
  assert.equal(ok.attachments.length, 1, 'valid 4-char base64 still passes (control)');
});

test('escHtml still protects the hero url and alt text', () => {
  const { html } = renderArticleEmailParts({ title: '"><script>x</script>', body: 'b', heroImageUrl: 'https://a.com/"onerror="x' });
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('"onerror="'));
});

test('web-page renderer keeps the data: URI (browsers show it)', () => {
  const html = renderArticleEmailContent({ body: 'b', heroImageUrl: DATA_URI });
  assert.ok(html.includes(`src="${DATA_URI}"`));
});

test('review email (api/review/send.js) carries the hero as an attachment', () => {
  const msg = buildApprovalEmail({
    reviewer: { name: 'R', email: 'r@example.com' },
    content: { title: 'T', body: 'Body', heroImageUrl: DATA_URI },
    approveUrl: 'https://x/a', rejectUrl: 'https://x/r',
  });
  assert.ok(msg.html.includes('cid:hero-image'));
  assert.ok(!msg.html.includes('data:image'));
  assert.equal(msg.attachments.length, 1);
  const plain = buildApprovalEmail({
    reviewer: { name: 'R', email: 'r@example.com' },
    content: { title: 'T', body: 'Body', heroImageUrl: 'https://cdn.example.com/a.jpg' },
    approveUrl: 'https://x/a', rejectUrl: 'https://x/r',
  });
  assert.equal(plain.attachments, undefined);
});

test('automation notify email carries the hero as an attachment', async () => {
  const sent = [];
  const resendClient = { emails: { send: async (p) => { sent.push(p); return {}; } } };
  const rule = { notifications: { telegram: { enabled: false }, email: { enabled: true, to: ['a@example.com'] } }, review: { timeoutHours: 24 } };
  const { errors } = await sendNotifications({
    rule, job: { id: 'j1' }, resendClient,
    content: { title: 'T', category: 'C', body: 'Body', heroImageUrl: DATA_URI },
  });
  assert.equal(errors.length, 0);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].html.includes('cid:hero-image'));
  assert.ok(!sent[0].html.includes('data:image'));
  assert.equal(sent[0].attachments[0].content_id, 'hero-image');
});
