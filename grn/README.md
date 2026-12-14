# GRN Chaser (Cloudflare Worker + compliance board)

Checks that outlets key a **GRN** into Codemax for every purchase order (any supplier), chases the ones that don't,
and flags repeat offenders. That is all it does. Mounted in the Operations hub at **`/grn`** (root `worker.js` sends `/grn/*` here), so it shares the
hub login, language setting and push alerts.

```
Codemax Report Center ──(ops drop one file on the board every day — see INGESTION.md)──▶ Supabase schema grn_chaser
   Purchases Analysis General (Summary [+ Detail]) → purchase_orders + po_grns (GRN No. / date on each PO)
      │  each upload re-checks right away (grn_chaser.run_compliance)
      ▼
compliance_checks: one row per outlet / PO delivery date
   every PO due that day (cancelled ignored) needs a GRN — has one = done
     no GRN yet = pending ("not keyed yet") · rules.match_after_days passed (PO report uploaded after it) = missing
     keyed only after missing = keyed_after_missing (still a miss) · no PO due any more after a chase = excused
      │
      ├─ outlet managers: a reminder on every upload while pending / missing (no max, POs ≤ 7 days old),
      │     in their hub language; the message says when it turns missing
      ├─ repeat offender (rules: N+ misses, or X% of PO days with at least 2 misses, within the window;
      │     missing + keyed-after-missing count) with a missing GRN → once to the area manager + HOD, with the dates
      ├─ area managers: one summary push a day after an upload
      ├─ operations: "upload today's Purchases Analysis" at 11:00 and 16:00 MYT if the Purchases Analysis hasn't been uploaded today
      └─ every message → grn_chaser.chase_log (who, language, reached a phone or not) — "Messages sent" on the board

Board (/grn): tiles · repeat offenders (+ contacts) · upload (ops) · waiting for a GRN (+ Excuse) · compliance by
region · outlets table (GRN × the repeat window + today) · messages sent · rules (ops).
```

| File | What |
|---|---|
| `worker/index.js` | Entry: strips `/grn`, 30-min cron (chaser + upload reminder), `POST /api/run`, `POST /api/import`, serves the board |
| `worker/chase.js` | The chaser (re-check → decide → compose → push → log), area manager summaries, ops upload reminder |
| `worker/rules.js` | **The rules** (who gets what, when, in which language, message filling) — pure functions |
| `worker/import.js` | Writes an uploaded Purchases Analysis (parsed in the browser) and links Codemax branches to outlets by name |
| `worker/push.js` | Web Push (same keys + subscriptions as the uptime monitor / Review Watcher) |
| `src/` | The board (React + Vite, built under `/grn/`); uploads happen on the hub (`hub/src/uploads/purchases.js` parses the Purchases Analysis) |
| `test/` | `npm test` — rules and a full chaser run against a fake Supabase (upload parser tests: `hub/test/`) |
| `supabase/` | Database migrations (schema `grn_chaser`), in order |
| `INGESTION.md` | The Codemax report and the check |

## Who sees what (Supabase row-level security)
| Role | Sees | Can |
|---|---|---|
| operations_team | all outlets | upload the Purchases Analysis, edit rules (saving re-checks the last 35 days), excuse; receives escalations (HOD) + upload reminders |
| area_manager | their outlets | excuse a miss; receives escalations + the daily summary for their outlets |
| outlet_manager | own outlet(s) | sees their own record; receives the reminders (they key the GRN) |
| customer_service, technician, central_kitchen | — | no access |

## Setup
1. Supabase → Integrations → Data API → Settings → **Exposed schemas**: add `grn_chaser`.
2. Worker secrets (Settings → Variables and Secrets, type **Secret**): `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`
   (same values as the Review Watcher Worker).
3. Deploy: merge to `main` (runs inside the root Worker `us-pizza-operations`; secrets go on that Worker).
4. Message wording per language: `grn_chaser.message_templates` (`{note}` in the chase message is filled by
   `worker/rules.js`). Have native speakers check Chinese + Burmese.
5. JV outlets are in a separate Codemax company: upload its Purchases Analysis too, or those outlets aren't checked.
6. Export the Purchases Analysis with **PO dates from 30 days back to today**, not from the 1st of the month. A GRN keyed
   late on an older PO only reaches the board in a file that still includes that PO. After each upload the board warns
   when open POs (no GRN yet, last 30 days) are dated before the file's period (8/10, `staleOpenPOs` in `worker/import.js`).
