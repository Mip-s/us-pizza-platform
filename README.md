# US Pizza Operations platform

All US Pizza operations apps in one repository. Each folder is its own app with its own `package.json` and
Cloudflare Worker, deployed by Workers Builds when `main` changes inside that folder.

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

## Deploys (Cloudflare Workers Builds)

Each Worker is connected to this repo with:

- **Root directory**: the app's folder (e.g. `uptime`)
- **Build watch paths**: `uptime/*` (so a change in one app doesn't redeploy the others)
- Build / deploy commands: unchanged from before (`npm run build`, `npx wrangler deploy`)

## Shared code

`src/i18n.js` and `AccountMenu` are copied into every app ("same file in every repo"). Now that they sit in one
repo, they can move to a shared folder later; until then, change all copies together.
