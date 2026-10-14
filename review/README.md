# Review Watcher (Cloudflare Worker + dashboard)

Review Watcher's logic (moved out of Supabase) **and** its dashboard page. Reviews are **inserted
into Supabase** (`review_watcher.reviews`) by whatever ingests them; this Worker does everything
after that. The dashboard is mounted in the Operations hub at **`/review`** (the hub forwards
`/review/*` here), so it shares the hub login and alerts.

```
reviews (Supabase) ──instantly (trigger → POST /api/classify)──▶ Worker ──one batch──▶ Modal (category + sentiment SetFit)
                                      │
                                      ├─▶ review_classifications  (categories, sentiment, flagged_items,
                                      │                             summary_reason, requires_alert)
                                      ├─▶ review_alerts            (serious reviews only)
                                      └─▶ same-day push: outlet / CS / HOD by severity (hub app, opens /review)

Monday 01:00 MYT ──▶ Worker ──▶ weekly_outlet_trends (last Mon–Sun, per outlet)
```

| File | What |
|---|---|
| `worker/index.js` | Entry: `/api/*` (incl. `POST /api/classify` webhook), weekly cron, serves the page (`dist/`). Only exports handlers. |
| `worker/jobs.js` | Weekly cron job |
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

## AI check (14/10)
SetFit sorts every review instantly. Reviews that need judgment get a second read by the LLM
(`worker/judge.js`, same Modal app as the weekly fixes: **review-watcher-llm**, Qwen3.6-35B-A3B):
safety words (also negated ones), ≤ 2★, rating vs text mismatch, mixed / sarcastic, low SetFit confidence.
The AI's categories, sentiment and food-safety call replace SetFit's for those reviews (`source = 'llm'`,
details in `llm_detail`), and the alert is decided from them by `decideFromAi()` in `rules.js`.
- Clear food-safety complaints are pushed straight away; the AI can downgrade them afterwards (note added, a person resolves).
- Other hard reviews wait for the AI (a few minutes on a GPU cold start). AI down 3 times → the SetFit decision is used.
- Safety words don't count when negated ("not raw", "tak basi", "没有头发") or on a happy 4★+ review (the AI decides those).

## Live mode (14/10): models + hybrid gate
`wrangler.jsonc` vars: `CLASSIFIER_MODE = "model"`, `AI_GATE = "hybrid"`.
- SetFit v2 (categories + FOOD_SAFETY, sentiment) reads every review.
- SetFit **alone** decides a review when it is 4-5★, SetFit is ≥80% sure it's positive, food-safety score < 0.1 and ≤ 20 words.
- Everything else is read by the LLM (`judge.js`), one review per request; its reading decides the alert (`decideFromAi`).
- AI down / cold for 4 min: food-safety alerts go out from SetFit's FOOD_SAFETY score (deadline message).
- `CLASSIFIER_MODE = "rules"` switches back to the keyword rules; `AI_GATE = "all"` makes the LLM read every review.

## Queue + request budget (14/10)
Workers Free allows 50 outgoing requests per run. Pushes and AI checks run from the Cloudflare Queue
`review-watcher-jobs` (`worker/queue.js`), each batch with its own budget (`worker/net.js`); all alert rows of
a batch are written in one request. Create the queue once: `npx wrangler queues create review-watcher-jobs`.

## Test set
`test/review_cases.json`: 241 labelled reviews across 35 review types (negation, sarcasm, Malay/Manglish, Chinese,
Tamil, mixed languages, typos, allergens, hygiene seen, misclicks, spam, food safety without keywords …).
Borderline reviews list other acceptable answers in `accept`.
`test/review_cases_holdout.json`: 240 **different** reviews never used for tuning — `node test/eval.mjs --set holdout`
gives the honest score. Don't tweak rules just to pass a holdout review; fix the general cause, then write a new holdout.
- `node test/eval.mjs --rules-only` — rules only, no network
- `node test/eval.mjs --no-ai` — SetFit + rules (`$env:SETFIT_API_KEY="..."`)
- `node test/eval.mjs` — full pipeline incl. AI (`$env:SETFIT_API_KEY` + `$env:MODAL_LLM_KEY`)
Prints accuracy per type and every miss; rerun after changing a rule or the prompt.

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
   (same private key as the uptime Worker; leave it out to run without push), and
   `CLASSIFY_WEBHOOK_SECRET` (same value as Supabase Vault secret `review_watcher_webhook_secret`).
4. Once it's classifying, remove the old Supabase pieces (they'd classify twice otherwise):
   trigger `on_new_review_classify` + function `review_watcher.trigger_classify_new_review`,
   Edge Function `classify-review`, test helper `review_watcher.seed_random_review`.

## Notes
- Instant: Supabase trigger `on_review_insert_classify` (one call per INSERT statement, via pg_net) calls
  `https://us-pizza-operations.fazdagroll.workers.dev/review/api/classify`. Each call classifies **every**
  unclassified review, so if one fails (Modal down), those reviews are picked up by the next insert.
  Responses (incl. errors): `select status_code, content from net._http_response order by created desc limit 5;`
- Test data: `select * from review_watcher.seed_random_review(10);` (1–50 realistic reviews, one webhook call).
- One classification per review (unique `review_id`) → no double alerts even if runs overlap.
- `sent_to_ops` = pushed to the outlet side (outlet/area manager or HOD); `sent_to_cs` = pushed to CS.
  `sent_to_menu` stays false until the Menu team has a channel (recommendation is in `summary_reason`).
- Customer Service users: set `profiles.role = 'customer_service'`. They only see Review Watcher in the hub.
