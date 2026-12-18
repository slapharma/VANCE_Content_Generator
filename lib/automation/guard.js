import { timingSafeEqual } from 'node:crypto';
import { getCurrentUser, requireRole } from '../auth.js';

export async function authorize(req, policy, { currentUser = getCurrentUser, env = process.env } = {}) {
  if (policy === 'public' || policy === 'webhook') return { ok: true };

  if (policy === 'session' || policy === 'admin') {
    const user = await currentUser(req);
    return policy === 'admin' ? requireRole(user, 'admin') : requireRole(user, 'admin', 'content');
  }

  if (policy === 'cron') {
    const secret = env.CRON_SECRET;
    const header = req.headers?.authorization;
    if (secret && typeof header === 'string') {
      const expected = Buffer.from(`Bearer ${secret}`);
      const supplied = Buffer.from(header);
      if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) return { ok: true };
    }
  }

  return requireRole(null);
}
