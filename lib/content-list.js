// lib/content-list.js
//
// Reads the whole content list without reading the whole content.
//
// A full record can hold a hero image as base64 text (up to about 1 MB). In December 2026 the
// 600 records came to 207 MB, 98% of it hero images, and every list request read all of it:
// 9 to 12 seconds before the first byte. The list screens need about 1.5 KB of each record.
//
// So each record has a light copy. A light copy is built the first time a list needs it and is
// reused until the record changes. lib/kv.js raises `content-rev:<id>` in the same transaction
// as every write of `content:<id>`, and a light copy is used only when its `rev` equals that
// counter. The counter is read BEFORE the full record, so a write that lands in between leaves
// the light copy with an old `rev`: it is built again on the next read, never served as current.
//
// A write that does not go through lib/kv.js (a script that uses @vercel/kv, or a server of an
// older version during a deploy) does not raise the counter, so its light copy stays in use.
// Light copies expire for that reason: such a copy is wrong for days at most, not for ever.

import { kv } from './kv.js';
import { contentKey, revKey, lightKey } from './content-keys.js';
import { countBodyWords } from './word-count.js';
import { slimFactCheck } from './factcheck/slim.js';

// Two keys per item, about 1.5 KB each: one MGET stays far below the KV response limit.
const CHUNK = 100;
// Full records read at the same time. Each can be about 1 MB.
const FULL_READS = 25;
// 3 to 7 days. The spread stops all the copies that were built together from expiring together.
const DAY = 86400;
const lightTtl = () => Math.round((3 + Math.random() * 4) * DAY);

/**
 * The light form of one record. It drops the byte-heavy fields and adds `wordCount`, so a list
 * never needs the body. Everything else passes through. A screen that needs the body, the
 * versions or the audit log reads the single record at /api/content/:id.
 */
export function toListItem(item) {
  const hero = item.heroImageUrl;
  return {
    ...item,
    body: undefined,
    versions: undefined,
    auditLog: undefined,
    factCheckHistory: undefined,
    factCheck: slimFactCheck(item.factCheck, item),
    wordCount: countBodyWords(item.body),
    // A data: URI is the image itself. A normal address stays, for the thumbnails.
    heroImageUrl: (typeof hero === 'string' && hero && !hero.startsWith('data:')) ? hero : null,
  };
}

// Returns one entry per id: the current light item, or { id, rev } when the full record is needed.
// `rev` is undefined when the light copies could not be read, so that nothing is saved.
async function readLight(ids, store) {
  let values;
  try {
    values = (await store.mget(...ids.map(revKey), ...ids.map(lightKey))) || [];
  } catch (err) {
    // The light copies only save time. Without them the list still has to load.
    console.error('[content-list] light copies not readable, reading full records:', err?.message);
    return ids.map((id) => ({ id, rev: undefined }));
  }
  return ids.map((id, i) => {
    const rev = values[i] ?? null;
    const light = values[ids.length + i];
    return light?.item && (light.rev ?? null) === rev ? { id, item: light.item } : { id, rev };
  });
}

async function buildLight({ id, rev }, store) {
  const full = await store.get(contentKey(id));
  if (!full) return null;
  const item = toListItem(full);
  if (rev !== undefined) {
    try {
      await store.set(lightKey(id), { rev, item }, { ex: lightTtl() });
    } catch (err) {
      console.error(`[content-list] light copy of ${id} not saved:`, err?.message);
    }
  }
  return item;
}

/** Every content item in its light form, in `content:index` order (newest first). */
export async function readContentList(store = kv) {
  const ids = (await store.lrange('content:index', 0, -1)) || [];
  const chunks = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const entries = (await Promise.all(chunks.map((c) => readLight(c, store)))).flat();

  const misses = entries.filter((e) => !e.item);
  for (let i = 0; i < misses.length; i += FULL_READS) {
    await Promise.all(misses.slice(i, i + FULL_READS).map(async (e) => { e.item = await buildLight(e, store); }));
  }
  return entries.map((e) => e.item).filter(Boolean);
}
