# GRN & Stock Chaser (Cloudflare Worker + compliance board)

Chases outlets that haven't keyed their **GRN** (store received note for each central-kitchen delivery) or their
**daily stock count** into Codemax. Mounted in the Operations hub at **`/grn`** (the hub forwards `/grn/*` here),
so it shares the hub login and push alerts.

```
Codemax Report Center ──(ops upload both files on the board — see INGESTION.md)──▶ Supabase schema grn_chaser
   Delivery Order Listing (By Delivery Date) → deliveries          (shipped DOs to outlets = the GRNs we expect)
   GRN Report Summary                        → stock_submissions   (type grn; matched to DOs by outlet + day)
   (outlet stock count: no report yet)       → stock_submissions   (type stock_count — check stays off until data)
      │  trigger: re-check the last 7 days right away (grn_chaser.run_compliance)
      ▼
compliance_checks: one row per outlet / day / type → on_time · late · missing · excused · pending
   GRN: an outlet with a shipped DO on day D needs a MY US FOOD GRN that day (up to +3 days = late; missing DOs named)
      │
      ├─ every 30 min (this Worker): missing after the cut-off →
      │     chase the outlet manager(s) in THEIR language (hub setting → outlet default → English),
      │     every 3 h between 9am and 10pm, max 3 times
      ├─ repeat offender (3+ misses in 14 days) still missing 4 h after the cut-off →
      │     escalate once to the area manager + HOD (operations team), with the miss dates
      └─ every message → grn_chaser.chase_log (who, language, reached a phone or not)

Board (/grn): GRN | Daily stock count tabs · yesterday's on-time %, missing now (+ Excuse), compliance by region,
14-day strip per outlet, messages sent, rules (operations).
```

| File | What |
|---|---|
| `worker/index.js` | Entry: strips `/grn`, cron, `POST /api/run` (ops: run now), serves the board |
| `worker/chase.js` | The chaser: re-check → decide → compose → push → log |
| `worker/rules.js` | **The rules** (when to chase / escalate, language choice, message filling) — pure functions |
| `worker/push.js` | Web Push (same keys + subscriptions as the uptime monitor / Review Watcher) |
| `src/` | The board (React + Vite, built under `/grn/`) |
| `test/` | `npm test` — rules + a full chaser run against a fake Supabase |
| `supabase/` | Database migration (schema `grn_chaser`) |
| `INGESTION.md` | What the Codemax ingestion writes (hand this to whoever builds it) |

## Who sees what (Supabase row-level security)
| Role | Sees | Can |
|---|---|---|
| operations_team | all outlets | everything below + edit rules, "Run check + chase now"; receives escalations (HOD) |
| area_manager | their outlets | excuse a miss; receives escalations for their outlets |
| outlet_manager | own outlet(s) | sees their own record; receives the chases |
| customer_service, technician | — | no access |

## Setup
1. Supabase → Integrations → Data API → Settings → **Exposed schemas**: add `grn_chaser`.
2. Worker secrets (Settings → Variables and Secrets, type **Secret**): `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`
   (same values as the Review Watcher Worker).
3. Deploy this Worker (Cloudflare Workers Builds from GitHub, project name **`grn-chaser`**), then the hub.
4. Message wording per language: `grn_chaser.message_templates` (have native speakers check Chinese + Burmese).
