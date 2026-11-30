import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  checkHero, heroRulesFor, loadHeroImage, sniffImageType, isBlockedIp, assertPublicHttpUrl,
  applyHeroToReport, regenerateHero, MAX_HERO_BYTES, MAX_HERO_RETRIES,
} from './hero.js';
import { runFactCheck, applyVerdict } from './gate.js';

// Edge cases and failure paths for hero.js. Every network, DNS and model call is a stub.
// Special characters are built from code points (String.fromCharCode), never typed as escapes.

const CLINICAL = 'clinical-reviews';
const RULES = heroRulesFor(CLINICAL).rules;
const PUBLIC = async () => ['93.184.216.34'];
const sha256 = b => createHash('sha256').update(b).digest('hex');
const jpeg = (tag = 'a') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF' + tag.repeat(20))]);
const pngBytes = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('xxxxxxxxxxxx')]);
const dataUri = (buf, type = 'image/jpeg') => `data:${type};base64,${buf.toString('base64')}`;
const entries = () => RULES.map(r => ({ rule: r.id, verdict: 'ok', evidence: 'seen' }));
const json = rules => JSON.stringify({ rules });
const answerText = (over = {}) => json(RULES.map(r => ({ rule: r.id, verdict: over[r.id] || 'ok', evidence: 'seen' })));
const check = (text, extra = {}) => checkHero({ image: dataUri(jpeg()), category: CLINICAL, verifier: async () => text, ...extra });
const failCheck = async () => ({ pass: false });

// Fetch replies. A redirect has no body. An image reply has the bytes and a content type.
const reply = (status, location) => ({ ok: false, status, headers: { get: k => (k.toLowerCase() === 'location' ? location : null) } });
const imageReply = (bytes, type = 'image/jpeg') => ({
  ok: true, status: 200, headers: { get: k => (k.toLowerCase() === 'content-type' ? type : null) },
  arrayBuffer: async () => Uint8Array.from(bytes).buffer,
});

// --- The answer: every way it can be wrong must not pass ----------------------------------------

test('a verdict with a leading space, a trailing space or a capital letter is not a pass', async () => {
  const leading = entries(); leading[0].verdict = ' ok';
  const trailing = entries(); trailing[0].verdict = 'ok ';
  const capital = entries(); capital[0].verdict = 'Ok';
  const results = await Promise.all([leading, trailing, capital].map(rules => check(json(rules))));
  assert.deepEqual(results.map(r => r.pass), [false, false, false]);
  assert.deepEqual(results.map(r => r.status), ['not_checked', 'not_checked', 'not_checked']);
});

test('a rules value that is an object, a string, null or a number is not a pass', async () => {
  const results = await Promise.all([
    JSON.stringify({ rules: { 0: entries()[0] } }),
    JSON.stringify({ rules: 'ok' }),
    JSON.stringify({ rules: null }),
    JSON.stringify({ rules: 7 }),
  ].map(text => check(text)));
  assert.deepEqual(results.map(r => r.pass), [false, false, false, false]);
});

test('a null, a string or an array in place of a rule entry is not a pass', async () => {
  const withNull = entries(); withNull[0] = null;
  const withString = entries(); withString[1] = 'ok';
  const withArray = entries(); withArray[2] = [];
  const results = await Promise.all([withNull, withString, withArray].map(rules => check(json(rules))));
  assert.deepEqual(results.map(r => r.pass), [false, false, false]);
});

test('an entry with no rule id, or a rule id that is not text, is not a pass', async () => {
  const noRule = entries(); delete noRule[0].rule;
  const numericRule = entries(); numericRule[1].rule = 7;
  const nullRule = entries(); nullRule[2].rule = null;
  const results = await Promise.all([noRule, numericRule, nullRule].map(rules => check(json(rules))));
  assert.deepEqual(results.map(r => r.pass), [false, false, false]);
});

test('an unknown rule id in an otherwise complete answer is not a pass', async () => {
  const v = entries(); v[3].rule = 'no_dragons';
  const r = await check(json(v));
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
});

test('a verdict with a trailing space ("violated ") is not read as violated or as ok', async () => {
  const v = entries(); v[0].verdict = 'violated ';
  const r = await check(json(v));
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
  assert.equal(r.failedDefects.length, 0);
});

test('a bare array of rule entries, with no rules wrapper, is not a pass', async () => {
  const r = await check(JSON.stringify(entries()));
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
});

test('two complete JSON objects in one answer are not read as one answer', async () => {
  const r = await check(json(entries()) + ' ' + json(entries()));
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
});

test('prose around an answer that leaves out one rule is not a pass', async () => {
  const r = await check('Here is my check: ' + json(entries().slice(1)) + ' Thank you.');
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
});

test('a very large answer, as text or as a long rules list, is not a pass', async () => {
  const hugeText = await check('x'.repeat(2_000_000));
  const hugeList = await check(json(Array.from({ length: 5000 }, () => entries()[0])));
  assert.equal(hugeText.pass, false);
  assert.equal(hugeList.pass, false);
});

test('evidence with control characters is cleaned and cut to 160 characters, and still passes', async () => {
  const v = entries();
  v[0].evidence = 'a' + String.fromCharCode(1) + 'b' + String.fromCharCode(127) + 'c'.repeat(300);
  const r = await check(json(v));
  assert.equal(r.pass, true);
  const detail = r.checks[0].detail;
  assert.equal(detail.length, 160);
  assert.equal(detail.includes(String.fromCharCode(1)), false);
  assert.equal(detail.includes(String.fromCharCode(127)), false);
});

test('evidence that is a number is not a pass', async () => {
  const v = entries(); v[0].evidence = 42;
  const r = await check(json(v));
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
});

test('a verifier that returns an already parsed object, not text, is not a pass', async () => {
  const r = await checkHero({ image: dataUri(jpeg()), category: CLINICAL, verifier: async () => ({ rules: entries() }) });
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
});

test('a verifier that returns undefined is not a pass', async () => {
  const r = await check(undefined);
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
});

test('a complete all-ok answer with one "unsure" among the other six is not a pass', async () => {
  const r = await check(answerText({ style_clinical: 'unsure' }));
  assert.equal(r.pass, false);
  assert.equal(r.status, 'not_checked');
});

// --- The image bytes ----------------------------------------------------------------------------

test('a JPEG of exactly the size limit is read, and one byte more is refused', async () => {
  const exact = Buffer.alloc(MAX_HERO_BYTES); jpeg().copy(exact);
  const over = Buffer.alloc(MAX_HERO_BYTES + 1); jpeg().copy(over);
  const a = await loadHeroImage(exact);
  const b = await loadHeroImage(over);
  assert.equal(a.ok, true);
  assert.equal(a.bytes.length, MAX_HERO_BYTES);
  assert.equal(b.ok, false);
  assert.equal(b.reason, 'the image is too large');
});

test('a data URI with a blank media type is read from its bytes', async () => {
  const r = await loadHeroImage('data:;base64,' + jpeg().toString('base64'));
  assert.equal(r.ok, true);
  assert.equal(r.mediaType, 'image/jpeg');
});

test('a data URI whose type is application/octet-stream is read from its bytes', async () => {
  const r = await loadHeroImage(dataUri(pngBytes(), 'application/octet-stream'));
  assert.equal(r.ok, true);
  assert.equal(r.mediaType, 'image/png');
});

test('a data URI with no ";base64" marker is refused', async () => {
  const r = await loadHeroImage('data:image/jpeg,' + jpeg().toString('base64'));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'the image data is not base64');
});

test('a data URI with no comma is refused', async () => {
  const r = await loadHeroImage('data:image/jpeg;base64');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'the image data is not base64');
});

test('a data URI with an empty payload is refused', async () => {
  const r = await loadHeroImage('data:image/png;base64,');
  assert.equal(r.ok, false);
  assert.equal(r.mediaType, undefined);
});

test('a data URI whose payload is a truncated JPEG header (six bytes) is refused', async () => {
  const six = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]).toString('base64');
  const r = await loadHeroImage('data:image/jpeg;base64,' + six);
  assert.equal(r.ok, false);
});

test('a PNG signature of eleven bytes is not an image, and twelve bytes is', async () => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(sniffImageType(Buffer.concat([sig, Buffer.from('xxx')])), null);
  assert.equal(sniffImageType(Buffer.concat([sig, Buffer.from('xxxx')])), 'image/png');
});

test('a RIFF container that is not WebP (a WAVE file) is not an image', async () => {
  const wave = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WAVEfmt ')]);
  assert.equal(sniffImageType(wave), null);
});

test('an image object whose base64 field is an empty string is refused', async () => {
  const r = await loadHeroImage({ base64: '', mediaType: 'image/jpeg' });
  assert.equal(r.ok, false);
});

test('an image object with only a media type is refused as having no image', async () => {
  const r = await loadHeroImage({ mediaType: 'image/png' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'there is no image');
});

test('an image object whose declared type disagrees with its bytes is refused, and hashed by its bytes', async () => {
  const bytes = pngBytes();
  const r = await loadHeroImage({ base64: bytes.toString('base64'), mediaType: 'image/jpeg' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'the image type does not match its data');
  assert.equal(r.hash, sha256(bytes));
  assert.equal(r.hashOf, 'bytes');
});

test('a declared type given in upper case is compared in lower case and matches', async () => {
  const r = await loadHeroImage({ base64: pngBytes().toString('base64'), mediaType: 'IMAGE/PNG' });
  assert.equal(r.ok, true);
  assert.equal(r.mediaType, 'image/png');
});

// --- URL images: the address guard ------------------------------------------------------------

const refused = url => assertPublicHttpUrl(url, PUBLIC).then(() => false, () => true);

test('octal, hex and single-number IPv4 spellings of private addresses are refused', async () => {
  const results = await Promise.all([
    'http://0177.0.0.1/a.jpg', 'http://0x7f000001/a.jpg', 'http://0/a.jpg', 'http://0xa9fea9fe/a.jpg',
    'http://2852039166/a.jpg', 'http://0251.0376.0251.0376/a.jpg', 'http://0x7f.1/a.jpg',
  ].map(refused));
  assert.deepEqual(results, [true, true, true, true, true, true, true]);
});

test('a trailing dot on a private IPv4 literal is refused', async () => {
  assert.equal(await refused('http://127.0.0.1./a.jpg'), true);
});

test('a trailing dot on localhost is refused even when the resolver says the name is public', async () => {
  await assert.rejects(assertPublicHttpUrl('http://localhost./a.jpg', PUBLIC), /private or local/);
});

test('a trailing dot on a .local or .internal name is refused even when the resolver says it is public', async () => {
  await assert.rejects(assertPublicHttpUrl('http://printer.local./a.jpg', PUBLIC), /private or local/);
  await assert.rejects(assertPublicHttpUrl('http://db.internal./a.jpg', PUBLIC), /private or local/);
});

test('a full stop written as an ideographic full stop is still read as a dot and refused', async () => {
  assert.equal(await refused('http://127' + String.fromCharCode(0x3002) + '0.0.1/a.jpg'), true);
});

test('an upper-case IPv4-mapped IPv6 literal in hex is refused', async () => {
  assert.equal(await refused('http://[::FFFF:A9FE:A9FE]/a.jpg'), true);
});

test('a URL with a user name or password is refused, even to a public host', async () => {
  const results = await Promise.all(['https://user@img.example/a.jpg', 'https://user:pw@img.example/a.jpg'].map(refused));
  assert.deepEqual(results, [true, true]);
});

test('a public host with a port is allowed', async () => {
  assert.equal(await refused('https://img.example:8443/a.jpg'), false);
});

// --- isBlockedIp: the address classes ---------------------------------------------------------

test('IPv4-compatible IPv6 addresses that embed a private IPv4 address are refused', () => {
  assert.equal(isBlockedIp('::10.0.0.1'), true);
  assert.equal(isBlockedIp('::127.0.0.1'), true);
});

test('a NAT64 address that embeds a public IPv4 address is allowed', () => {
  assert.equal(isBlockedIp('64:ff9b::8.8.8.8'), false);
});

test('a 6to4 address that embeds a private IPv4 address is refused', () => {
  assert.deepEqual([isBlockedIp('2002:c0a8:0101::1'), isBlockedIp('2002:7f00:1::')], [true, true]);
});

test('the IPv6 discard prefix 100::/64 is refused', () => {
  assert.equal(isBlockedIp('100::1'), true);
});

test('IPv4 addresses just outside the private and reserved ranges are allowed', () => {
  const near = ['100.63.255.255', '100.128.0.0', '169.253.255.255', '169.255.0.0', '172.32.0.0', '192.167.255.255',
    '198.17.255.255', '198.20.0.0', '203.1.0.0', '223.255.255.255', '9.255.255.255', '11.0.0.0'];
  assert.deepEqual(near.map(isBlockedIp), near.map(() => false));
});

test('IPv4 reserved addresses from 240.0.0.0 upward are refused', () => {
  assert.deepEqual(['240.0.0.1', '250.1.2.3'].map(isBlockedIp), [true, true]);
});

test('IPv6 addresses next to the unique-local, link-local and site-local ranges are allowed', () => {
  assert.deepEqual(['fe00::1', 'fbff::1', 'fe7f::1', '2606:4700::1'].map(isBlockedIp), [false, false, false, false]);
});

test('IPv6 addresses at the edges of the unique-local, link-local, site-local and multicast ranges are refused', () => {
  assert.deepEqual(['febf::1', 'fdff::1', 'fec0::1', 'ff00::1'].map(isBlockedIp), [true, true, true, true]);
});

// --- Redirects and fetch ------------------------------------------------------------------------

test('a redirect on the second hop to a private address is refused, and the private address is never requested', async () => {
  const replies = [reply(302, 'https://cdn.example/h.jpg'), reply(302, 'http://10.0.0.5/h.jpg')];
  const requested = [];
  const fetchFn = async url => { requested.push(url); return replies.shift(); };
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn, resolveHost: PUBLIC });
  assert.equal(r.ok, false);
  assert.deepEqual(requested, ['https://img.example/h.jpg', 'https://cdn.example/h.jpg']);
});

test('exactly three redirects are followed to an image', async () => {
  const replies = [
    reply(301, 'https://a.example/1.jpg'), reply(302, 'https://b.example/2.jpg'),
    reply(307, 'https://c.example/3.jpg'), imageReply(jpeg('z')),
  ];
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => replies.shift(), resolveHost: PUBLIC });
  assert.equal(r.ok, true);
  assert.equal(r.hash, sha256(jpeg('z')));
});

test('a fourth redirect is refused as too many redirects', async () => {
  const replies = [
    reply(302, 'https://a.example/1.jpg'), reply(302, 'https://b.example/2.jpg'),
    reply(302, 'https://c.example/3.jpg'), reply(302, 'https://d.example/4.jpg'), imageReply(jpeg()),
  ];
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => replies.shift(), resolveHost: PUBLIC });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'the image address redirects too many times');
});

test('a redirect with no Location header is refused', async () => {
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => reply(302, null), resolveHost: PUBLIC });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'the image address redirects with no target');
});

test('a protocol-relative redirect to the metadata address is refused', async () => {
  const requested = [];
  const fetchFn = async url => { requested.push(url); return reply(302, '//169.254.169.254/latest/meta-data/'); };
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn, resolveHost: PUBLIC });
  assert.equal(r.ok, false);
  assert.deepEqual(requested, ['https://img.example/h.jpg']);
});

test('a redirect to a file URL, or to a URL with a password, is refused', async () => {
  const file = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => reply(302, 'file:///etc/passwd'), resolveHost: PUBLIC });
  const creds = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => reply(302, 'https://user:pw@cdn.example/h.jpg'), resolveHost: PUBLIC });
  assert.equal(file.ok, false);
  assert.equal(creds.ok, false);
});

test('a 200 response with a non-image content type is refused, even when its bytes are a JPEG', async () => {
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => imageReply(jpeg(), 'application/octet-stream'), resolveHost: PUBLIC });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'the image address did not return an image');
});

test('a 200 response with no content type is read from its bytes', async () => {
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => imageReply(jpeg(), null), resolveHost: PUBLIC });
  assert.equal(r.ok, true);
});

test('a body without a stream reader is capped by its size, and a bad content-length header is ignored', async () => {
  const res = {
    ok: true, status: 200,
    headers: { get: k => ({ 'content-length': 'abc', 'content-type': 'image/jpeg' })[k.toLowerCase()] ?? null },
    arrayBuffer: async () => new Uint8Array(MAX_HERO_BYTES + 1).buffer,
  };
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => res, resolveHost: PUBLIC });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'the image is too large');
});

test('a stream of empty chunks that never ends is given up at the timeout', { timeout: 5000 }, async () => {
  const body = { getReader: () => ({ read: () => new Promise(resolve => setImmediate(() => resolve({ done: false, value: new Uint8Array(0) }))), cancel: async () => {} }) };
  const res = { ok: true, status: 200, headers: { get: k => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : null) }, body };
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => res, resolveHost: PUBLIC, timeoutMs: 30 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /timed out/);
});

test('a body whose reads never resolve is given up at the timeout', { timeout: 2000 }, async () => {
  const body = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) };
  const res = { ok: true, status: 200, headers: { get: k => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : null) }, body };
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: async () => res, resolveHost: PUBLIC, timeoutMs: 30 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /timed out/);
});

test('a fetch that never resolves and ignores its abort signal is given up at the timeout', { timeout: 2000 }, async () => {
  const r = await loadHeroImage('https://img.example/h.jpg', { fetchFn: () => new Promise(() => {}), resolveHost: PUBLIC, timeoutMs: 30 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /timed out/);
});

// --- applyHeroToReport and applyVerdict -------------------------------------------------------

const ABSTRACT = 'Results: Calprotectin fell by 35 percent in the active arm.';
const SENTENCE = 'Calprotectin fell by 35 percent in the active arm.';
const CITATION = ['Title: Calprotectin in a trial', 'Authors: Karlowicz K, Smith J, Lee A', 'Journal: Journal of Test Medicine', 'Year: 2024', 'Volume: 15', 'PMID: 98765'].join('\n');
const REFERENCE = 'Karlowicz K, Smith J, Lee A. Calprotectin in a trial. Journal of Test Medicine. 2024;15(6):1476-1485.';
const PACKET = { kind: 'pubmed', pmid: '98765', doi: null, citation: CITATION, abstract: ABSTRACT, rawText: null, fullText: null, fullTextStatus: 'no_pmcid', year: null };
const ITEM = { id: 'c1', title: 'Calprotectin trial', body: SENTENCE + '\n\n## References\n\n' + REFERENCE, category: CLINICAL };
const VERIFY_OK = async () => JSON.stringify({ s: [{ i: 1, v: 'supported', q: SENTENCE, design: '' }], title: { v: 'ok', q: '', detail: 'Fits.' } });

async function passingTextReport() {
  const r = await runFactCheck({ item: ITEM, packet: PACKET, verify: VERIFY_OK, model: 'm', mode: 'shadow' });
  assert.equal(r.verdict, 'pass', JSON.stringify(r.notes));
  return r;
}

test('applyHeroToReport on a report already at the check cap keeps the hero fail and counts the checks left out', async () => {
  const report = await passingTextReport();
  report.checks = Array.from({ length: 70 }, (_, i) => ({ id: `citation.n${i}`, area: 'citation', result: 'pass', defect: null, detail: 'ok', quote: null, excerpt: null }));
  report.counts = { pass: 70, fail: 0, note: 0 };
  const hero = await checkHero({ image: dataUri(jpeg()), category: CLINICAL, verifier: async () => answerText({ no_bare_skin: 'violated' }) });
  applyHeroToReport(report, hero, { model: 'v', source: 'ai' });
  assert.deepEqual(report.counts, { pass: 76, fail: 1, note: 0 });
  assert.equal(report.checks.length, 60);
  assert.equal(report.checks[0].id, 'hero.no_bare_skin');
  assert.equal(report.checksOmitted, 17);
  assert.equal(report.verdict, 'blocked');
});

test('applyHeroToReport run twice at the check cap gives the same counts and the same checksOmitted', async () => {
  const report = await passingTextReport();
  report.checks = Array.from({ length: 70 }, (_, i) => ({ id: `citation.n${i}`, area: 'citation', result: 'pass', defect: null, detail: 'ok', quote: null, excerpt: null }));
  report.counts = { pass: 70, fail: 0, note: 0 };
  const hero = await checkHero({ image: dataUri(jpeg()), category: CLINICAL, verifier: async () => answerText({ no_bare_skin: 'violated' }) });
  applyHeroToReport(report, hero, { model: 'v', source: 'ai' });
  const once = structuredClone({ counts: report.counts, checksOmitted: report.checksOmitted, n: report.checks.length });
  applyHeroToReport(report, hero, { model: 'v', source: 'ai' });
  assert.deepEqual({ counts: report.counts, checksOmitted: report.checksOmitted, n: report.checks.length }, once);
});

test('applyHeroToReport does not change the hero result it is given', async () => {
  const report = await passingTextReport();
  const hero = await checkHero({ image: dataUri(jpeg()), category: CLINICAL, verifier: async () => answerText({ style_clinical: 'violated' }) });
  const before = structuredClone(hero);
  applyHeroToReport(report, hero, { model: 'v', source: 'ai' });
  assert.deepEqual(hero, before);
});

test('applyHeroToReport run twice on a not-checked hero adds the hero note once', async () => {
  const report = await passingTextReport();
  const hero = await checkHero({ image: 'https://img.example/h.jpg', category: CLINICAL, verifier: async () => answerText(), resolveHost: PUBLIC, fetchFn: async () => { throw new Error('down'); } });
  assert.equal(hero.status, 'not_checked');
  applyHeroToReport(report, hero, { model: 'v', source: 'ai' });
  applyHeroToReport(report, hero, { model: 'v', source: 'ai' });
  assert.equal(report.notes.filter(n => n.startsWith('hero image not checked')).length, 1);
});

test('applyHeroToReport: a later checked result removes the earlier not-checked hero note', async () => {
  const report = await passingTextReport();
  const bad = await checkHero({ image: 'https://img.example/h.jpg', category: CLINICAL, verifier: async () => answerText(), resolveHost: PUBLIC, fetchFn: async () => { throw new Error('down'); } });
  applyHeroToReport(report, bad, { model: 'v', source: 'ai' });
  assert.equal(report.notes.filter(n => n.startsWith('hero image not checked')).length, 1);
  const good = await checkHero({ image: dataUri(jpeg()), category: CLINICAL, verifier: async () => answerText() });
  applyHeroToReport(report, good, { model: 'v', source: 'ai' });
  assert.equal(report.notes.filter(n => n.startsWith('hero image not checked')).length, 0);
});

test('checkHero: a verifier that never settles gives not_checked at its timeout', { timeout: 2000 }, async () => {
  const r = await checkHero({ image: dataUri(jpeg()), category: CLINICAL, verifier: () => new Promise(() => {}), verifierTimeoutMs: 30 });
  assert.equal(r.status, 'not_checked');
  assert.equal(r.pass, false);
  assert.match(r.reason, /timed out/);
});

test('applyVerdict with no areas at all is blocked, not passed', () => {
  const report = { counts: { pass: 3, fail: 0, note: 0 }, areas: {} };
  applyVerdict(report);
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.reason, 'not_checked');
});

test('applyVerdict with an area value it does not know is blocked, not passed', () => {
  const report = { counts: { pass: 3, fail: 0, note: 0 }, areas: { citation: 'checked', hero: 'error' } };
  applyVerdict(report);
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.reason, 'not_checked');
});

test('applyVerdict passes when every applicable area is checked, and a not_applicable hero does not block', () => {
  const report = { counts: { pass: 3, fail: 0, note: 0 }, areas: { citation: 'checked', hero: 'not_applicable' } };
  applyVerdict(report);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.reason, null);
});

// --- regenerateHero ---------------------------------------------------------------------------

test('regenerateHero: a NaN or a fractional retry count gives the limit of 2 retries', async () => {
  let made = 0;
  await regenerateHero({ category: CLINICAL, initial: 'A', generate: async () => `G${++made}`, check: failCheck, maxRetries: NaN });
  const fromNaN = made;
  made = 0;
  await regenerateHero({ category: CLINICAL, initial: 'A', generate: async () => `G${++made}`, check: failCheck, maxRetries: 2.5 });
  assert.deepEqual([fromNaN, made], [MAX_HERO_RETRIES, MAX_HERO_RETRIES]);
});

test('regenerateHero: a check that returns the boolean true, not an object, never passes', async () => {
  const r = await regenerateHero({ category: CLINICAL, initial: 'A', generate: async () => 'B', check: async () => true });
  assert.equal(r.outcome, 'none');
  assert.equal(r.image, null);
});

test('regenerateHero: a generate that returns nothing is never checked, and the attempt says why', async () => {
  let checks = 0;
  const r = await regenerateHero({ category: CLINICAL, initial: 'A', generate: async () => undefined, check: async () => { checks++; return { pass: false }; } });
  assert.equal(checks, 1); // the original only
  assert.equal(r.outcome, 'none');
  assert.equal(r.attempts.length, 3);
  assert.equal(r.attempts[1].error, 'no image was made');
  assert.equal(r.attempts[2].error, 'no image was made');
});

test('regenerateHero: a fallback that fails the check is still returned, with fallbackPassed false', async () => {
  const r = await regenerateHero({ category: CLINICAL, initial: 'A', fallbackImage: 'FB', generate: async () => 'B', check: failCheck });
  assert.equal(r.outcome, 'fallback');
  assert.equal(r.image, 'FB');
  assert.equal(r.fallbackPassed, false);
});

test('regenerateHero: a fallback whose check throws is returned with fallbackPassed false and the error kept', async () => {
  const queue = [failCheck, failCheck, failCheck, async () => { throw new Error('fallback check down'); }];
  const r = await regenerateHero({ category: CLINICAL, initial: 'A', fallbackImage: 'FB', generate: async () => 'B', check: image => queue.shift()(image) });
  assert.equal(r.outcome, 'fallback');
  assert.equal(r.fallbackPassed, false);
  assert.equal(r.attempts[3].error, 'fallback check down');
});

test('regenerateHero: the attempts record holds no image data', async () => {
  const r = await regenerateHero({ category: CLINICAL, initial: 'SECRET-ORIGINAL', generate: async () => 'SECRET-RETRY', check: failCheck, maxRetries: 1 });
  assert.equal(JSON.stringify(r.attempts).includes('SECRET'), false);
});

test('regenerateHero: a null initial image is not checked', async () => {
  let checks = 0;
  await regenerateHero({ category: CLINICAL, initial: null, generate: async () => 'B', check: async () => { checks++; return { pass: false }; }, maxRetries: 0 });
  assert.equal(checks, 0);
});
