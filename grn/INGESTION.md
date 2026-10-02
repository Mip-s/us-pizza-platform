# GRN & Stock Chaser — Codemax reports

Operations drop the Codemax **Report Center** exports on the board (**Upload Codemax reports**) — any number of files,
in any order, at least once a day; the board reminds them at 11:00 and 16:00 MYT if one is missing. Each file is
recognised by its column headings (`readWorkbook` in `src/importers.js`), parsed in the browser and written by
`worker/import.js`; every upload re-checks right away (`grn_chaser.run_compliance`). Re-uploading the same period is
safe: each DO / PO is updated in place — that is how a PO picks up its GRN once the outlet keys it.

| Daily | Report Center export | Range | Written to |
|---|---|---|---|
| ✓ | **Delivery Order Listing (By Delivery Date)** — one file per delivery source is fine | last 7 days | `deliveries`: one per DO to an outlet (Debtor Branch Code MY-069 → outlet 069), with its **item lines** (`items`: code → qty) and sales order (`so_no`). DOs with no debtor branch are warehouse ↔ kitchen transfers and are skipped. Delivery day = Delivered Date, else Delivery Order Date. **SHIPPED and CONFIRMED** DOs need a GRN. `source` = the listing's Branch Code (PKT-KL, CK-KL…). |
| ✓ | **Purchases Analysis General** — both sheets (Summary + Detail); one file per Codemax company (direct / JV) | PO date from 30 days ago | `purchase_orders`: the outlets' POs with their items (Detail sheet); `po_grns`: the GRN No. / GRN Date on each PO (a PO received in several GRNs is printed once per GRN). The branch name is linked to the outlet by name; an outlet that raises POs here is checked from then on (franchises / SG never appear). |
| optional | **GRN Report Summary** | — | `stock_submissions` + `po_grns` (each GRN names its PO in Source Document No). Not needed: the PO report carries the GRNs. |

Not used: Sales Order Listing (the DO listing already has the sales order + items), Purchase Order Summary (no items,
no GRN date). The PO report must be exported with **both** sheets — without Detail the file is refused.

## Matching (grn_chaser.match_deliveries)
The DO prints the warehouse's own PO number (`PO/26/…`), not the outlet's Codemax PO (`PO-16216`), so the link is made
by **items**: for each delivery, the PO at the **same outlet**, from that source's supplier
(`delivery_sources.grn_supplier`, else `rules.grn_supplier`), planned within −7…+14 days, sharing the most item codes
(counted both ways, so a 1-item top-up can't claim a 50-line PO). A PO raised after the delivery loses a little. MFM
kiosk POs use the `PO/26/…` numbering, so for them the DO's Customer PO matches the PO exactly. Best pairs first;
**each PO belongs to one delivery**. Without item lines (older uploads) the amount and line count decide.

Then each delivery's status, from its PO's first GRN date (late window = `rules.match_after_days`, 2 days):

| | |
|---|---|
| GRN on the delivery day | **on time** |
| within the late window | **late** |
| later | **keyed after missing** — not chased, still counts as a miss |
| no GRN, window over (and a PO report uploaded after it) | **missing** |
| no PO matched, window over | **not checked** — this is a GRN chaser, not a PO chaser: left off the board, never chased |
| otherwise (no GRN or no PO yet, still in the window) | **pending** ("not keyed yet") |

The board shows each outlet-day as the worst of its deliveries; DOs without a GRN are named. Until the first PO
report is uploaded, the previous GRN-date check (`run_compliance_legacy`) is used, so the board never goes blank.

## Stock counts (paused)
`opening_count` (window 08:30–10:30) and `closing_count` (22:00 → 03:00) rules exist but are disabled until a Codemax
report with the time each outlet keyed its count is found. *Stock Balance* has no count times (it is the calculated
closing balance), so it is not used. The Stock Movement Details parser (`parseMovement`) stays in `src/importers.js`
in case that report turns out to be the source.
