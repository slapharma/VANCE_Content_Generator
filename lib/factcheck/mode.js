// lib/factcheck/mode.js
//
// The fact-check switch, read from KV key "vance:factcheck-mode".
//   'off'     the gate does not run and writes nothing
//   'shadow'  the gate runs and saves a report on the item; nothing else changes
//   'enforce' reserved for Phase 5. In Phase 2 it behaves EXACTLY like 'shadow': there is no
//             enforcement code yet, so no status changes, no block and no edit of the article.
// An unset or invalid value, or a KV read error, gives 'shadow'.
//
// FOR THE ENFORCE PHASE (Phase 5): the fallback to 'shadow' on a KV read error is right while
// shadow changes nothing, but it must NOT be copied into enforcement. A KV error that turned
// 'enforce' into 'shadow' would let every article through unchecked while the store is down.
// The enforcing code must tell "the read failed" from "the mode is shadow" (and fail closed),
// and must treat "no report on the item" as "not pass", never as "nothing to block".

import { kv } from '../kv.js';

export const FACTCHECK_MODE_KEY = 'vance:factcheck-mode';
export const FACTCHECK_MODES = ['off', 'shadow', 'enforce'];

export async function getFactCheckMode(kvClient = kv) {
  try {
    const v = await kvClient.get(FACTCHECK_MODE_KEY);
    return typeof v === 'string' && FACTCHECK_MODES.includes(v) ? v : 'shadow';
  } catch {
    return 'shadow';
  }
}
