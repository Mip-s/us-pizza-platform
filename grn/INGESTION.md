# GRN & Stock Chaser — Codemax reports

Operations upload two Codemax **Report Center** exports on the board (**Upload Codemax reports**) — at least once a
day; the board reminds them at 11:00 and 16:00 MYT if one is missing. The files are parsed in the browser
(`src/importers.js`) and written by `worker/import.js`; every upload re-checks right away (`grn_chaser.run_compliance`).
Re-uploading the same period is safe (duplicates are ignored; a DO's status is updated).

| Box | Report Center export | Written to |
|---|---|---|
| 1 | **DELIVERY ORDER → Delivery Order Listing (By Delivery Date)** — one file per delivery source is fine | `deliveries`: one per DO to an outlet (Debtor Branch Code MY-069 → outlet 069). DOs with no debtor branch are warehouse ↔ kitchen transfers and are skipped. Delivery day = Delivered Date, else Delivery Order Date. Only **shipped** DOs need a GRN. `source` = the listing's Branch Code (PKT-KL, CK-KL…). |
| 2 | **GOODS RECEIVING → GRN Report Summary** — one file per company is fine | `stock_submissions` type `grn`: one per GRN No, dated by the GRN date (date only, no time). Also marks the outlet as "keys GRNs in Codemax" — only those outlets are checked (franchises / SG get DOs but never GRN in Codemax). |

## Matching
The two reports share no document number, so each **outlet-day + delivery source** with a shipped DO is matched to
a GRN **day** at that outlet from that source's supplier (`grn_chaser.delivery_sources.grn_supplier`, else
`rules.grn_supplier` = *MY US FOOD SDN BHD*). Each GRN day is used once.

1. Same-day GRN → **on time**.
2. Else the nearest GRN day from `match_before_days` before to `match_after_days` after → **late** (or on time if before).
3. Else **pending** ("not keyed yet") — until the late window is over and a GRN report uploaded after it still has
   none → **missing**. Older than 7 days → missing regardless.
4. A GRN keyed later still (up to 14 days after, given to the nearest earlier delivery that is still missing) →
   **keyed after missing**: no longer chased, but it still counts as a miss.

Missing DO numbers are named on the board and in the reminders.

## Stock counts (paused)
`opening_count` (window 08:30–10:30) and `closing_count` (22:00 → 03:00) rules exist but are disabled until a Codemax
report with the time each outlet keyed its count is found. *Stock Balance* has no count times (it is the calculated
closing balance), so it is not used. The Stock Movement Details parser (`parseMovement`) stays in `src/importers.js`
in case that report turns out to be the source.
