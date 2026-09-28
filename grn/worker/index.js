// GRN & Stock Chaser — Cloudflare Worker
//
// Codemax submissions are inserted into Supabase (grn_chaser.stock_submissions) by the ingestion;
// a Supabase trigger re-checks compliance right away. This Worker does the chasing:
//
//   cron */30 * * * *   re-check, chase missing counts (outlet, their language), escalate repeat offenders
//                       (area manager + HOD), log every message in grn_chaser.chase_log
//
// Web (mounted in the Operations hub at /grn, which forwards /grn/* here):
//   GET  /api/health
//   POST /api/run      run the check + chaser now (operations team only)
//   everything else    the compliance board (./dist) — reads Supabase directly with the user's login (RLS)

import { runChaser } from './chase.js';

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function isOps(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?select=role`, {
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth }, // RLS: only their own row
  });
  if (!res.ok) return false;
  const [p] = await res.json();
  return p?.role === 'operations_team';
}

export default {
  async fetch(request, env) {
    // The app is built under /grn and the hub forwards /grn/* here: strip the prefix.
    const url = new URL(request.url);
    if (url.pathname === '/grn' || url.pathname.startsWith('/grn/')) {
      url.pathname = url.pathname.slice('/grn'.length) || '/';
      request = new Request(url, request);
    }
    const { pathname } = url;
    try {
      if (pathname === '/api/health') return json({ ok: true });
      if (pathname === '/api/run' && request.method === 'POST') {
        if (!(await isOps(request, env))) return json({ error: 'operations team only' }, 403);
        const r = await runChaser(env);
        console.log('manual run:', JSON.stringify(r));
        return json({ ok: true, ...r });
      }
    } catch (err) {
      console.error(`${pathname} failed:`, err.stack || err.message);
      return json({ error: err.message }, 500);
    }
    if (pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runChaser(env)
        .then((r) => console.log('chaser:', JSON.stringify(r)))
        .catch((err) => console.error('chaser failed:', err.stack || err.message))
    );
  },
};
