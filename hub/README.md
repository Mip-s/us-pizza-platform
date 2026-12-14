# US Pizza Operations hub

Landing page with a button for each operations dashboard. React (Vite) app served by a
Cloudflare Worker. Login required (Supabase, same accounts as the uptime monitor); what you
see depends on your role.

| Module | Path | Code |
|---|---|---|
| POS Uptime Monitor | `/uptime` | `../uptime` |
| Review Watcher | `/review` | `../review` |
| Maintenance Tracker | `/maintenance` | `../maintenance` |
| GRN Chaser | `/grn` | `../grn` |
| Exception Agent | `/exception` | `../exception` |

All of them are live and run in the same Worker as the hub (root `worker.js`, see the root README).

## Commands
```
npm install        # once
npm run dev        # local dev server with hot reload (http://localhost:5173)
npm run preview    # build + run the real Worker locally (http://localhost:8787)
# deploy: merge to main (the root Worker builds and deploys every app, see the root README)
```

## Layout
| Path | What |
|---|---|
| `src/auth.jsx` | Login state + role check: `HUB_ROLES` (who can sign in), `HOD_ROLES` (who sees outlet health) |
| `src/supabase.js` | Supabase client (public URL + publishable key only) |
| `src/pages/Login.jsx`, `NoAccess.jsx` | Sign-in and no-access screens |
| `src/pages/ChangePassword.jsx` | `/account/password`: signed-in user changes own password (checks current one first) |
| `src/modules.jsx` | The list of dashboards. Set `url` when one goes live. |
| `src/pages/Hub.jsx` | Home: HOD Operations panel, then the dashboard cards |
| `src/components/HodPanel.jsx` | HOD Operations: red/amber/green per outlet, needs-attention list, outlets by region + search |
| `worker/hod.js` | `/api/hod`: checks ops role, outlets+regions from Supabase (user's token), device status from uptime D1 |
| `src/pages/ModulePage.jsx` | "Coming soon" page / redirect for live modules |
| `src/components/` | Layout (header/footer), ModuleCard |
| `src/styles.css` | Styles (same palette as the uptime dashboard) |
| `static/` | Logo, manifest and `sw.js` (the one service worker for the whole site: push alerts) |
| `worker/index.js` | Worker: `/api/health`, `/api/hod`, everything else → app |
| `wrangler.jsonc` | Local dev only (the live config is the root `wrangler.jsonc`) |

## Planned
- **Alerts in the hub:** service worker + "Enable alerts" with the uptime monitor's VAPID public key.
- **Per-card roles:** filter cards by `allowedRoles` once other roles are let in.
- **HOD signals:** Z report, stock count and complaints are placeholders (`NOT_CONNECTED` in
  `worker/hod.js`); plug each in when its source exists. Daily outlet health summary (push/email).

## Security note
Only public values go in `src/` (it becomes public JavaScript). The Supabase secret key belongs
only in Cloudflare Worker secrets, for future `/api` endpoints.

## HOD Operations rules
- Outlet colour = worst of its signals. **Red** = needs attention (POS down, or 2+ device types fully down).
  **Amber** = warning (some devices down). **Green** = fine. **Grey** = no data yet.

## Who sees what
| | Operations | Area manager | Outlet manager |
|---|---|---|---|
| HOD outlet health | all outlets | – | – |
| POS Uptime Monitor | ✓ | ✓ | ✓ |
| Review Watcher | ✓ | ✓ | ✓ |
| Maintenance Tracker | ✓ | ✓ | ✓ |
| GRN & Stock Chaser | ✓ | ✓ | ✓ |

Change cards with `allowedRoles` in `src/modules.jsx`; outlet health with `HOD_ROLES` in both
`src/auth.jsx` and `worker/hod.js`. Accounts with no role in `profiles` get "No access".

## One site, one Worker
The hub and every app run in one Cloudflare Worker (root `worker.js` + `wrangler.jsonc`): `/uptime/*`, `/review/*`,
`/maintenance/*`, `/grn/*` and `/exception/*` go to each app's own `worker/index.js`. They share the Supabase login and the
single service worker (`static/sw.js`, a copy of `shared/sw.js`: edit it only in `shared/`).

## LAN device monitoring (CCTV, printers, router)
The POS's Telegraf agent also pings the other devices on the outlet LAN and reports them to the uptime
dashboard (a **LAN** chip on each outlet card). LAN devices are **separate from the outlet status**: they never change
it or the POS/KDS/SOK/ODS alerts. They have their own push: a device down 5 minutes in a row alerts once per outlet
("LAN NVR, CAM-03 NOT RESPONDING"), and a "back" push follows. Closed outlet: no new alerts, recoveries still sent
(see `uptime/worker/lan.js`).

1. Find the IPs: run `lan/scan-lan.cmd` on the outlet POS (or read them from Omada). A device with a wrong or
   unknown IP is simply left out of the CSV.
2. Add one row per device to `lan/lan_devices.csv` (`outlet_code,device,kind,ip,note,mac`; the MAC is optional; names follow the LAN labels:
   NVR, CAM-01, RTR, SW, POS-PRT, LBL-FOOD ...; kind = nvr | camera | printer | card_reader | speaker | router | switch | ap | other).
3. `python scripts/gen_lan.py` rewrites the marked block in that outlet's `static/f/.../POS/telegraf.conf`
   (tokens and everything else untouched; `--check` previews). Commit and merge.
4. Roll out: re-run the outlet's `install.cmd` on the POS (same one-step install, it replaces the old service and config).

### Tracking LAN devices by MAC (1/12/2026)
`gen_lan.py` now writes a per-outlet `lan.ps1` (run by Telegraf's `inputs.exec` every minute; `install.cmd` downloads it
and prints a test result). With a `mac` in the CSV the POS finds the device's current IP from its ARP table (subnet
sweep if it isn't there), so DHCP changes don't matter. Without a MAC it pings the listed IP and learns the MAC from ARP
the first time the device answers (saved next to telegraf.conf in `lan-macs.json`, logged in `lan-learned.csv`).

## Android uptime agent: Automate setup page (4/12/2026)
`/a/2g9br4/` (e.g. `/a/2g9br4/?o=KotaDamansara&d=SOK`) is a one-page setup for Android POS/KDS/kiosk devices:
a button to get Automate (Play Store), then one button per flow that opens the outlet's `.flo` straight in Automate
(Chrome `intent:` link; if that fails it falls back to the plain download from `/f/2g9br4/...`), then the start/keep-running steps.
Android does not allow a web page or an APK to install apps or start flows silently (that needs MDM/device owner), so each
import still needs a tap. The outlet/device list is `static/a/2g9br4/flows.json`; rebuild it after `gen_flows.py` with
`python scripts/gen_install_index.py --links flow_links.csv`.

**Kota Damansara on the custom domain (4/12/2026):** the KD outlet network can't reach `*.workers.dev` (same DNS problem as
Taman Connaught), so the KD flows now post to `https://uptime.mipelysium.pp.ua/api/heartbeat` and the setup page is opened
from `https://ops.mipelysium.pp.ua/a/2g9br4/...` (the page builds its links from whichever domain it was opened on).
KD is also `gen_flows.py`'s template, so regenerating flows will move every outlet to the custom domain (both domains reach the same Worker).
KD's KDS screens, label printers and menu TVs are pinged from the Android POS by one flow, `KotaDamansara/POS/lan.flo`
(Automate's free edition allows only 30 running blocks, so one flow per device didn't fit). Its shell command (`sh -c` with ${IFS} instead of spaces, because Automate runs the command line without a shell) pings each IP
and sends one `lanbatch` metric (`results = "103=0,104=1,..."`, last octet = ping exit code); the uptime Worker
(`worker/lan-batch.js`) maps the octets to KDS-1/2/3 (station status) and LBL-FOOD/LBL-WTR, TV-* (Displays), NVR + 14 CCTV .201-.215, switch SW01 .58 (LAN chip). To add or move a
device, change both the IP list in lan.flo's shell command and the map in lan-batch.js.
KD is gen_flows' template: leave `POS/lan.flo` out of the template dir when regenerating other outlets.
