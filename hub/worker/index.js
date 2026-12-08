// US Pizza Operations hub — Worker
//   /api/health     -> simple check
//   /api/hod        -> HOD Operations outlet health
//   /api/stats      -> live line on each hub card, in the user's own scope (worker/stats.js)
//   /api/freshness  -> when each part last ran (operations only, worker/freshness.js)
//   /api/admin/*    -> user admin (admin@uspizza.com only)
//   /uptime, /uptime/* -> POS Uptime Monitor Worker (service binding UPTIME), same site = shared login
//   /review, /review/* -> Review Watcher Worker (service binding REVIEW)
//   /maintenance, /maintenance/* -> Maintenance Tracker Worker (service binding MAINTENANCE)
//   /grn, /grn/* -> GRN & Stock Chaser Worker (service binding GRN)
//   /exception, /exception/* -> Exception Agent Worker (service binding EXCEPTION)
//   everything else -> the React app (./dist)

import { handleHod } from './hod.js';
import { handleStats } from './stats.js';
import { handleFreshness } from './freshness.js';
import { handleAdmin } from './admin.js';

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    // Mounted dashboards: forwarded as-is; the uptime Worker strips the /uptime prefix itself.
    if (pathname === '/uptime' || pathname.startsWith('/uptime/')) return env.UPTIME.fetch(request);
    if (pathname === '/review' || pathname.startsWith('/review/')) return env.REVIEW.fetch(request);
    if (pathname === '/maintenance' || pathname.startsWith('/maintenance/')) return env.MAINTENANCE.fetch(request);
    if (pathname === '/grn' || pathname.startsWith('/grn/')) return env.GRN.fetch(request);
    if (pathname === '/exception' || pathname.startsWith('/exception/')) return env.EXCEPTION.fetch(request);

    try {
      if (pathname === '/api/health') return json({ ok: true });
      if (pathname === '/api/hod') return await handleHod(request, env);
      if (pathname === '/api/stats') return await handleStats(request, env);
      if (pathname === '/api/freshness') return await handleFreshness(request, env);
      if (pathname.startsWith('/api/admin/')) return await handleAdmin(request, env, pathname);
    } catch (err) {
      console.error(`${pathname} failed:`, err.stack || err.message);
      return json({ error: 'internal error' }, 500);
    }

    if (pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
