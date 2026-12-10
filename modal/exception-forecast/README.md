# exception-forecast: Exception Agent sales forecast (Chronos-2)

Amazon Chronos-2 (Apache 2.0, ~120M parameters, CPU only) says what each outlet's net sales should have been on a
day, from the days before it. The Exception app flags an outlet-day far below that; the weekday baseline in the
Worker is the fallback. Calendar inputs (payday, public holidays, weekend) come from `salesdata.covariates`.
**Update `HOLIDAYS` in `salesdata.py` each year** (it lists 2026 dates).

## Who calls it

`exception/worker/detect.js`: `POST {MODAL_URL}` (the `expect` endpoint) with body
`{"api_key": EXCEPTION_API_KEY, "series": [{"id", "dates", "values"}], "days": [...]}` (max 31 days)
-> `{"expected": [{"id", "date", "p10", "p50", "p90"}]}`.
Today: `https://mip-s--exception-forecast-forecaster-expect.us-east.modal.run`. A second endpoint `forecast`
(next N days) is deployed but unused.

## Deploy

```
pip install modal pandas openpyxl
modal secret create exception-api-key EXCEPTION_API_KEY=<long random string>   # same value as the Worker secret EXCEPTION_API_KEY
modal deploy modal_app.py
```

The deploy prints two URLs; put the `...-forecaster-expect...modal.run` one in `MODAL_URL` (root `wrangler.jsonc`).

| Modal secret | Env var | Worker secret with the same value |
|---|---|---|
| `exception-api-key` | `EXCEPTION_API_KEY` | `EXCEPTION_API_KEY` |

## Backtest (optional)

`modal run modal_app.py` reads `data/SalesSummary_*.xlsx` (FeedMe "Sales Summary Listing" exports, **not in git**)
and writes `out/backtest_chronos2.txt` + `out/flags_chronos2.csv`. Outlet codes in those exports differ from the
hub's FeedMe codes, so outlets are matched by name.
