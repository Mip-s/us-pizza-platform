# US Pizza Operations platform

All US Pizza operations apps in one repository. Each folder is its own app with its own `package.json`; all of them
run together in one Cloudflare Worker (see Deploys).

Live: https://ops.mipelysium.pp.ua (also https://us-pizza-operations.fazdagroll.workers.dev).

Moving to other accounts or another address: see [MIGRATION.md](MIGRATION.md).

| Folder | App | Path | Old Worker (now a forwarder) | Old repo (don't edit app code there) |
|---|---|---|---|---|
| `hub/` | Operations hub + HOD panel, agent install files (`static/f/`), LAN device list (`lan/`) | `/` | – | us-pizza-operations |
| `uptime/` | POS Uptime Monitor (see `uptime/README.md`) | `/uptime` | `uptime-us-pizza-dashboard` | us-pizza-dashboard |
| `review/` | Review Watcher | `/review` | `review-watcher` | review_watcher_dashboard-uspizza |
| `grn/` | GRN Chaser | `/grn` | `grn-chaser` | grn-chaser-uspizza |
| `maintenance/` | Maintenance Tracker | `/maintenance` | `maintenance-tracker` | maintenance-tracker-uspizza |
| `exception/` | Exception Agent | `/exception` | `us-pizza-exception` | us-pizza-exception |
| `modal/` | Python apps on Modal (SetFit, LLM, Chronos-2), not part of the Worker: see [modal/README.md](modal/README.md) | – | – | – |

Full git history of every old repo is kept (`git log -- uptime/worker/core.js` works).

## Working on an app

```
cd uptime        # or hub, review, grn, maintenance, exception
npm ci
npm test
npm run test:worker   # uptime only: Worker + end-to-end alert tests (creates a local D1 in .wstate first)
npm run build
```

CI (`.github/workflows/checks.yml`) runs translations check, tests (incl. uptime's `test:worker`) and build for all
six apps on every push and PR.

Lint and format (repo root, after `npm ci` there): `npm run lint` checks every app and `shared/` with one
`eslint.config.js` (CI fails on errors; warnings are hints). Formatting follows `.prettierrc.json` /
`.editorconfig`: run `npm run format -- <files you changed>` (the existing code isn't mass-reformatted, so diffs stay small).

Each app folder also has its own `wrangler.jsonc`: **local dev and tests only** (`wrangler dev` / `npm run preview`
inside that folder). Never `wrangler deploy` from an app folder; the live Worker is built from the root.

## Deploys: one Worker

Everything runs in **one** Cloudflare Worker, `us-pizza-operations`, defined at the repo root:

- `worker.js` mounts each app's own Worker code (`<app>/worker/index.js`, unchanged) under its path, passes each
  timed job (cron) to its app, and gives the hub direct access to the apps where it used service bindings.
- `wrangler.jsonc` has every binding, cron and variable. Secrets are listed at its top. Change bindings there, not in
  the dashboard (each deploy rewrites them). Bindings: `DB` and `UPTIME_DB` (same D1 `us-pizza-monitoring`: uptime
  calls it DB, the hub UPTIME_DB), `PHOTOS` (R2, maintenance), `AI` (review), `REVIEW_QUEUE`.
- Review job queue `review-watcher-jobs`: this Worker is both producer and its only consumer (a queue can have
  one consumer); `worker.js` hands batches to the review app.
- `npm run build` (scripts/build-all.mjs) builds all six apps into `dist/`: hub at `/`, each app under `/<app>/`.

Timed jobs: ONE every-minute cron (free plan allows 5 per account); `worker.js` SCHEDULE decides which app is due.
The old forwarder Workers declare `"crons": []` so they hold no cron slots.

Workers Builds for `us-pizza-operations`: root directory = repo root, build command `npm run build`,
deploy command `npx wrangler deploy`.

Every merge to `main` deploys. Cloudflare preview builds for PR branches are turned off (Settings → Builds → Previews Base):
they need a `previews` block with separate preview resources in `wrangler.jsonc`. PRs are checked by GitHub CI
(each app + the `one-worker` job, which builds everything and runs `wrangler deploy --dry-run`).

### Old Workers = forwarders

The old per-app Workers (`uptime-us-pizza-dashboard`, `review-watcher`, `grn-chaser`, `maintenance-tracker`,
`us-pizza-exception`) are ~10-line forwarders in their old repos (`forwarder.js`, service binding `OPS`): they add
their `/<app>` prefix and pass the request on, so old links and bookmarks keep working. Uptime's keeps
`/api/heartbeat` unprefixed because outlet agents (Telegraf, Automate) still post heartbeats to the old uptime
address. They have no crons, storage or queue, and cost about nothing. Once every outlet is reinstalled with links to
`https://ops.mipelysium.pp.ua/api/heartbeat`, they can be deleted.

Local run (first time: `npx wrangler d1 migrations apply us-pizza-monitoring --local`): `npm ci && npm run build && npx wrangler dev` (AI needs a Cloudflare login; drop the `ai` line to test offline).

## Shared code

`shared/` holds the files every app uses: `platform.js` (Supabase URL + publishable key, VAPID public key, hub
address: the one place for account-specific browser settings), `i18n.js` (language switching), `AccountMenu.jsx` (account button; each
app passes its language picker as children), `sw.js` (push service worker), `i18n-check.mjs` (CI translations
check), and for the Workers `webpush.js` (sending Web Push, every app) and `sb-client.js` (Supabase REST client with
the service key; review, maintenance, grn, exception: each app's `worker/supabase.js` only picks its schema). **Edit them only in `shared/`.** `scripts/sync-shared.mjs` copies them into each app (git-ignored copies)
automatically on `npm ci`, `npm run build`, `npm run dev`/`start` and `npm test`, so each app still builds on its own.
Translations stay per app in `<app>/src/strings.js`.
