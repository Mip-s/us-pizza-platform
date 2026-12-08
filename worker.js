// One Cloudflare Worker for the whole platform (us-pizza-operations).
//
// Each app keeps its own Worker code in its folder, unchanged. This file mounts them all in one Worker:
//   /uptime/*  /review/*  /maintenance/*  /grn/*  /exception/*  -> that app (it strips its own prefix)
//   /api/heartbeat                                               -> uptime (outlet agents post here)
//   everything else                                              -> the hub
// The hub used to reach the apps through service bindings (env.UPTIME.fetch ...); here those names point
// straight at the app code, so the hub needs no change. Timed jobs and the review queue are passed to the
// app that owns them.
//
// Static files: dist/ = hub build at the root, each app's build under its prefix (scripts/build-all.mjs).
import hub from './hub/worker/index.js';
import uptime from './uptime/worker/index.js';
import review from './review/worker/index.js';
import maintenance from './maintenance/worker/index.js';
import grn from './grn/worker/index.js';
import exception from './exception/worker/index.js';

const HAS_EXT = /\/[^/]*\.[A-Za-z0-9]+$/;

// The apps ask for their files without the prefix (/assets/x.js, /). Serve them from dist/<prefix>/,
// and send page routes (no file extension) to that app's index.html, like a single-page app.
const assetsUnder = (env, prefix) => ({
  fetch(input, init) {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    url.pathname = prefix + (HAS_EXT.test(url.pathname) ? url.pathname : '/'); // '/' = that folder's index.html
    return env.ASSETS.fetch(new Request(url, req));
  },
});

// Cron schedule -> app (must match "triggers.crons" in wrangler.jsonc)
const CRONS = {
  '* * * * *': 'uptime',
  '*/5 * * * *': 'maintenance',
  '*/30 * * * *': 'grn',
  '0 17 * * SUN': 'review',
};

function mount(env, ctx) {
  const app = (mod, prefix) => {
    const appEnv = { ...env, ASSETS: assetsUnder(env, prefix) };
    return { mod, env: appEnv, fetch: (req) => mod.fetch(req, appEnv, ctx) };
  };
  const apps = {
    uptime: app(uptime, '/uptime'),
    review: app(review, '/review'),
    maintenance: app(maintenance, '/maintenance'),
    grn: app(grn, '/grn'),
    exception: app(exception, '/exception'),
  };
  const hubEnv = {
    ...env,
    UPTIME: apps.uptime,
    REVIEW: apps.review,
    MAINTENANCE: apps.maintenance,
    GRN: apps.grn,
    EXCEPTION: apps.exception,
  };
  return { apps, hubEnv };
}

export default {
  async fetch(request, env, ctx) {
    const { apps, hubEnv } = mount(env, ctx);
    const { pathname } = new URL(request.url);
    if (pathname === '/api/heartbeat') return apps.uptime.fetch(request);
    return hub.fetch(request, hubEnv, ctx);
  },

  async scheduled(event, env, ctx) {
    const { apps } = mount(env, ctx);
    const name = CRONS[event.cron];
    if (!name) return console.error(`no app for cron "${event.cron}"`);
    const a = apps[name];
    await a.mod.scheduled(event, a.env, ctx);
  },

  async queue(batch, env, ctx) {
    const { apps } = mount(env, ctx);
    await apps.review.mod.queue(batch, apps.review.env, ctx);
  },
};
