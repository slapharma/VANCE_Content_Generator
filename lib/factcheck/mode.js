// lib/factcheck/mode.js
//
// The fact-check switch, read from KV key "vance:factcheck-mode".
//   'off'     the gate does not run and writes nothing
//   'shadow'  the gate runs and saves a report on the item; nothing else changes
//   'enforce' the gate runs and saves a report as in 'shadow', and enforce.js refuses a forward
//             status move for an item with no current passing report.
// getFactCheckMode is for the REPORTING side only (shadow.js): an unset or invalid value, or a
// KV read error, gives 'shadow', which changes nothing.
//
// Do NOT use getFactCheckMode to decide a refusal. A KV error that turned 'enforce' into
// 'shadow' would let every article through unchecked while the store is down. enforce.js has
// its own read, readEnforceMode, which fails closed.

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
