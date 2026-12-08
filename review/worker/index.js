// Review Watcher — Cloudflare Worker
//
// Reviews are inserted into Supabase (review_watcher.reviews) by whatever ingests them.
// This Worker does the rest (replacing the old Supabase trigger + classify-review Edge Function):
//
//   POST /api/classify  called by Supabase (trigger + pg_net) right after reviews are inserted:
//                       classify every unclassified review (Modal: category + sentiment) -> review_classifications
//                       serious ones -> review_alerts + same-day push (outlet / CS / HOD by severity)
//   queue              review-watcher-jobs: pushes + AI checks of reviews that need judgment (queue.js)
//   cron 0 17 * * SUN  (Mon 01:00 MYT) last week's numbers -> weekly_outlet_trends
//
// Web (mounted in the Operations hub at /review, which forwards /review/* here):
//   GET  /api/health
//   GET  /api/data?days=30        reviews, open alerts, weekly trends for the signed-in user's outlets
//   POST /api/alerts/:id          acknowledge / resolve an alert (+ note)
//   POST /api/trends/rebuild      rebuild weekly trends now (operations team; AI fixes included)
//   everything else               the dashboard page (./dist)

import { runScheduled } from './jobs.js';
import { handleData, handleAlertUpdate, handleClassifyWebhook, handleTrendsRebuild } from './api.js';
import { handleQueue } from './queue.js';
import { withBudget } from './net.js';

// Note: this entry file may only export the handlers (the Workers runtime rejects other exports).
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export default {
  async fetch(request, env) {
    // The app is built under /review and the hub forwards /review/* here: strip the prefix.
    const url = new URL(request.url);
    if (url.pathname === '/review' || url.pathname.startsWith('/review/')) {
      url.pathname = url.pathname.slice('/review'.length) || '/';
      request = new Request(url, request);
    }
    const { pathname } = url;

    try {
      if (pathname === '/api/health') return json({ ok: true });
      // Instant path: Supabase calls this the moment a review is inserted (trigger + pg_net).
      if (pathname === '/api/classify' && request.method === 'POST') return await handleClassifyWebhook(request, env);
      if (pathname === '/api/data' && request.method === 'GET') return await handleData(request, env);
      if (pathname === '/api/trends/rebuild' && request.method === 'POST') return await handleTrendsRebuild(request, env);
      const m = pathname.match(/^\/api\/alerts\/([0-9a-f-]{36})$/);
      if (m && request.method === 'POST') return await handleAlertUpdate(request, env, m[1]);
    } catch (err) {
      console.error(`${pathname} failed:`, err.stack || err.message);
      return json({ error: 'internal error' }, 500);
    }
    if (pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runScheduled(event.cron, withBudget(env)).catch((err) => console.error(`cron ${event.cron} failed:`, err.stack || err.message))
    );
  },

  // Cloudflare Queue consumer (pushes + AI checks), one request budget per batch
  async queue(batch, env) {
    await handleQueue(batch, env);
  },
};
