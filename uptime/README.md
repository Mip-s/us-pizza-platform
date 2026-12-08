# US Pizza POS Uptime Monitor

Shows whether each outlet's POS, KDS, SOK and order screens (plus LAN devices such as CCTV and printers) are up,
and sends a push alert when something goes down while the outlet is open.

- Live: https://ops.mipelysium.pp.ua/uptime (inside the Operations hub) or https://uptime.mipelysium.pp.ua
- Runs inside the root Worker `us-pizza-operations` (page, API and the every-minute cron; see the root README).
  Every merge to `main` deploys. The old `uptime-us-pizza-dashboard` Worker only forwards (outlets still post heartbeats there).

## How it works

```
Outlet devices                         Cloudflare Worker (worker/)                     People
--------------                         ---------------------------                     ------
Windows POS: Telegraf + lan.ps1  ──►  POST /api/heartbeat ─► D1 station_state, lan_state
Android POS: Automate flows      ──►        (heartbeat.js)
                                       cron every minute (index.js):
Supabase (source of truth)       ──►    sync.js      outlets, stations, tokens ─► D1 mirror (only when changed)
  public.outlets                         core.js      silent > 11 min = suspected, +1 min = confirmed
  uptime.outlet_stations                              ─► alerts + downtime_log ─► push.js ─► phones
  uptime.heartbeat_tokens                lan.js       LAN devices: separate alert after 5 min
                                       GET /api/status (status.js) ◄── dashboard page (src/App.jsx), every 30 s
```

- **Supabase** holds what should exist (outlets, opening hours, stations, tokens, users and roles).
  Edit outlets or stations there; the Worker copies them to D1 within 5 minutes.
- **D1** (`us-pizza-monitoring`) holds the live state: latest heartbeat per station, alerts, downtime history.
- Agent install files (install.cmd, telegraf.conf, lan.ps1, Automate flows) live in the **us-pizza-operations**
  repo (`static/f/2g9br4/<Outlet>/`, LAN device list in `lan/lan_devices.csv`).

## Rules in one paragraph

A station is `normal` while it reports. Silent for more than 11 minutes = `suspected`; still silent 1 minute later =
`confirmed` (down, alert sent). If it went quiet within 30 minutes before closing time it is `closed_early` instead
(blue, no alert). While an outlet is closed no new outages start, but recoveries still clear. LAN devices never change
the outlet status; they get their own alert after 5 minutes down. All the numbers are in `worker/config.js`.

## Where things are

| File | What it does |
|---|---|
| `worker/config.js` | **Settings**: timings, paused devices/stations, hide Singapore. Start here for small changes. |
| `worker/index.js` | Routes requests, runs the cron. |
| `worker/heartbeat.js` | Receives agent heartbeats (token-checked) and saves station + LAN state. |
| `worker/core.js` | The monitoring rules, outlet roll-up and alert wording. |
| `worker/monitor-pass.js` | One monitoring pass + push (cron, and straight away when a down station reports again). |
| `worker/lan.js` | LAN device alerts. |
| `worker/lan-batch.js` | Kota Damansara's Android LAN check: last IP octet → device name. |
| `worker/lan-names.js`, `lan-macs.js` | Names / MACs for outlets still on older agent configs. Keep in step with `lan_devices.csv`. |
| `worker/status.js` | `/api/status` for the page: checks the Supabase login, returns only outlets the user may see. |
| `worker/sync.js` | Supabase → D1 mirror. |
| `worker/push.js`, `push-i18n.js` | Web Push and its wording in English, Malay, Chinese, Burmese. |
| `worker/displayCodes.js` | Zeoniq codes shown on screen (internal codes stay the old FeedMe ones). |
| `src/App.jsx` | Sign-in and access; the dashboard itself is `src/components/Dashboard.jsx`. `src/strings.js` = page translations. |
| `migrations/` | D1 schema. New change = new numbered file, apply with `wrangler d1 migrations apply`. |
| `supabase/`, `pos-agent/` | One-off setup scripts and the original agent guide, kept for reference. |

## Common changes

- **Add/remove an outlet or station**: edit Supabase (`public.outlets.monitored`, `uptime.outlet_stations`). No code.
- **Pause a device or station for now**: add it to `PAUSED_LAN` / `PAUSED_STATIONS` in `worker/config.js`.
- **New LAN device or new IP**: edit `lan/lan_devices.csv` in us-pizza-operations, regenerate, rerun the outlet's
  install.cmd (Windows) or re-import the LAN check flow (Android).
- **Change alert timing**: `CONFIG` in `worker/config.js`.

## Running and testing

```
npm ci
npm run test:worker      # worker rules, 44 tests. First time only, create the local DB:
                         #   npx wrangler d1 migrations apply us-pizza-monitoring --local --persist-to .wstate
npm test                 # page tests (Vitest)
npm run dev              # page only, hot reload (Vite; API calls go to a local Worker on :8787)
npm run build            # what Workers Builds runs
npm run dev:worker       # local Worker + page (copy dev.vars.example to .dev.vars for the cron sync)
```

Secrets (Worker → Settings → Variables and Secrets): `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`.

## Free-tier limits to watch

- **D1: 5M rows read / day, 100k rows written / day** (reset 8 AM Malaysia time). If every station stops updating at
  once, check rows read on the Cloudflare D1 Metrics page first: on 7/12 the limit was hit and monitoring froze
  overnight. The page polls only every 30 s and only while visible for this reason, and sync only writes on change.
- Workers Free: 100k requests / day.
