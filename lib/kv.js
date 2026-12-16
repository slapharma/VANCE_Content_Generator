// lib/kv.js
// Drop-in replacement for @vercel/kv that namespaces all keys with KV_PREFIX.
// Set KV_PREFIX=vance in Vercel env vars to isolate this project's data when
// sharing a Redis database with another project. If KV_PREFIX is unset the
// wrapper is transparent — same behaviour as @vercel/kv directly.

import { kv as _kv } from '@vercel/kv';
import { contentIdOf, revKey, lightKey } from './content-keys.js';

const PREFIX = process.env.KV_PREFIX ? `${process.env.KV_PREFIX}:` : '';

function p(key) {
  return `${PREFIX}${key}`;
}

// A write of a full content record (`content:<id>`) also raises that item's revision counter, in
// one transaction. lib/content-list.js uses the counter to tell a current light copy from an old
// one. It is done here because every writer in api/ and lib/ goes through this object.
async function setValue(key, value, opts) {
  const args = [p(key), value, ...(opts ? [opts] : [])];
  const id = contentIdOf(key);
  if (!id) return _kv.set(...args);
  const [result] = await _kv.multi().set(...args).incr(p(revKey(id))).exec();
  return result;
}

async function delValue(key) {
  const id = contentIdOf(key);
  if (!id) return _kv.del(p(key));
  // The counter is raised, not removed. If it started again at 1, a light copy saved from before
  // the delete could match a record written later under the same id.
  const [result] = await _kv.multi().del(p(key)).incr(p(revKey(id))).del(p(lightKey(id))).exec();
  return result;
}

export const kv = {
  // strings
  get:    (key)                    => _kv.get(p(key)),
  set:    setValue,
  del:    delValue,
  mget:   (...keys)                => _kv.mget(...keys.map(p)),
  keys:   (pattern)                => _kv.keys(p(pattern)),
  // lists
  lpush:  (key, ...values)         => _kv.lpush(p(key), ...values),
  rpush:  (key, ...values)         => _kv.rpush(p(key), ...values),
  lrange: (key, start, stop)       => _kv.lrange(p(key), start, stop),
  llen:   (key)                    => _kv.llen(p(key)),
  ltrim:  (key, start, stop)       => _kv.ltrim(p(key), start, stop),
  lrem:   (key, count, value)      => _kv.lrem(p(key), count, value),
  // sets (used by the one-use-only stock-image ledger)
  sadd:       (key, ...members)    => _kv.sadd(p(key), ...members),
  srem:       (key, ...members)    => _kv.srem(p(key), ...members),
  sismember:  (key, member)        => _kv.sismember(p(key), member),
  smismember: (key, members)       => _kv.smismember(p(key), members),
  smembers:   (key)                => _kv.smembers(p(key)),
  scard:      (key)                => _kv.scard(p(key)),
  // sorted sets (used by social cron queue)
  zadd:          (key, ...args)              => _kv.zadd(p(key), ...args),
  zrange:        (key, start, stop, opts)    => _kv.zrange(p(key), start, stop, ...(opts ? [opts] : [])),
  // There is no `zrangebyscore` on @upstash/redis — the standalone ZRANGEBYSCORE
  // command was deprecated in Redis 6.2 in favour of `ZRANGE ... BYSCORE`, and
  // the client only ever implemented the latter. This wrapper had been exposing
  // a method that did not exist underneath it, so every call threw
  // `_kv.zrangebyscore is not a function` at runtime. Same command, same
  // ascending-by-score result; it just has to be spelled as an option.
  zrangebyscore: (key, min, max, opts)       => _kv.zrange(p(key), min, max, { ...(opts || {}), byScore: true }),
  zrem:          (key, ...members)           => _kv.zrem(p(key), ...members),
};
