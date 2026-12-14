# GRN Chaser — the Codemax report

Operations drop the Codemax **Report Center → Purchases Analysis General** export on the board (**Upload Purchases
Analysis**) at least once a day; the board reminds them at 11:00 and 16:00 MYT if it is missing. The file is recognised
by its column headings (`readPurchasesWorkbook` in `hub/src/uploads/purchases.js`; uploads happen on the hub), parsed in the browser and written by `worker/import.js`;
every upload re-checks right away (`grn_chaser.run_compliance`). Re-uploading the same period is safe: each PO is
updated in place — that is how a PO picks up its GRN once the outlet keys it.

| Export | Range | Written to |
|---|---|---|
| **Purchases Analysis General** — the Summary sheet is what's read (Detail is ignored); one file per Codemax company (direct / JV) | PO date from 30 days ago to today | `purchase_orders`: the outlets' POs, every supplier; `po_grns`: the GRN No. / GRN Date on each PO (a PO received in several GRNs is printed once per GRN). The branch name is linked to the outlet by name (`outlet_settings.codemax_branch` is learnt); an outlet that raises POs here is checked from then on. |

Columns used: P.O. No., P.O. Date, Delivery Date, GRN No., GRN Date, Branch, Supplier Name, Status.

## The check (grn_chaser.run_compliance, supabase/014_po_only.sql)
Does each PO have a GRN? One check per outlet per **PO delivery date** (never before the PO date). Cancelled POs are
ignored; a COMPLETED PO counts as received. Grace = `rules.match_after_days` (2 days).

| | |
|---|---|
| GRN No. on the PO | **done** |
| no GRN, delivery date + grace not passed | **pending** ("not keyed yet", reminded on every upload) |
| no GRN, grace passed (and a PO report uploaded after it) | **missing** — chased; repeat offenders escalated |
| keyed only after it was missing | **keyed after missing** — not chased, still a miss |
| no PO due that day any more, after a chase (e.g. the PO was cancelled) | **excused** ("No PO due") |

There is no "late": the PO delivery date is the planned date, not when the goods arrived. A PO that was never
delivered should be cancelled in Codemax — the chase message says so. The board shows each outlet-day with the PO
numbers still without a GRN.
