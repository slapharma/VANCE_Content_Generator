// lib/content-keys.js
//
// The KV keys that belong to one content item. No imports, so lib/kv.js can use it.
//
//   content:<id>                the full record (body, versions, hero image data)
//   content-rev:<id>            a counter that lib/kv.js raises on every write or delete of the record
//   content-light:<v>:<id>      the light copy for list screens, tagged with that counter
//
// The prefixes do not start with `content:` on purpose: operator scripts scan `content:*`.

// Raise this when toListItem (lib/content-list.js) changes what it returns, or when a
// change to the fact-check profiles changes which reports are stale. Old light copies are
// then ignored and built again.
export const LIGHT_VERSION = 'v1';

export const contentKey = (id) => `content:${id}`;
export const revKey = (id) => `content-rev:${id}`;
export const lightKey = (id) => `content-light:${LIGHT_VERSION}:${id}`;

/** The item id when `key` is a full content record, else null. `content:index` is the id list. */
export function contentIdOf(key) {
  if (typeof key !== 'string' || !key.startsWith('content:') || key === 'content:index') return null;
  return key.slice('content:'.length) || null;
}
