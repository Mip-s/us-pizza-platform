# Moving the platform to company accounts

What in this platform is tied to a personal account, where it is set, and how to bring it up on new accounts.
The longer plan (other systems: Modal, AWS, Omada, domains, people) is in the project files:
`migration/US_Pizza_account_migration_plan.md`.

Check the settings at any time: `npm run check:config` (also runs in CI) and `npm run outlet-hosts`.
`npm run account-refs` lists every file that still names a personal account or address (`fazdagroll` workers.dev,
`mipelysium.pp.ua`, the `mip-s` Modal workspace, the Supabase project ref), grouped into live config, outlet files,
scripts and docs. Live config is only the root `wrangler.jsonc` vars, `shared/platform.js` and `hub/static/nav.js`
(plus the local-dev copies in `*/wrangler.jsonc`, which `check:config` keeps equal to the root).

## 1. What is account-bound, and where it is set

| Thing | Today | Set in |
|---|---|---|
| Cloudflare Worker `us-pizza-operations` (hub + all apps, one cron) | mip's Cloudflare account, built by Workers Builds from this repo's root | `wrangler.jsonc`, `worker.js` |
| D1 `us-pizza-monitoring` | id `2d96bd1e-…` | `wrangler.jsonc` (bindings `DB` and `UPTIME_DB`, same id twice); schema = `uptime/migrations/` |
| R2 `us-pizza-maintenance-photos`, Queue `review-watcher-jobs`, Workers AI | same account | `wrangler.jsonc` |
| Addresses | `us-pizza-operations.fazdagroll.workers.dev`, `ops.mipelysium.pp.ua`, `uptime.mipelysium.pp.ua` | Cloudflare dashboard (custom domains); `HUB_URL` in `shared/platform.js` |
| Old per-app Workers (forwarders) | `uptime-us-pizza-dashboard`, `review-watcher`, `grn-chaser`, `maintenance-tracker`, `us-pizza-exception` (code in the old repos) | Old repos. **`uptime-us-pizza-dashboard.fazdagroll.workers.dev` still receives the heartbeats of almost every outlet** |
| Supabase project | ref `yqigynppqmhmsohwrdof` in mip's org | browser: `shared/platform.js`; Worker: `wrangler.jsonc` vars; `hub/static/nav.js` (plain script, checked by CI) |
| Supabase → Worker call | function `review_watcher.notify_classify_worker` posts to `https://us-pizza-operations.fazdagroll.workers.dev/review/api/classify` | Supabase SQL (not in this repo) |
| Modal endpoints | workspace `mip-s` (SetFit, LLM, Chronos-2); source in [`modal/`](modal/README.md) | `wrangler.jsonc` vars `SETFIT_API_URL`, `MODAL_LLM_URL`, `MODAL_URL` |
| Outlet agent files | 59 outlets post to the old uptime forwarder; KD + Taman Connaught use `uptime.mipelysium.pp.ua` | `hub/static/f/2g9br4/<Outlet>/<Device>/` (telegraf.conf, install.cmd, *.flo) |
| GitHub | `Mip-s/us-pizza-platform` (+ old repos holding the forwarders) | GitHub; Workers Builds connection in Cloudflare |

The per-app `*/wrangler.jsonc` files are for local `wrangler dev` only and are never deployed (the per-app
`deploy` scripts were removed so nobody overwrites the live Worker with one app).

## 2. Secrets (names only, never paste values in chat)

Set on the Worker (Cloudflare → Worker → Settings → Variables and Secrets, or `npx wrangler secret put NAME`):

| Secret | Used by | Where the value comes from |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | all apps | Supabase → Project settings → API keys (secret key) |
| `VAPID_PRIVATE_KEY` | push in uptime, review, maintenance, grn, exception | the existing key pair. **Keep the same pair**, or every phone must turn alerts on again |
| `CLASSIFY_WEBHOOK_SECRET` | review (`/review/api/classify`) | must equal Supabase Vault secret `review_watcher_webhook_secret` |
| `SETFIT_API_KEY` | review | Modal secret `setfit-api-key` (env `SETFIT_API_KEY`) |
| `MODAL_LLM_KEY` | review | Modal secret `review-llm-api-key` (env `LLM_API_KEY`) |
| `EXCEPTION_API_KEY` | exception | Modal secret `exception-api-key` |

Supabase Vault also holds `service_role_key` (used by database functions). Re-set it if the key changes.

## 3. Supabase pieces that live outside this repo

- Schema history: 91 migrations are recorded in the project (`supabase_migrations`, up to 23/11/2026); the
  `*/supabase/*.sql` files in this repo are the per-app copies and are not complete (some fixes were run in the SQL
  editor). For a new project, take a full schema dump instead: `npx supabase db dump --schema-only` (plus
  `--data-only` for data), with the database password.
- Easiest path: **transfer the project to a company Supabase org** (Project settings → General → Transfer). The URL
  and keys stay the same, so nothing in this repo changes.
- `review_watcher.notify_classify_worker` (hard-coded classify URL), Vault secrets above, pg_cron job
  `notifications-cleanup` (10 19 * * *), Auth settings (Site URL, redirect URLs, email templates/SMTP) and the
  exposed schemas list (Data API) must be checked or re-made if the project is recreated or the hub address changes.

## 4. Standing up the Worker on a new Cloudflare account

```
npx wrangler login                                   # as the company account
npx wrangler d1 create us-pizza-monitoring           # put the new id in wrangler.jsonc (DB and UPTIME_DB)
npx wrangler d1 migrations apply us-pizza-monitoring --remote
npx wrangler r2 bucket create us-pizza-maintenance-photos
npx wrangler queues create review-watcher-jobs
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY    # ...and each secret in section 2
npm ci && npm run deploy
```

Data: `npx wrangler d1 export us-pizza-monitoring --remote --output old.sql` on the old account, then
`npx wrangler d1 execute us-pizza-monitoring --remote --file old.sql` on the new one (it is mostly live state, so
starting empty also works; alert history would be lost). R2 photos: copy with rclone (S3 API) between accounts.

Then: connect Workers Builds to the repo (root directory = repo root, build `npm run build`, deploy
`npx wrangler deploy`), add the custom domain, and turn the old account's cron off (delete or stop the old Worker) so
the cron does not run twice. The free plan's limits are per account: 5 crons, D1 5M rows read and 100k rows written
per day.

## 5. Modal apps (SetFit, LLM, Chronos-2)

Source, deploy commands and secret names are in [`modal/`](modal/README.md). Deploy each to the company Modal
workspace, then update the three URLs in `wrangler.jsonc` and the matching Worker secrets. **Before the old
workspace closes, copy the trained SetFit models out of the Modal Volume `review-watcher-models`** (they exist
nowhere else; steps in `modal/review-setfit/README.md`).

## 6. Changing addresses

1. Browser side: edit `shared/platform.js` (`HUB_URL`, and the Supabase values if the project changes), then
   `wrangler.jsonc` vars and `hub/static/nav.js` to match. `npm run check:config` lists anything that disagrees.
2. Supabase: update the URL in `review_watcher.notify_classify_worker`.
3. Outlets: `npm run outlet-hosts` shows what each outlet's files point at. To repoint:
   `python3 hub/scripts/set_outlet_host.py --heartbeat https://NEW --files https://NEW`, merge, then reinstall
   each outlet (install.cmd on Windows POS, flows from the Automate setup page on Android). Point them at a domain
   the company controls, so later moves need no reinstall: the domain's zone moves with the account instead.
