# GRN & Stock Chaser (Cloudflare Worker + compliance board)

Checks that outlets key a **GRN** into Codemax for every delivery they receive, chases the ones that don't, and flags
repeat offenders. Opening / close **stock counts** are built in but switched off until a Codemax report with count
times is found. Mounted in the Operations hub at **`/grn`** (the hub forwards `/grn/*` here), so it shares the hub
login, language setting and push alerts.

```
Codemax Report Center ──(ops drop both files on the board every day — see INGESTION.md)──▶ Supabase schema grn_chaser
   Delivery Order Listing (By Delivery Date) → deliveries (+ item lines)   (shipped / confirmed DOs = the GRNs we expect)
   Purchases Analysis General (Summary+Detail) → purchase_orders (+ items) + po_grns (GRN No. / date on each PO)
      │  each upload re-checks right away (grn_chaser.run_compliance → match_deliveries)
      ▼
compliance_checks: one row per outlet / delivery day / type
   GRN: each delivery -> the outlet's PO with the same items (each PO used once) -> that PO's first GRN date:
     same day = on_time · up to rules.match_after_days later = late · later = keyed_after_missing (still a miss)
     no GRN yet = pending ("not keyed yet") · window over (PO report uploaded after it) = missing
     no PO matched once the window is over = not checked (GRN chaser, not a PO chaser)
      │
      ├─ outlet managers: one reminder per upload day while pending / missing (max 3, deliveries ≤ 7 days old),
      │     in their hub language; the message says when it turns missing
      ├─ repeat offender (rules: N+ misses, or X% of deliveries with at least 2 misses, within the window;
      │     missing + keyed-after-missing count) with a missing GRN → once to the area manager + HOD, with the dates
      ├─ area managers: one summary push a day after an upload
      ├─ operations: "upload today's Codemax reports" at 11:00 and 16:00 MYT if a file hasn't been uploaded today
      └─ every message → grn_chaser.chase_log (who, language, reached a phone or not) — "Messages sent" on the board

Board (/grn): tiles · repeat offenders (+ contacts) · upload (ops) · waiting for a GRN (+ Excuse) · compliance by
region · outlets table (opening count / close count / GRN × the repeat window + today) · messages sent · rules (ops).
```

| File | What |
|---|---|
| `worker/index.js` | Entry: strips `/grn`, 30-min cron (chaser + upload reminder), `POST /api/run`, `POST /api/import`, serves the board |
| `worker/chase.js` | The chaser (re-check → decide → compose → push → log), area manager summaries, ops upload reminder |
| `worker/rules.js` | **The rules** (who gets what, when, in which language, message filling) — pure functions |
| `worker/import.js` | Writes an uploaded report (parsed in the browser) and links Codemax branches to outlets |
| `worker/push.js` | Web Push (same keys + subscriptions as the uptime monitor / Review Watcher) |
| `src/` | The board (React + Vite, built under `/grn/`); `src/importers.js` parses the Codemax exports |
| `test/` | `npm test` — rules, importers, and a full chaser run against a fake Supabase |
| `supabase/` | Database migrations (schema `grn_chaser`), in order |
| `INGESTION.md` | The Codemax reports, columns and matching rules |

## Who sees what (Supabase row-level security)
| Role | Sees | Can |
|---|---|---|
| operations_team | all outlets | upload reports, edit rules (saving re-checks the last 35 days), excuse; receives escalations (HOD) + upload reminders |
| area_manager | their outlets | excuse a miss; receives escalations + the daily summary for their outlets |
| outlet_manager | own outlet(s) | sees their own record; receives the reminders (they key the GRN) |
| customer_service, technician, central_kitchen | — | no access |

## Setup
1. Supabase → Integrations → Data API → Settings → **Exposed schemas**: add `grn_chaser`.
2. Worker secrets (Settings → Variables and Secrets, type **Secret**): `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`
   (same values as the Review Watcher Worker).
3. Deploy this Worker (Cloudflare Workers Builds from GitHub, project name **`grn-chaser`**), then the hub.
4. Message wording per language: `grn_chaser.message_templates` (`{note}` in the chase message is filled by
   `worker/rules.js`). Have native speakers check Chinese + Burmese.
5. A new delivery source (another Codemax branch sending DOs): add it to `grn_chaser.delivery_sources` with the
   supplier name its GRNs carry — the upload warns when it sees an unknown one.
