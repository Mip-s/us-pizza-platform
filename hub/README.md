# US Pizza Operations hub

Landing page with a button for each operations dashboard. React (Vite) app served by a
Cloudflare Worker. Login required: **operations team only** (Supabase, same accounts as the
uptime monitor). Other roles see a "No access" page with a link to the uptime monitor.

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
| `src/auth.jsx` | Login state + role check. Allowed roles: `HUB_ROLES` |
| `src/supabase.js` | Supabase client (public URL + publishable key only) |
| `src/pages/Login.jsx`, `NoAccess.jsx` | Sign-in and no-access screens |
| `src/modules.jsx` | The list of dashboards. Set `url` when one goes live. |
| `src/pages/Hub.jsx` | Home grid (metrics row goes here later) |
| `src/pages/ModulePage.jsx` | "Coming soon" page / redirect for live modules |
| `src/components/` | Layout (header/footer), ModuleCard |
| `src/styles.css` | Styles (same palette as the uptime dashboard) |
| `static/` | Logo + manifest, copied to the site root |
| `worker/index.js` | Worker: `/api/*` endpoints (only `/api/health` now), everything else → app |
| `wrangler.jsonc` | Cloudflare config |

## Planned
- **Alerts in the hub:** service worker + "Enable alerts" with the uptime monitor's VAPID public key.
- **Per-card roles:** filter cards by `allowedRoles` once other roles are let in.
- **Metrics:** bind the uptime D1 database in `wrangler.jsonc`, add `/api/summary` in
  `worker/index.js`, show it on the hub.

## Security note
Only public values go in `src/` (it becomes public JavaScript). The Supabase secret key belongs
only in Cloudflare Worker secrets, for future `/api` endpoints.
