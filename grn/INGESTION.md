# GRN & Stock Chaser — Codemax ingestion contract

For whoever loads the Codemax **Report Center** exports into Supabase. You only **write** these tables; the
compliance check, chasing and the board happen automatically.

**Connection:** Supabase project `yqigynppqmhmsohwrdof`, schema **`grn_chaser`**, **service role key**
(server-side only). REST headers: `Content-Profile: grn_chaser`, `Prefer: resolution=ignore-duplicates`.

## Which Codemax reports

| Report Center report | Load into | Why |
|---|---|---|
| **DELIVERY ORDER → Delivery Order Listing (By Delivery Date)** | `grn_chaser.deliveries` | what the central kitchen delivered to each branch = the GRNs we expect |
| **STORE RECEIVED NOTES → Store Received Notes** | `grn_chaser.stock_submissions` (`submission_type = 'grn'`) | the outlet confirming it received a delivery = its GRN |
| *(no outlet stock count report exists yet)* | `stock_submissions` (`submission_type = 'stock_count'`) | the daily stock count check stays **off** until rows arrive |

Run both reports **daily** for **yesterday and today** (re-loading the same rows is safe — duplicates are ignored).
Nothing is checked or chased for a type until its first rows arrive, so you can start any time.

### Branch → outlet
Codemax names outlets as **branches**. Map each branch to `public.outlets.outlet_id` using
`grn_chaser.outlet_settings.codemax_branch` (fill it once per outlet with the exact branch name as Codemax prints it),
or by outlet code (`public.outlets.code`: `001`, `025A`, `SG-003` …) if the branch name contains it.
Rows whose branch can't be matched: skip them and log them — never guess.

## 0. One row per file → `grn_chaser.import_batches`
`file_name`, `business_date` (if one day), `row_count`, `imported_by`. Keep the returned `id`.

## 1. Delivery Order Listing (By Delivery Date) → `grn_chaser.deliveries` (one row per DO)
| column | required | from the report |
|---|---|---|
| `outlet_id` | yes | branch → outlet (above) |
| `do_no` | yes | DO number (unique) |
| `delivery_date` | yes | delivery date |
| `delivered_at` | if available | delivered date + time |
| `status` | yes | as printed (Delivered / Partial / Cancelled …) — cancelled / void DOs are ignored |
| `item_count`, `total_cost` | optional | |
| `batch_id` | yes | step 0 |
| `raw` | optional | the original row as JSON |

Upsert on `do_no` (`?on_conflict=do_no`) so a status change (e.g. Partial → Delivered) updates the row.

## 2. Store Received Notes → `grn_chaser.stock_submissions` (one row per note)
| column | required | from the report |
|---|---|---|
| `outlet_id` | yes | branch → outlet |
| `submission_type` | yes | `grn` |
| `codemax_ref` | yes | SRN number (dedupe key, with outlet + type) |
| `do_ref` | **strongly recommended** | the DO number the note receives — lets us name exactly which delivery is missing |
| `business_date` | yes | the delivery date it belongs to (else the SRN's date) |
| `submitted_at` | **strongly recommended** | SRN created date + time (MYT) — this is what "on time" is judged on |
| `submitted_by`, `item_count`, `total_value` | optional | |
| `batch_id`, `raw` | yes / optional | |

Insert all rows of a file in **one request** — a trigger re-checks the last 7 days right after.
`?on_conflict=outlet_id,submission_type,codemax_ref` with `Prefer: resolution=ignore-duplicates`.

## Rules (operations can change them on the board)
- **GRN:** every delivery order delivered on day D needs a store received note by **D+1 10:00 MYT**.
  All received by then = on time · all received but later = late · any still missing = missing (the board and the
  chase message name the missing DO numbers).
- **Stock count:** built in, waiting for a source. When one exists, load it as `submission_type = 'stock_count'`
  (one row per outlet per trading day) and it switches on automatically.
- Repeat offender: 3 misses (late or missing) in 14 days → area manager + HOD.

## Other Report Center reports — not used by the chaser (yet)
- *GRN Report Summary / Rejected Items / GRN Unstock-In Label Summary* — the **central kitchen's** own receiving from
  suppliers, not outlets. Could become a separate chase for the kitchen team later.
- *Withdrawal Request (by branch)*, *Stock Transfer (by branch)*, *Stock Returns Listing*, *Wastage Reports*,
  *Stock Movement / Stock Balance* — useful later for the "could grow into" items: predicting stock-outs from
  usage, suggested par levels per outlet, and theft-shaped variance (usage that doesn't match sales).
