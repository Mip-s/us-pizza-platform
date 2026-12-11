// US Pizza Operations — single Cloudflare Worker
//
//   fetch      /api/heartbeat  ← Telegraf on each POS
//              /api/status     ← the React dashboard (every 30 s while the tab is visible)
//              everything else → the React app (static assets from ./build)
//   scheduled  every minute    → metadata sync + monitoring pass + Web Push
//
// Config: wrangler.jsonc (bindings, cron, vars). Secrets: SUPABASE_SERVICE_ROLE_KEY, VAPID_PRIVATE_KEY.

import { monitorAndPush } from './monitor-pass.js';
import { handleHeartbeat } from './heartbeat.js';
import { handleStatus } from './status.js';
import { sendAlertPush } from './push.js';
import { syncMetadata } from './sync.js';
import { runLanMonitor } from './lan.js';

async function tick(env) {
  const now = Date.now();
  try {
    await syncMetadata(env, now);
  } catch (err) {
    // Keep monitoring with the last good mirror if Supabase is unreachable.
    console.error('metadata sync failed:', err.message);
  }

  // one read of the outlets for both passes (D1 free plan: rows read per day are limited)
  const outlets = (await env.DB.prepare('SELECT * FROM outlets').all()).results;
  const stationSeen = new Map(); // station last_seen_at from the monitor's read, reused by the LAN pass (lan.js lanSeenAt)
  await monitorAndPush(env, now, outlets, stationSeen);
  // LAN devices (CCTV etc.): their own alert, separate from the outlet status above
  try {
    for (const a of await runLanMonitor(env.DB, now, outlets, stationSeen)) {
      try {
        await sendAlertPush(env, a);
        console.log(`lan alert: ${a.outlet.code} ${a.overall} ${a.message}`);
      } catch (err) {
        console.error('lan push failed:', err.message);
      }
    }
  } catch (err) {
    console.error('lan monitor failed:', err.message);
  }
}

export default {
  async fetch(request, env, ctx) {
    // The app is built under /uptime and the Operations hub forwards /uptime/* here.
    // Strip the prefix so /uptime/api/status -> /api/status, /uptime/assets/.. -> /assets/..
    // (/api/heartbeat without prefix keeps working for Telegraf / Automate.)
    const url = new URL(request.url);
    if (url.pathname === '/uptime' || url.pathname.startsWith('/uptime/')) {
      url.pathname = url.pathname.slice('/uptime'.length) || '/';
      request = new Request(url, request);
    }
    const { pathname } = url;
    try {
      if (pathname === '/api/heartbeat') return await handleHeartbeat(request, env, ctx);
      if (pathname === '/api/status') return await handleStatus(request, env);
    } catch (err) {
      console.error(`${pathname} failed:`, err.stack || err.message);
      return new Response(JSON.stringify({ error: 'internal error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(tick(env));
  },
};
