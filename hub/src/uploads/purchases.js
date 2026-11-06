// Hub copy of grn-chaser-uspizza/src/importers.js (Purchases Analysis General). Keep in sync with that file.
// Codemax Report Center export -> rows for the GRN Chaser (pure functions, tested in test/importers.test.mjs).
// The only report used: Purchases Analysis General (Summary sheet) — the outlets' purchase orders, every supplier,
// with the GRN No. / GRN Date once the outlet has keyed it. The check (SQL run_compliance): every PO due needs a GRN.
// The report prints the branch NAME only ("Taman Connaught"); the Worker links it to the outlet by name.

const clean = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
const pad = (n) => String(n).padStart(2, '0');

// 'dd/mm/yyyy' (or a Date) -> 'yyyy-mm-dd'
export function ymd(v) {
  if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  const m = clean(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : null;
}

// Document numbers as printed can carry the outlet name after them ("PO/26/0007920 SS2") -> first word, upper case
export const docRef = (v) => {
  const w = clean(v).split(' ')[0].toUpperCase();
  return w && w !== '-' ? w : null;
};

// Find the header row (the report title sits above it) -> { header, body, title }. A header printed again (a sheet
// pasted twice) is skipped.
function table(rows, mustHave) {
  const i = rows.findIndex((r) => mustHave.every((h) => r.some((c) => clean(c) === h)));
  if (i < 0) return null;
  const header = rows[i].map(clean);
  const body = [];
  for (const r of rows.slice(i + 1)) {
    if (!r.some((c) => clean(c))) continue;
    if (header.every((h, j) => !h || clean(r[j]) === h)) continue;
    body.push(Object.fromEntries(header.map((h, j) => [h, r[j]])));
  }
  return { header, body, title: i > 0 ? clean(rows[0].find((c) => clean(c))) : '' };
}

const PO_HEAD = ['P.O. No.', 'GRN No.', 'GRN Date', 'Branch'];

// A whole workbook (every sheet: [{ sheet, data }], from read-excel-file) -> { result } or { error: 'unknown' }.
// Recognised by its column headings, not its file name.
export function readPurchasesWorkbook(sheets) {
  const sheet = sheets.find((s) => table(s.data, PO_HEAD));
  return sheet ? { result: parsePurchaseOrders(sheet.data) } : { error: 'unknown' };
}

// One line per PO — or one per GRN when a PO was received in several GRNs — with the GRN No. and GRN Date once keyed.
// A P.O. No. is NOT unique in Codemax: the same number turns up at two branches (PO-15479 = USJ Taipan and Ayer
// Keroh), or twice at one branch for two requisitions / suppliers (PO-01548 at West Coast Plaza). One PO = branch +
// P.O. No. + Requisition No.
export function parsePurchaseOrders(rows) {
  const t = table(rows, PO_HEAD);
  const pos = new Map();
  for (const r of t?.body || []) {
    const no = docRef(r['P.O. No.']);
    if (!no || !/^PO/i.test(no)) continue; // report furniture (totals)
    const branch = clean(r.Branch);
    const req = docRef(r['Requisition No.']) || '';
    const key = `${branch}|${no}|${req}`;
    const p = pos.get(key) || {
      po_no: no,
      req_no: req,
      branch_name: branch,
      po_date: ymd(r['P.O. Date']),
      delivery_date: ymd(r['Delivery Date']),
      supplier: clean(r['Supplier Name']) || null,
      status: clean(r.Status) || null,
      grns: [],
    };
    const grn = docRef(r['GRN No.']);
    const grnDate = ymd(r['GRN Date']);
    if (grn && grnDate && !p.grns.some((g) => g.grn_no === grn)) p.grns.push({ grn_no: grn, grn_date: grnDate });
    pos.set(key, p);
  }
  const purchase_orders = [...pos.values()].filter((p) => p.branch_name && p.po_date);
  const dates = purchase_orders.map((p) => p.po_date).sort();
  const title = t?.title || '';
  // The period it was exported for, from the title: "Purchases Analysis General (01/10/2026 - 31/10/2026)"
  const period = title.match(/\((\d{1,2}\/\d{1,2}\/\d{4})\s*-\s*(\d{1,2}\/\d{1,2}\/\d{4})\)/);
  return {
    title,
    period_from: period ? ymd(period[1]) : null,
    period_to: period ? ymd(period[2]) : null,
    from: dates[0] || null,
    to: dates[dates.length - 1] || null,
    branches: [...new Set(purchase_orders.map((p) => p.branch_name))],
    purchase_orders,
    stats: {
      rows: t?.body.length || 0,
      pos: purchase_orders.length,
      received: purchase_orders.filter((p) => p.grns.length).length,
      grns: purchase_orders.reduce((n, p) => n + p.grns.length, 0),
      cancelled: purchase_orders.filter((p) => isCancelled(p.status)).length,
    },
  };
}

// Same rule as Supabase grn_chaser.po_cancelled(): the status STARTS with "cancel" (any case, spaces trimmed),
// e.g. CANCELLED. (12/10: the page used to count "cancel" anywhere in the status, so its count could differ.)
export const isCancelled = (status) => /^\s*cancel/i.test(status || '');
