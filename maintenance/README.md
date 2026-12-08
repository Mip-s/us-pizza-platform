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
                           technician (auto-assigned): arrived → fixed / on hold; outlet confirms or reopens
                           operations team: change technician, urgency, cancel, close a fix,
                                            change urgency, manage technicians
```

The **chaser** cron runs in this Worker (see "Chaser" below). Not built (not in the agreed flow): escalation to the area
manager / HOD, Supply Chain + Finance notices for oven / fridge / freezer faults, push alerts).

| File | What |
|---|---|
| `worker/index.js` | Worker entry: strips `/maintenance`, serves the page (`dist/`), `/api/health` |
| `src/App.jsx` | Page: tiles, report button, filters, open faults, closed (14 days), technicians |
| `src/ReportFault.jsx` | Report-a-fault form (outlet → equipment → description; shows urgency + fix-by target) |
| `src/FaultCard.jsx` | One fault: details, operations actions, history timeline + notes |
| `src/Photos.jsx`, `src/photos.js` | Photo picker (shrinks photos in the browser), before / after gallery, full-size view |
| `worker/photos.js` | Photo upload / view in R2 (`/api/photos`), cleanup of unattached uploads (cron) |
| `src/Technicians.jsx` | Technician list + add / edit (operations team) |
| `src/data.js` | All Supabase reads / writes (schema `maintenance_tracker`) |
| `src/hooks.js` | Push toggle, new-version check, pull-to-refresh (same as Review Watcher / uptime) |
| `supabase/` | Database migration (tables, triggers, row-level security) |

## Who does what (enforced in Supabase: row-level security + the `fault_a_guard` trigger — not just the page)
| Role | Sees | Can |
|---|---|---|
| operations_team | all outlets | assign by hand (only when nobody could be auto-assigned) / change technician, urgency, cancel, close a fix, record a fix for a technician without a login, switch technicians on / off duty (the admin adds and edits technicians in the hub, 8/10). **Does not report faults.** |
| area_manager | their outlets | report faults, notes, confirm a fix / reopen |
| outlet_manager | own outlet(s) | report faults, notes, confirm a fix / reopen |
| technician | only jobs assigned to them | set ETA, "I've arrived", on hold, mark fixed (what was done + cost), notes, own available / busy |
| customer_service | — | no access |

Stages: reported (only while waiting in the queue) → assigned (automatic) → in progress (→ on hold) → **fixed** (technician) → **resolved** (outlet confirms).
No approval step since 7/10 (`approved` is legacy). Technician choice: free + covers the region, prefers specialty, then fewest jobs;
"busy" = has a job assigned / in progress. Normal faults wait for a free technician; urgent ones always get someone.
A technician marked **off duty** (`is_available = false`) gets no new jobs; one set **inactive** (or deleted) hands their open
jobs back to the queue. Reports from the page can only set outlet / equipment / description — the database fills in the rest
(`supabase/008_production_hardening.sql`).
"No, still broken" sends it back to the technician (counted as reopened); the fix-by clock stops when the technician marks it fixed.

**Technicians are managed by the admin** (hub → Users): a *Technician* user gets a login + a technician entry; vendors without a login are added under Technicians there. Old note: add the technician with their email, then create a *Technician*
user with the same email in the hub's User admin (it links them, or adds them to the list if missing).

## Rules (edit in Supabase: `maintenance_tracker.asset_types`)
- **Urgent** only for equipment that stops sales / spoils stock: **oven, fridge, freezer** — fix-by time = reported
  + 2 h (`sla_hours`), and the chaser runs. Everything else is **normal**: no fix-by time, never overdue, no pushes.
- Operations can change a fault's urgency by hand: raising it to urgent starts a 2 h clock from then; lowering it
  to normal clears the fix-by time (`supabase/006_fix_by_urgent_only.sql`).

## Setup
1. Supabase → Integrations → Data API → Settings → **Exposed schemas**: `maintenance_tracker` (done).
2. `npm install`, then `npx wrangler deploy` (or connect this repo to Cloudflare Workers Builds, like the others).
3. Deploy the hub after this Worker exists (it has a service binding `MAINTENANCE` → `maintenance-tracker`).

Local dev: `npm run dev` (Vite) — signs in with the same Supabase project.

## Chaser (30/9) — only the flow agreed with ops
```
outlet reports a fault ─▶ Maintenance Tracker ─▶ oven / fridge / freezer?
   yes (urgent) ─▶ chase the technician: push when assigned, every 30 min until "I've arrived";
                   after arriving, every 30 min once the fix-by time (2 h) has passed, until fixed
              └─▶ Central Kitchen: "stock at risk" push, once, when it is reported
   no           ─▶ normal queue, no pushes
```
Runs every 5 minutes (`worker/chase.js`, rules in `worker/rules.js`, `npm install && npm test`). A fault the outlet
reopens ("No, still broken") gets a fresh "reopened" push to the technician, normal priority included.
Push subscriptions the phone has dropped (404 / 410) are removed. Every push is written to the
fault's history ("Technician reminded — not arrived yet", "Central Kitchen told: stock at risk", or why it didn't
reach anyone). Faults reported more than 3 days ago are not chased.

**Central Kitchen role:** create users with the *Central Kitchen* role in the hub's User admin. They see only the
oven / fridge / freezer faults (all outlets, read-only) and must tap **Enable alerts** once to get the notices.

**Worker secrets** (Settings → Variables and Secrets, type Secret): `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`
(same values as the GRN Chaser / Review Watcher Workers).

## Photos (9/10) — optional before and after photos
- **Before:** the outlet can add up to 5 photos of the problem when reporting. **After:** the technician (or operations when
  recording a fix for a technician without a login) can add up to 5 photos of the repair when marking it fixed. Both optional
  (were briefly required on 9/10; the database triggers `fault_needs_before_photo` / `fault_needs_after_photo` are now no-ops
  and can be dropped). Database functions: `report_fault()` / `mark_fixed()` / `add_fault_photos()` (`supabase/010_fault_photos.sql`).
- Photos are shrunk in the browser (max 1600 px JPEG, ~200–500 KB) and stored in **Cloudflare R2** bucket
  `us-pizza-maintenance-photos` (binding `PHOTOS`). Nothing is public: `/maintenance/api/photos/<key>` only returns a photo
  to someone signed in who can see that fault (Supabase row-level security decides).
- Upload first (`POST /api/photos` → key, recorded in `photo_uploads`), then attach: the database only accepts keys that the
  same person uploaded. Uploads never attached are deleted after a day by the cron. The Worker's service key needs
  select/insert/delete on `photo_uploads` (granted 9/10).
- Shown on every fault (open and closed): After (newest fix first), then Before; tap for full size. History logs
  "Photo of the problem added" / "Photo of the repair added".
