// Review Watcher — Cloudflare Worker
//
// Reviews are inserted into Supabase (review_watcher.reviews) by whatever ingests them.
// This Worker does the rest, replacing the old Supabase trigger + classify-review Edge Function:
//
//   cron */5 * * * *   classify new reviews (Modal: category + sentiment) -> review_classifications
//                      serious ones -> review_alerts + push to ops / outlet + area managers
//   cron 0 17 * * SUN  (Mon 01:00 MYT) last week's numbers -> weekly_outlet_trends
//   GET /api/health    simple check

import { classifyPending } from './classify.js';
import { buildWeeklyTrends } from './trends.js';

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export const WEEKLY_CRON = '0 17 * * SUN';

export async function runScheduled(cron, env) {
  if (cron === WEEKLY_CRON) {
    const r = await buildWeeklyTrends(env);
    console.log(`weekly trends ${r.week}: ${r.outlets} outlet(s), ${r.reviews} review(s)`);
    return r;
  }
  const r = await classifyPending(env);
  if (r.classified) console.log(`classified ${r.classified}, alerts ${r.alerts}, pushed ${r.pushed}`);
  return r;
}

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/health') return json({ ok: true });
    return json({ error: 'not found' }, 404);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runScheduled(event.cron, env).catch((err) => console.error(`cron ${event.cron} failed:`, err.stack || err.message))
    );
  },
};
