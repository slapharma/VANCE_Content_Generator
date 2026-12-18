import { kv } from '../../lib/kv.js';
import { slimFactCheck } from '../../lib/factcheck/slim.js';
import { assertFactChecked } from '../../lib/factcheck/enforce.js';

export function validateScheduleDate(dateStr) {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) throw new Error('invalid date');
  if (d <= new Date()) throw new Error('scheduled date must be in the future');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { contentId, scheduledAt } = req.body;
  try { validateScheduleDate(scheduledAt); } catch (e) { return res.status(400).json({ error: e.message }); }

  const item = await kv.get(`content:${contentId}`);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (!['approved', 'scheduled'].includes(item.status)) {
    return res.status(400).json({ error: 'Content must be approved before scheduling' });
  }

  // Fact-check gate (Phase 5a), before anything is written. In 'off' and 'shadow' mode it never refuses.
  const gate = await assertFactChecked(item, { target: 'scheduled' });
  if (!gate.ok) return res.status(409).json({ error: 'fact_check_required', reason: gate.reason });

  const updated = { ...item, status: 'scheduled', scheduledAt, updatedAt: new Date().toISOString() };
  await kv.set(`content:${contentId}`, updated);
  // This route has no sign-in check. The full fact-check report holds quotes from the source,
  // so the response carries only the short form. The stored item keeps the full report.
  // The fact-check history names people, so it is left out here too.
  const { factCheckHistory: _history, ...open } = updated;
  return res.json(open.factCheck ? { ...open, factCheck: slimFactCheck(open.factCheck, open) } : open);
}
