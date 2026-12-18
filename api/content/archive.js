// POST /api/content/archive   { ids: [...], archived: true | false }
//
// Takes published posts off the Pipeline board, or puts them back. `archived` is a flag beside
// the status, not a status: an archived post stays `published`, stays live on WordPress, and
// still appears in the Library, the Approval Log and the social pickers. Trash is different: it
// removes the post from those screens, and "Empty trash" deletes it.
//
// `updatedAt` is left alone. Several lists sort on it, and archiving a post is not an edit.

import { kv } from '../../lib/kv.js';
import { getCurrentUser, requireRole } from '../../lib/auth.js';
import { logEvent } from '../../lib/article-history.js';
import { withErrorBoundary } from '../../lib/api.js';

const MAX_IDS = 1000;
const BATCH = 10; // each record can be about 1 MB, read and written back
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function setArchived(id, archived, { store, actor, at }) {
  const item = await store.get(`content:${id}`);
  if (!item) return 'missing';
  if (Boolean(item.archived) === archived) return 'unchanged';
  if (archived && item.status !== 'published') return 'skipped';
  logEvent(item, { type: archived ? 'archive' : 'unarchive', actor, at });
  await store.set(`content:${id}`, { ...item, archived, archivedAt: archived ? at : null });
  return 'changed';
}

export async function handler(req, res, { store = kv, currentUser = getCurrentUser } = {}) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const me = await currentUser(req).catch(() => null);
  const guard = requireRole(me, 'admin', 'content');
  if (!guard.ok) return res.status(guard.status).json({ error: guard.error });

  const { ids, archived } = req.body ?? {};
  if (typeof archived !== 'boolean') return res.status(400).json({ error: 'archived must be true or false' });
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'ids must be a non-empty list' });
  if (ids.length > MAX_IDS) return res.status(400).json({ error: `At most ${MAX_IDS} ids in one request` });
  if (!ids.every((id) => typeof id === 'string' && UUID.test(id))) {
    return res.status(400).json({ error: 'Every id must be a content id' });
  }

  const actor = me.name || me.email || me.id;
  const at = new Date().toISOString();
  const result = { changed: [], unchanged: [], skipped: [], missing: [], failed: [] };
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += BATCH) {
    await Promise.all(unique.slice(i, i + BATCH).map(async (id) => {
      try {
        result[await setArchived(id, archived, { store, actor, at })].push(id);
      } catch (err) {
        // One record that cannot be saved must not hide what happened to the others.
        console.error(`[content-archive] ${id}:`, err?.message);
        result.failed.push(id);
      }
    }));
  }
  return res.json({ archived, ...result });
}

export default withErrorBoundary(handler);
