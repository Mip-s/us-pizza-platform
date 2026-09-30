# GRN & Stock Chaser — Codemax ingestion contract

> **Update 30/9 — GRN check = Delivery Order Listing × GRN Report Summary, uploaded together on the board.**
> Operations use **Upload Codemax reports** on the GRN & Stock Chaser page: box 1 = *Delivery Order Listing (By
> Delivery Date)*, box 2 = *GRN Report Summary* (one file per company is fine). `worker/import.js` links branches to
> outlets and writes the tables; `grn_chaser.run_compliance` (migration `004`) does the cross-check.
>
> | Export | Used for |
> |---|---|
> | **Delivery Order Listing (By Delivery Date)** | `deliveries`: one per DO to an outlet (Debtor Branch Code MY-069 → outlet 069). DOs with no debtor branch are warehouse ↔ kitchen transfers and are skipped. Delivery day = Delivered Date, else Delivery Order Date. Only **shipped** DOs need a GRN (CONFIRMED / APPROVED = not yet). |
> | **GRN Report Summary** | `stock_submissions` type `grn`: one per GRN No, dated by the GRN date (date only). Also marks the outlet as "keys GRNs in Codemax" — only those outlets are checked (franchises / SG get DOs but never GRN in Codemax). |
>
> **Matching.** The reports share no document number (DO *Customer PO No.* `PO/26/…` ≠ GRN *Source Document No*
> `PO-…`; DO numbers never appear in the GRN report), so each outlet-day with a shipped DO is matched to a GRN **day**
> at that outlet from the warehouse supplier (`rules.grn_supplier`, default *MY US FOOD SDN BHD*): same-day GRNs
> first, then the nearest GRN day from 1 day before to 3 days after (`match_before_days` / `match_after_days`), each
> GRN day used once. GRN on / before the delivery day = on time, after = late, none = missing (DO numbers named).
> Checked against September 2026: 245 outlet-days at 55 outlets → 167 on time, 30 late, 48 missing.
>
> **Several delivery sources (30/9).** Upload one DO listing per source (warehouse PKT-KL, central kitchen CK-KL, any
> other Codemax branch). Each delivery keeps its source (`deliveries.source` = the listing's *Branch Code*);
> `grn_chaser.delivery_sources` maps a source to the supplier name its GRNs carry (PKT-KL and CK-KL -> MY US FOOD SDN BHD).
> Each source of an outlet-day needs its own GRN. A source not in that table is matched against `rules.grn_supplier`,
> and the upload says so — add a row for it in Supabase.
>
> **Chasing (30/9)** follows the uploads: one reminder to the outlet manager per upload day while "not keyed yet",
> missing after 3 upload days (repeat offenders escalated to the area manager + HOD), and each area manager gets one
> summary push a day after the upload. Repeat offender = 3+ missing, or 50%+ of its deliveries missing (min 2), in 14 days.
>
> Stock counts (Stock Movement Details) are paused; their parser stays in `src/importers.js`.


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
