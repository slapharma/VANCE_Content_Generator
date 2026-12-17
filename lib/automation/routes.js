const rules = { GET: 'session', POST: 'session', PATCH: 'session', DELETE: 'session' };
const jobs = { '*': 'session' };
const oauth = { GET: 'admin', DELETE: 'admin' };

// An empty second segment selects the collection. A wildcard covers IDs or sub-routes.
export const routeTable = {
  rules: { '': rules, '*': rules },
  jobs: { '': jobs, '*': jobs },
  'sources-list': { '': { POST: 'session' } },
  bibliography: {
    '': { GET: 'session', POST: 'session' },
    search: { POST: 'session' },
    verify: { POST: 'session' },
    '*': { GET: 'session', POST: 'session', PATCH: 'session', DELETE: 'session' },
  },
  'telegram-test': { '': { POST: 'session' } },
  auth: {
    status: { GET: 'session' },
    config: { POST: 'admin' },
    google: oauth,
    dropbox: oauth,
    '*': { GET: 'admin', POST: 'admin', DELETE: 'admin' },
  },
  run: { '': { GET: 'cron', POST: 'session' } },
  // GET is public for the uptime monitors. The writes are gated here too, so a later edit of
  // logs.js cannot open them. logs.js keeps its own checks as a second layer.
  logs: { '': { GET: 'public', POST: 'session', DELETE: 'admin' } },
  approve: { '': { GET: 'public', POST: 'public' } },
  telegram: { '': { POST: 'webhook' } },
};

export function policyFor([first, second], method) {
  if (!method || method === 'OPTIONS' || method === 'HEAD' || !Object.hasOwn(routeTable, first)) return;
  const routes = routeTable[first];
  const segment = second || '';
  const methods = Object.hasOwn(routes, segment) ? routes[segment] : second && routes['*'];
  if (methods) return Object.hasOwn(methods, method) ? methods[method] : methods['*'];
}
