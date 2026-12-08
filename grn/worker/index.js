// GRN Chaser — Cloudflare Worker
//
// Operations upload the Codemax Purchases Analysis General on the board (POST /api/import); every PO due needs a GRN
// (Supabase grn_chaser.run_compliance). This Worker does the chasing:
//
//   after an upload     (POST /api/run) remind outlet managers (their language), escalate repeat offenders
//                       (area manager + HOD); then (POST /api/summaries) the area manager summary; every message
//                       logged in grn_chaser.chase_log. Each call stays under Cloudflare's 50-request cap.
//   cron */30 * * * *   re-check only (board stays current) + remind ops to upload (11:00 / 16:00). No chasing.
//
// Web (mounted in the Operations hub at /grn, which forwards /grn/* here):
//   GET  /api/health
//   POST /api/run        run the check + chaser now (operations team only); `remaining` > 0 = call again
//   POST /api/summaries  area managers' daily summary (after /api/run); `remaining` > 0 = call again
//   POST /api/import   upload a Purchases Analysis (parsed in the page) — operations team only
//   everything else    the compliance board (./dist) — reads Supabase directly with the user's login (RLS)

import { runChaser, remindUploads, sendSummaries } from './chase.js';
import { handleImport, HttpError } from './import.js';
import { sb } from './supabase.js';

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// The signed-in user if they are in the operations team, else null
async function opsUser(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const headers = { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth };
  const [uRes, pRes] = await Promise.all([
    fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers }),
    fetch(`${env.SUPABASE_URL}/rest/v1/profiles?select=role`, { headers }), // RLS: only their own row
  ]);
  if (!uRes.ok || !pRes.ok) return null;
  const [p] = await pRes.json();
  return p?.role === 'operations_team' ? await uRes.json() : null;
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
        if (!(await opsUser(request, env))) return json({ error: 'operations team only' }, 403);
        // Run after an upload ("Upload and chase"): reminders + escalations. As much as fits in one Worker run's
        // request cap; `remaining` > 0 -> the board calls again. The area managers' summary is its own request below.
        const r = await runChaser(env);
        console.log('run after upload:', JSON.stringify(r));
        return json({ ok: true, ...r });
      }
      if (pathname === '/api/summaries' && request.method === 'POST') {
        if (!(await opsUser(request, env))) return json({ error: 'operations team only' }, 403);
        // The area managers' daily summary, after the chasing above (same "Upload and chase")
        const s = await sendSummaries(env);
        console.log('summaries after upload:', JSON.stringify(s));
        return json({ ok: true, ...s });
      }
      if (pathname === '/api/import' && request.method === 'POST') {
        const user = await opsUser(request, env);
        if (!user) return json({ error: 'operations team only' }, 403);
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ error: 'body must be JSON' }, 400);
        }
        const r = await handleImport(body, user, env);
        console.log('import:', body.file_name, JSON.stringify(r));
        return json({ ok: true, ...r });
      }
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(`${pathname} failed:`, err.stack || err.message);
      return json({ error: err.message }, 500);
    }
    if (pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    // No chasing on the timer (6/10): outlets are only chased right after ops upload a report ("Upload and chase",
    // POST /api/run). The timer just re-checks so a PO turns "missing" on the board by calendar days — no pushes.
    ctx.waitUntil(
      sb(env).rpc('run_compliance', {})
        .then(() => console.log('re-check done'))
        .catch((err) => console.error('re-check failed:', err.stack || err.message))
    );
    // operations: nothing uploaded today -> reminder (11:00, again 16:00 MYT)
    ctx.waitUntil(
      remindUploads(env)
        .then((r) => r.upload_reminders && console.log('upload reminder:', JSON.stringify(r)))
        .catch((err) => console.error('upload reminder failed:', err.stack || err.message))
    );
  },
};
