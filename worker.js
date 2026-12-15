// One Cloudflare Worker for the whole platform (us-pizza-operations).
//
// Each app keeps its own Worker code in its folder, unchanged. This file mounts them all in one Worker:
//   /uptime/*  /review/*  /maintenance/*  /grn/*  /exception/*  -> that app (it strips its own prefix)
//   /api/heartbeat                                               -> uptime (outlet agents post here)
//   everything else                                              -> the hub
// The hub used to reach the apps through service bindings (env.UPTIME.fetch ...); here those names point
// straight at the app code, so the hub needs no change. One every-minute cron runs each app's timed job when
// it is due (SCHEDULE below); the review queue goes to review.
//
// Static files: dist/ = hub build at the root, each app's build under its prefix (scripts/build-all.mjs).
import hub from './hub/worker/index.js';
import uptime from './uptime/worker/index.js';
import review from './review/worker/index.js';
import maintenance from './maintenance/worker/index.js';
import grn from './grn/worker/index.js';
import exception from './exception/worker/index.js';
import { withSecurityHeaders } from './shared/security-headers.js';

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

// Timed jobs. The free plan allows only 5 cron triggers per ACCOUNT, so this Worker uses ONE ("* * * * *",
// wrangler.jsonc) and decides here which apps are due this minute (UTC). Each app gets the cron string it used
// to have, so its own code is unchanged.
const SCHEDULE = [
  ['uptime', '* * * * *', () => true],
  ['maintenance', '*/5 * * * *', (d) => d.getUTCMinutes() % 5 === 0],
  ['grn', '*/30 * * * *', (d) => d.getUTCMinutes() % 30 === 0],
  ['review', '0 17 * * SUN', (d) => d.getUTCDay() === 0 && d.getUTCHours() === 17 && d.getUTCMinutes() === 0],
];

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
    // every answer gets the browser security headers (shared/security-headers.js)
    if (pathname === '/api/heartbeat') return withSecurityHeaders(await apps.uptime.fetch(request));
    return withSecurityHeaders(await hub.fetch(request, hubEnv, ctx));
  },

  async scheduled(event, env, ctx) {
    const { apps } = mount(env, ctx);
    const at = new Date(event.scheduledTime);
    const due = SCHEDULE.filter(([, , isDue]) => isDue(at));
    // run the due apps side by side; one failing doesn't stop the others
    const results = await Promise.allSettled(
      due.map(([name, cron]) => apps[name].mod.scheduled({ cron, scheduledTime: event.scheduledTime }, apps[name].env, ctx))
    );
    results.forEach((r, i) => r.status === 'rejected' && console.error(`cron for ${due[i][0]} failed:`, r.reason?.stack || r.reason));
  },

  async queue(batch, env, ctx) {
    const { apps } = mount(env, ctx);
    await apps.review.mod.queue(batch, apps.review.env, ctx);
  },
};
