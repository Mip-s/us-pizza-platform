// Maintenance Tracker — Cloudflare Worker
//
// Mounted in the Operations hub at /maintenance (the hub forwards /maintenance/* here), so it shares
// the hub login and push subscription.
//
//   GET /api/health   simple check
//   /api/photos       fault photos in R2 (worker/photos.js): upload, view (login + row-level security), cron cleanup
//   everything else   the dashboard page (./dist)
//   cron */5 * * * *  the chaser (worker/chase.js): chase technicians on urgent faults (paused while the outlet is closed),
//                     Central Kitchen (stock at risk / back working), ops follow-ups, outlet "is it fixed?" + auto-close.
//
// The page reads and writes Supabase (schema maintenance_tracker) with the user's own session;
// row-level security limits outlet/area managers to their outlets and lets only the operations team
// approve, assign and close faults.

import { runChaser } from './chase.js';
import { handlePhotos, cleanupUploads } from './photos.js';

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export default {
  async fetch(request, env) {
    // The app is built under /maintenance and the hub forwards /maintenance/* here: strip the prefix.
    const url = new URL(request.url);
    if (url.pathname === '/maintenance' || url.pathname.startsWith('/maintenance/')) {
      url.pathname = url.pathname.slice('/maintenance'.length) || '/';
      request = new Request(url, request);
    }
    if (url.pathname === '/api/health') return json({ ok: true });
    if (url.pathname === '/api/photos' || url.pathname.startsWith('/api/photos/')) return handlePhotos(request, env, url.pathname);
    if (url.pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runChaser(env)
        .then((r) => console.log('maintenance chaser:', JSON.stringify(r)))
        .catch((err) => console.error('maintenance chaser failed:', err.stack || err.message))
    );
    ctx.waitUntil(
      cleanupUploads(env)
        .then((r) => r.cleaned && console.log('photo cleanup:', JSON.stringify(r)))
        .catch((err) => console.error('photo cleanup failed:', err.stack || err.message))
    );
  },
};
