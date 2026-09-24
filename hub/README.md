# US Pizza Operations hub

Landing page with a button for each operations dashboard. React (Vite) app served by a
Cloudflare Worker. No login yet.

| Module | Status |
|---|---|
| POS Uptime Monitor | Live → links to the uptime Worker |
| Review Watcher | Coming soon (placeholder at `/review`) |
| Maintenance Tracker | Coming soon (`/maintenance`) |
| GRN & Stock Chaser | Coming soon (`/grn`) |

## Commands
```
npm install        # once
npm run dev        # local dev server with hot reload (http://localhost:5173)
npm run preview    # build + run the real Worker locally (http://localhost:8787)
npm run deploy     # build + deploy to Cloudflare
```

## Layout
| Path | What |
|---|---|
| `src/modules.jsx` | The list of dashboards. Set `url` when one goes live. |
| `src/pages/Hub.jsx` | Home grid (metrics row goes here later) |
| `src/pages/ModulePage.jsx` | "Coming soon" page / redirect for live modules |
| `src/components/` | Layout (header/footer), ModuleCard |
| `src/styles.css` | Styles (same palette as the uptime dashboard) |
| `static/` | Logo + manifest, copied to the site root |
| `worker/index.js` | Worker: `/api/*` endpoints (only `/api/health` now), everything else → app |
| `wrangler.jsonc` | Cloudflare config |

## Planned
- **Login:** Supabase auth (same accounts as the uptime monitor); filter cards by `allowedRoles`.
- **Metrics:** bind the uptime D1 database in `wrangler.jsonc`, add `/api/summary` in
  `worker/index.js`, show it on the hub.
