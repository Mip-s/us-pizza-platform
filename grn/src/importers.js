// Codemax Report Center exports -> rows for the GRN & Stock Chaser (pure functions, tested in test/importers.test.mjs).
// Input: the sheet as an array of rows (arrays of cells), e.g. from read-excel-file's readSheet().
//
//   GRN Report Summary                      -> one GRN per GRN No + one delivery per PO (Source Document No)
//   Stock Movement Details (FG / SFG / RM)  -> stock count sessions -> opening / close count per outlet per day
//   Stock Balance (Stock Value By Date)     -> only which branch each storage belongs to (links outlets)
//
// Outlets: Codemax "Branch Code" MY-070 = outlet code 070. Storages ("Bangi Shoplot [FG]") are linked through the
// branch name, or through the branch code printed in POS ADJUSTMENT remarks.

const TZ = '+08:00';
export const COUNT_GAP_MIN = 45; // rows of one count further apart than this start a new count
// A count that starts between 05:00 and 15:59 is the opening count of that day; anything else is the close count
// (after midnight = the close count of the day before).
export const OPENING_FROM_H = 5;
export const CLOSING_FROM_H = 16;
// Movement types that mean "stock count" when the user hasn't chosen (they can tick others in the upload screen)
export const COUNT_TYPE_RE = /STOCK\s*-?\s*TAKE|STOCKTAKE|STOCK\s*COUNT|PHYSICAL|\bCOUNT/i;
const NOT_COUNT = new Set(['POS ADJUSTMENT', 'No movement']);

const clean = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
const pad = (n) => String(n).padStart(2, '0');

// 'dd/mm/yyyy' (or a Date) -> 'yyyy-mm-dd'
export function ymd(v) {
  if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  const m = clean(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : null;
}

// 'dd/mm/yyyy hh:mm:ss AM' (Malaysia time) -> { date: 'yyyy-mm-dd', h, min, iso }
export function stamp(v) {
  let d, h, mi, s;
  if (v instanceof Date) {
    [d, h, mi, s] = [ymd(v), v.getHours(), v.getMinutes(), v.getSeconds()];
  } else {
    const m = clean(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
    if (!m) return null;
    h = Number(m[4]) % 12 + (/pm/i.test(m[7] || '') ? 12 : 0);
    if (!m[7]) h = Number(m[4]);
    [d, mi, s] = [`${m[3]}-${pad(m[2])}-${pad(m[1])}`, Number(m[5]), Number(m[6] || 0)];
  }
  return { date: d, h, min: mi, iso: `${d}T${pad(h)}:${pad(mi)}:${pad(s)}${TZ}` };
}

const addDays = (date, n) => {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

export const storageBranchName = (storage) => clean(storage).replace(/\s*\[[^\]]*\]\s*$/, '');

// Find the header row (the report title sits above it in some exports) -> { header, body, title, dupes }
// Rows that repeat an earlier row cell for cell (copy-paste, a report exported twice into one sheet) are dropped,
// so they can't double a GRN's lines / value or a count's item total. `dupes` = how many were dropped.
const cellKey = (c) => (c instanceof Date ? c.toISOString() : clean(c));
function table(rows, mustHave) {
  const i = rows.findIndex((r) => mustHave.every((h) => r.some((c) => clean(c) === h)));
  if (i < 0) return null;
  const header = rows[i].map(clean);
  const seen = new Set();
  let dupes = 0;
  const body = [];
  for (const r of rows.slice(i + 1)) {
    if (!r.some((c) => clean(c))) continue;
    if (header.every((h, j) => !h || clean(r[j]) === h)) continue; // header printed again (sheet pasted twice)
    const key = JSON.stringify(header.map((_, j) => cellKey(r[j])));
    if (seen.has(key)) {
      dupes += 1;
      continue;
    }
    seen.add(key);
    body.push(Object.fromEntries(header.map((h, j) => [h, r[j]])));
  }
  return { header, body, dupes, title: i > 0 ? clean(rows[0].find((c) => clean(c))) : '' };
}

export function detect(rows) {
  if (table(rows, ['GRN No', 'Source Document No', 'Branch Code'])) return 'grn';
  if (table(rows, ['Movement Date', 'Storage Location', 'Remarks'])) return 'movement';
  if (table(rows, ['Branch Code', 'Storage Name', 'Quantity'])) return 'balance';
  return null;
}

// ---------------------------------------------------------------- GRN Report Summary
// "Same day as delivery": the delivery day is the PO delivery date, or the GRN date if the goods were
// received earlier than planned (you can't receive before the delivery arrives).
export function parseGrn(rows) {
  const t = table(rows, ['GRN No', 'Source Document No', 'Branch Code']);
  const grns = new Map();
  let cancelled = 0;
  for (const r of t.body) {
    const no = clean(r['GRN No']);
    if (!no) continue;
    if (/^y/i.test(clean(r['Is GRN Cancelled']))) {
      cancelled += 1;
      continue;
    }
    const g = grns.get(no) || {
      grn_no: no,
      po_no: clean(r['Source Document No']) || null,
      grn_date: ymd(r['GRN Date']),
      po_delivery_date: ymd(r['PO Delivery Date']),
      branch_code: clean(r['Branch Code']),
      branch_name: clean(r['Branch Name']),
      supplier: clean(r['Supplier Name']),
      supplier_doc: clean(r['Supplier DO/Invoice No']),
      remarks: clean(r.Remarks),
      lines: 0,
      total_value: 0,
    };
    g.lines += 1;
    g.total_value += (Number(r['PO Unit Price']) || 0) * (Number(r.Quantity) || 0);
    grns.set(no, g);
  }
  const list = [...grns.values()].filter((g) => g.grn_date && g.branch_code);

  // One delivery per PO (no PO number -> the GRN is its own delivery)
  const deliveries = new Map();
  for (const g of list) {
    const key = g.po_no || g.grn_no;
    const planned = g.po_delivery_date || g.grn_date;
    const d = deliveries.get(key) || {
      do_no: key, branch_code: g.branch_code, planned, first_grn: g.grn_date, supplier: g.supplier, item_count: 0, total_cost: 0,
    };
    if (g.grn_date < d.first_grn) d.first_grn = g.grn_date;
    d.item_count += g.lines;
    d.total_cost += g.total_value;
    deliveries.set(key, d);
  }
  const deliveryRows = [...deliveries.values()].map((d) => ({
    do_no: d.do_no,
    branch_code: d.branch_code,
    delivery_date: d.first_grn < d.planned ? d.first_grn : d.planned,
    status: 'Delivered',
    item_count: d.item_count,
    total_cost: Math.round(d.total_cost * 100) / 100,
    raw: { po_delivery_date: d.planned, supplier: d.supplier },
  }));
  const dayOf = Object.fromEntries(deliveryRows.map((d) => [d.do_no, d.delivery_date]));
  const submissions = list.map((g) => ({
    submission_type: 'grn',
    branch_code: g.branch_code,
    codemax_ref: g.grn_no,
    do_ref: g.po_no || g.grn_no,
    business_date: dayOf[g.po_no || g.grn_no],
    submitted_at: `${g.grn_date}T00:00:00${TZ}`, // the report has the GRN date only
    item_count: g.lines,
    total_value: Math.round(g.total_value * 100) / 100,
    supplier: g.supplier || null,
    raw: { grn_date: g.grn_date, po_delivery_date: g.po_delivery_date, supplier_doc: g.supplier_doc, remarks: g.remarks },
  }));
  const dates = list.map((g) => g.grn_date).sort();
  return {
    kind: 'grn',
    title: t.title,
    from: dates[0] || null,
    to: dates[dates.length - 1] || null,
    branches: uniqueBranches(list.map((g) => [g.branch_code, g.branch_name])),
    storages: [],
    deliveries: deliveryRows,
    submissions,
    stats: { rows: t.body.length, dupes: t.dupes, grns: list.length, deliveries: deliveryRows.length, cancelled },
  };
}

// ---------------------------------------------------------------- Stock Movement Details
// countTypes: the movement types (text in brackets at the start of Remarks) that are stock counts.
export function movementTypes(rows) {
  const t = table(rows, ['Movement Date', 'Storage Location', 'Remarks']);
  const types = {};
  for (const r of t.body) {
    const m = clean(r.Remarks).match(/^\(([^)]+)\)/);
    const k = m ? m[1].trim() : clean(r.Remarks) || '(blank)';
    types[k] = (types[k] || 0) + 1;
  }
  return types;
}

export const defaultCountTypes = (types) => Object.keys(types).filter((k) => !NOT_COUNT.has(k) && COUNT_TYPE_RE.test(k));

export function parseMovement(rows, countTypes) {
  const t = table(rows, ['Movement Date', 'Storage Location', 'Remarks']);
  const wanted = new Set(countTypes);
  const storageCode = {}; // storage -> branch code, learnt from POS ADJUSTMENT remarks "(POS ADJUSTMENT) MY-071 | …"
  const byStorage = {};
  let counted = 0;
  let from = null;
  let to = null;
  for (const r of t.body) {
    const storage = clean(r['Storage Location']);
    const remarks = clean(r.Remarks);
    const code = remarks.match(/^\([^)]*\)\s*([A-Z]{2}-[0-9A-Z]{3,4})\s*\|/);
    if (code && storage) storageCode[storage] = code[1];
    const st = stamp(r['Movement Date']);
    if (st) {
      if (!from || st.date < from) from = st.date;
      if (!to || st.date > to) to = st.date;
    }
    const type = (remarks.match(/^\(([^)]+)\)/) || [])[1]?.trim() || remarks || '(blank)';
    if (!wanted.has(type) || !st || !storage) continue;
    counted += 1;
    (byStorage[storage] ||= []).push({ ...st, by: clean(r['Created By']) });
  }

  // Rows of one count -> sessions (a gap longer than COUNT_GAP_MIN starts a new one); a session counts from its start
  const submissions = [];
  for (const [storage, list] of Object.entries(byStorage)) {
    list.sort((a, b) => a.iso.localeCompare(b.iso));
    let start = null;
    let last = null;
    let n = 0;
    const flush = () => {
      if (!start) return;
      const opening = start.h >= OPENING_FROM_H && start.h < CLOSING_FROM_H;
      submissions.push({
        submission_type: opening ? 'opening_count' : 'closing_count',
        storage,
        branch_code: storageCode[storage] || null,
        codemax_ref: `${opening ? 'open' : 'close'}|${storage}|${start.iso}`,
        business_date: opening || start.h >= CLOSING_FROM_H ? start.date : addDays(start.date, -1),
        submitted_at: start.iso,
        submitted_by: start.by || null,
        item_count: n,
        raw: { ended_at: last.iso },
      });
    };
    for (const row of list) {
      if (last && (Date.parse(row.iso) - Date.parse(last.iso)) / 60000 > COUNT_GAP_MIN) {
        flush();
        start = null;
        n = 0;
      }
      if (!start) start = row;
      last = row;
      n += 1;
    }
    flush();
  }
  return {
    kind: 'movement',
    title: t.title,
    from,
    to,
    branches: [],
    storages: Object.keys({ ...storageCode, ...byStorage }).map((s) => ({ storage: s, branch_code: storageCode[s] || null, branch_name: storageBranchName(s) })),
    deliveries: [],
    submissions,
    stats: { rows: t.body.length, dupes: t.dupes, count_rows: counted, counts: submissions.length },
  };
}

// ---------------------------------------------------------------- Stock Balance (links storages to branches)
export function parseBalance(rows) {
  const t = table(rows, ['Branch Code', 'Storage Name', 'Quantity']);
  const asAt = (t.title.match(/as at (\d{1,2}\/\d{1,2}\/\d{4})/i) || [])[1];
  const pairs = new Map();
  for (const r of t.body) {
    const code = clean(r['Branch Code']);
    const storage = clean(r['Storage Name']);
    if (code && storage) pairs.set(storage, { storage, branch_code: code, branch_name: clean(r['Branch Name']) });
  }
  return {
    kind: 'balance',
    title: t.title,
    from: asAt ? ymd(asAt) : null,
    to: asAt ? ymd(asAt) : null,
    branches: uniqueBranches(t.body.map((r) => [clean(r['Branch Code']), clean(r['Branch Name'])])),
    storages: [...pairs.values()],
    deliveries: [],
    submissions: [],
    stats: { rows: t.body.length, dupes: t.dupes },
  };
}

function uniqueBranches(pairs) {
  const m = new Map();
  for (const [code, name] of pairs) if (code) m.set(code, { code, name });
  return [...m.values()];
}
