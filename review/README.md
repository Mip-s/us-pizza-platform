# Review Watcher (Cloudflare Worker + dashboard)

Review Watcher's logic (moved out of Supabase) **and** its dashboard page. Reviews are **inserted
into Supabase** (`review_watcher.reviews`) by whatever ingests them; this Worker does everything
after that. The dashboard is mounted in the Operations hub at **`/review`** (the hub forwards
`/review/*` here), so it shares the hub login and alerts.

```
reviews (Supabase) ──every 5 min──▶ Worker ──one batch──▶ Modal (category + sentiment SetFit)
                                      │
                                      ├─▶ review_classifications  (categories, sentiment, flagged_items,
                                      │                             summary_reason, requires_alert)
                                      ├─▶ review_alerts            (serious reviews only)
                                      └─▶ same-day push: outlet / CS / HOD by severity (hub app, opens /review)

Monday 01:00 MYT ──▶ Worker ──▶ weekly_outlet_trends (last Mon–Sun, per outlet)
```

| File | What |
|---|---|
| `worker/index.js` | Entry: crons, `/api/*`, serves the page (`dist/`). Only exports handlers. |
| `worker/jobs.js` | What each cron runs |
| `worker/api.js` | Dashboard API: `/api/data` (reviews, alerts, trends for the user's outlets), `POST /api/alerts/:id` |
| `src/` | Dashboard page (React + Vite, built under `/review/`) |
| `worker/classify.js` | Finds unclassified reviews, calls Modal, writes classifications + alerts |
| `worker/rules.js` | **All the rules** (alert severity, keywords, routing, weekly trend maths) — pure functions |
| `worker/trends.js` | Weekly roll-up into `weekly_outlet_trends` |
| `worker/push.js` | Web Push (same keys/subscriptions as the uptime monitor) |
| `worker/supabase.js` | Tiny Supabase REST client (`review_watcher` schema) |
| `test/` | `npm test` — rules + full pipeline against a fake Supabase/Modal |

## Rules (edit in `worker/rules.js`)
| Alert | When | Sent same day to |
|---|---|---|
| **Critical** | food-safety words (EN/Malay: food poisoning, sakit perut, lipas, rambut, raw/mentah, basi, expired, allergy …), any rating | Outlet (outlet + area manager), **CS**, HOD |
| **High** | 1–2★ **with a comment** | Outlet, **CS** (reaches out to the customer) |
| **Warning** | negative review about FOOD_QUALITY or CLEANLINESS | Outlet |
- Otherwise: stored for trends, no alert. Menu review is recommended in the text for negative food/price reviews.
- Reviews with no text: no model call; sentiment from the rating (4–5 positive, 3 neutral, 1–2 negative).
- `summary_reason` explains the decision, e.g. `1★ · negative · DELIVERY · mentions: cold, late · → Outlet, CS`.
- Keywords match at the start of a word (so "strawberry" is not "raw").
- Weekly complaint counts = reviews in that category that are negative or ≤ 2★.

## Who sees what (dashboard)
Operations + Customer Service: all outlets. Area manager: their outlets. Outlet manager: own outlet.
(Supabase RLS on `outlets` decides; the Worker reads review data only for those outlets.)
CS writes *customer outreach* notes, everyone else *outlet/ops* notes, when acknowledging/resolving.

## Setup
1. Deploy the updated Modal app (`review_watcher_setfit/modal_app.py`, now serves both models):
   `modal deploy modal_app.py` — the URL stays the same.
2. Create the Worker from this repo (GitHub + Cloudflare Builds, deploy command `npx wrangler deploy`;
   the page is built automatically by the `build` step in `wrangler.jsonc`).
3. Worker → Settings → Variables and Secrets (type **Secret**):
   `SUPABASE_SERVICE_ROLE_KEY`, `SETFIT_API_URL` (Modal predict URL), `SETFIT_API_KEY`, `VAPID_PRIVATE_KEY`
   (same private key as the uptime Worker; leave it out to run without push).
4. Once it's classifying, remove the old Supabase pieces (they'd classify twice otherwise):
   trigger `on_new_review_classify` + function `review_watcher.trigger_classify_new_review`,
   Edge Function `classify-review`, test helper `review_watcher.seed_random_review`.

## Notes
- Failures (Modal cold/down) write nothing; the reviews are simply picked up again 5 minutes later.
- One classification per review (unique `review_id`) → no double alerts even if runs overlap.
- `sent_to_ops` = pushed to the outlet side (outlet/area manager or HOD); `sent_to_cs` = pushed to CS.
  `sent_to_menu` stays false until the Menu team has a channel (recommendation is in `summary_reason`).
- Customer Service users: set `profiles.role = 'customer_service'`. They only see Review Watcher in the hub.
