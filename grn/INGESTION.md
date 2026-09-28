# GRN & Stock Chaser — Codemax ingestion contract

For whoever loads the daily Codemax export into Supabase. You only **write** two tables; everything after
that (compliance check, chasing, the board) happens automatically.

**Connection:** Supabase project `yqigynppqmhmsohwrdof`, schema **`grn_chaser`**, using the **service role key**
(server-side only — never in a browser). REST header: `Content-Profile: grn_chaser`.

## 1. One row per export file → `grn_chaser.import_batches`
| column | required | example |
|---|---|---|
| `file_name` | yes | `codemax_stock_2026-09-27.csv` |
| `business_date` | if the file is for one day | `2026-09-27` |
| `row_count` | yes | `74` |
| `imported_by` | yes | `codemax-import` |

Keep the returned `id` for step 2.

## 2. One row per stock count / GRN document → `grn_chaser.stock_submissions`
| column | required | notes |
|---|---|---|
| `outlet_id` | yes | UUID from `public.outlets` — map the Codemax outlet/branch code to `public.outlets.code` (e.g. `001`, `025A`, `SG-003`) |
| `submission_type` | yes | `stock_count` (daily count) or `grn` |
| `business_date` | yes | the **trading day** the count is for (not the day it was keyed in) |
| `codemax_ref` | yes | Codemax document number — unique per outlet + type, so re-importing the same file is safe (use upsert / ignore duplicates) |
| `submitted_at` | **strongly recommended** | when it was keyed into Codemax (timestamp with timezone, MYT). If missing, the import time is used, which can wrongly mark counts as late |
| `submitted_by`, `item_count`, `total_value` | optional | |
| `supplier` | GRN only | |
| `batch_id` | yes | `id` from step 1 |
| `raw` | optional | the original row as JSON (helps checking) |

Insert **all rows of a file in one request** (one INSERT). A trigger then re-checks the last 7 days automatically.

Duplicates: `POST /rest/v1/stock_submissions?on_conflict=outlet_id,submission_type,codemax_ref`
with `Prefer: resolution=ignore-duplicates`.

## Rules (for reference — operations can change them)
- Daily stock count for trading day D is due **D+1 at 10:00 MYT** (SG same clock).
- Keyed by the due time = on time · after = late · nothing by due time = missing.
- Outlets marked inactive, or closed that day, are not expected.
- 3 misses (late or missing) within 14 days = repeat offender → escalated to the area manager + HOD.
- GRN checking is built in but **off** until a delivery schedule is available.
