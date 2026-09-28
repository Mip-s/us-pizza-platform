# Maintenance Tracker (Cloudflare Worker + dashboard)

Replaces the old `us-pizza-maintenance-dashboard` (Create React App, obsolete).
Mounted in the Operations hub at **`/maintenance`** (the hub forwards `/maintenance/*` here), so it
shares the hub login and push subscription.

```
outlets / ingestion ──insert──▶ maintenance_tracker.faults ──triggers──▶ urgency + fix-by time (from asset_types)
                                         │                                every change logged in fault_events
                                         ▼
                           dashboard (this repo, /maintenance)
                           outlet/area managers: report faults, add notes (their outlets)
                           operations team: approve → assign technician → arrived → fixed / on hold / cancel,
                                            change urgency, manage technicians
```

Coming next in this Worker: the **chaser** cron (SLA reminders to the technician, escalation to the area
manager / HOD, Supply Chain + Finance notices for oven / fridge / freezer faults, push alerts).

| File | What |
|---|---|
| `worker/index.js` | Worker entry: strips `/maintenance`, serves the page (`dist/`), `/api/health` |
| `src/App.jsx` | Page: tiles, report button, filters, open faults, closed (14 days), technicians |
| `src/ReportFault.jsx` | Report-a-fault form (outlet → equipment → description; shows urgency + fix-by target) |
| `src/FaultCard.jsx` | One fault: details, operations actions, history timeline + notes |
| `src/Technicians.jsx` | Technician list + add / edit (operations team) |
| `src/data.js` | All Supabase reads / writes (schema `maintenance_tracker`) |
| `src/hooks.js` | Push toggle, new-version check, pull-to-refresh (same as Review Watcher / uptime) |
| `supabase/` | Database migration (tables, triggers, row-level security) |

## Access (enforced by Supabase row-level security, not the page)
| Role | Sees | Can |
|---|---|---|
| operations_team | all outlets | everything: approve, assign, close, urgency, technicians |
| area_manager | their outlets | report faults, add notes |
| outlet_manager | own outlet | report faults, add notes |
| customer_service | — | no access |

## Rules (edit in Supabase: `maintenance_tracker.asset_types`)
- **Urgent** only for equipment that stops sales / spoils stock: **oven, fridge, freezer** (fix within 2 h).
  Everything else is normal (IT 8 h, kitchen + building 24 h). Operations can change a fault's urgency by hand.
- Fix-by time = reported time + the type's `sla_hours`, fixed when the fault is reported.

## Setup
1. Supabase → Integrations → Data API → Settings → **Exposed schemas**: `maintenance_tracker` (done).
2. `npm install`, then `npx wrangler deploy` (or connect this repo to Cloudflare Workers Builds, like the others).
3. Deploy the hub after this Worker exists (it has a service binding `MAINTENANCE` → `maintenance-tracker`).

Local dev: `npm run dev` (Vite) — signs in with the same Supabase project.
