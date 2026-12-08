# US Pizza Operations platform

All US Pizza operations apps in one repository. Each folder is its own app with its own `package.json`; all of them
run together in one Cloudflare Worker (see Deploys).

| Folder | App | Cloudflare Worker | Hub path | Was repo |
|---|---|---|---|---|
| `hub/` | Operations hub + HOD panel, agent install files (`static/f/`), LAN device list (`lan/`) | `us-pizza-operations` | `/` | us-pizza-operations |
| `uptime/` | POS Uptime Monitor (see `uptime/README.md`) | `uptime-us-pizza-dashboard` | `/uptime` | us-pizza-dashboard |
| `review/` | Review Watcher | `review-watcher` | `/review` | review_watcher_dashboard-uspizza |
| `grn/` | GRN Chaser | `grn-chaser` | `/grn` | grn-chaser-uspizza |
| `maintenance/` | Maintenance Tracker | `maintenance-tracker` | `/maintenance` | maintenance-tracker-uspizza |
| `exception/` | Exception Agent | `us-pizza-exception` | `/exception` | us-pizza-exception |

Full git history of every old repo is kept (`git log -- uptime/worker/core.js` works).

## Working on an app

```
cd uptime        # or hub, review, grn, maintenance, exception
npm ci
npm test
npm run build
```

CI (`.github/workflows/checks.yml`) runs translations check, tests and build for all six apps on every push and PR.

## Deploys: one Worker

Everything runs in **one** Cloudflare Worker, `us-pizza-operations`, defined at the repo root:

- `worker.js` mounts each app's own Worker code (`<app>/worker/index.js`, unchanged) under its path, passes each
  timed job (cron) to its app, and gives the hub direct access to the apps where it used service bindings.
- `wrangler.jsonc` has every binding (D1, R2, AI, queue), cron and variable. Secrets are listed at its top.
- `npm run build` (scripts/build-all.mjs) builds all six apps into `dist/`: hub at `/`, each app under `/<app>/`.

Timed jobs: ONE every-minute cron (free plan allows 5 per account); `worker.js` SCHEDULE decides which app is due.
The old forwarder Workers declare `"crons": []` so they hold no cron slots.

Workers Builds for `us-pizza-operations`: root directory = repo root, build command `npm run build`,
deploy command `npx wrangler deploy`.

The old per-app Workers (`uptime-us-pizza-dashboard`, `review-watcher`, ...) only forward to this Worker, so old
addresses keep working (outlet agents post heartbeats to the uptime one).

Local run (first time: `npx wrangler d1 migrations apply us-pizza-monitoring --local`): `npm ci && npm run build && npx wrangler dev` (AI needs a Cloudflare login; drop the `ai` line to test offline).

## Shared code

`src/i18n.js` and `AccountMenu` are copied into every app ("same file in every repo"). Now that they sit in one
repo, they can move to a shared folder later; until then, change all copies together.
