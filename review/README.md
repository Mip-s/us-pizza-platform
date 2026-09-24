# Review Watcher (Cloudflare Worker)

The logic of Review Watcher, moved out of Supabase. Reviews are **inserted into Supabase**
(`review_watcher.reviews`) by whatever ingests them; this Worker does everything after that.

```
reviews (Supabase) ──every 5 min──▶ Worker ──one batch──▶ Modal (category + sentiment SetFit)
                                      │
                                      ├─▶ review_classifications  (categories, sentiment, flagged_items,
                                      │                             summary_reason, requires_alert)
                                      ├─▶ review_alerts            (serious reviews only)
                                      └─▶ push to ops + outlet manager + area manager (hub app, opens /review)

Monday 01:00 MYT ──▶ Worker ──▶ weekly_outlet_trends (last Mon–Sun, per outlet)
```

| File | What |
|---|---|
| `worker/index.js` | Entry: the two crons + `/api/health` |
| `worker/classify.js` | Finds unclassified reviews, calls Modal, writes classifications + alerts |
| `worker/rules.js` | **All the rules** (alert severity, keywords, routing, weekly trend maths) — pure functions |
| `worker/trends.js` | Weekly roll-up into `weekly_outlet_trends` |
| `worker/push.js` | Web Push (same keys/subscriptions as the uptime monitor) |
| `worker/supabase.js` | Tiny Supabase REST client (`review_watcher` schema) |
| `test/` | `npm test` — rules + full pipeline against a fake Supabase/Modal |

## Rules (edit in `worker/rules.js`)
- **Critical alert:** food-safety words in the review (EN/Malay: food poisoning, sakit perut, lipas,
  rambut, raw/mentah, basi, expired, allergy …) — even with a good rating.
- **High alert:** rating ≤ 2, or a *negative* review about FOOD_QUALITY or CLEANLINESS.
- Otherwise: stored for trends, no alert.
- Reviews with no text: no model call; sentiment from the rating (4–5 positive, 3 neutral, 1–2 negative).
- `summary_reason` explains the decision, e.g. `1★ · negative · DELIVERY · mentions: cold, late → Ops, CS follow-up`.
- Keywords match at the start of a word (so "strawberry" is not "raw").
- Weekly complaint counts = reviews in that category that are negative or ≤ 2★.

## Setup
1. Deploy the updated Modal app (`review_watcher_setfit/modal_app.py`, now serves both models):
   `modal deploy modal_app.py` — the URL stays the same.
2. Create the Worker from this repo (GitHub + Cloudflare Builds, deploy command `npx wrangler deploy`).
3. Worker → Settings → Variables and Secrets (type **Secret**):
   `SUPABASE_SERVICE_ROLE_KEY`, `SETFIT_API_URL` (Modal predict URL), `SETFIT_API_KEY`, `VAPID_PRIVATE_KEY`
   (same private key as the uptime Worker; leave it out to run without push).
4. Once it's classifying, remove the old Supabase pieces (they'd classify twice otherwise):
   trigger `on_new_review_classify` + function `review_watcher.trigger_classify_new_review`,
   Edge Function `classify-review`, test helper `review_watcher.seed_random_review`.

## Notes
- Failures (Modal cold/down) write nothing; the reviews are simply picked up again 5 minutes later.
- One classification per review (unique `review_id`) → no double alerts even if runs overlap.
- `sent_to_cs` / `sent_to_menu` stay false until those teams have a channel; the recommended
  follow-up is written in `summary_reason`. `sent_to_ops` = pushed to ops/managers.
