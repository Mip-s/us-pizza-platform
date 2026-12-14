// POST /api/import — operations upload the Codemax Purchases Analysis General through the board.
// The hub's upload page parses the Excel file (hub/src/uploads/purchases.js) and sends the POs here; this links each to its outlet by branch
// name and writes them with the service key, then re-checks (SQL run_compliance: every PO due needs a GRN).
//
// body: { file_name, from, to, purchase_orders: [{ po_no, req_no, branch_name, po_date, delivery_date, supplier, status,
//         grns: [{ grn_no, grn_date }] }] }
// Re-uploading updates each PO in place (that is how a PO picks up its GRN once the outlet keys it), so ops can upload
// "last 30 days" daily.

import { sb, sbPublic } from './supabase.js';

const MAX_ROWS = 20000;
export const STALE_WINDOW_DAYS = 30;
// Branch names as Codemax prints them differ in spacing / case / "US Pizza" prefix -> compare letters and digits only
export const nameKey = (s) => String(s || '').toLowerCase().replace(/^\s*us\s*pizza\s+/, '').replace(/[^a-z0-9]/g, '');

// Codemax branch name -> outlet: the name learnt from earlier uploads (outlet_settings.codemax_branch) first, then the
// outlet's own name. Returns { id, learnt } (learnt = matched by outlet name only, worth saving as codemax_branch).
export function branchResolver(outlets, settings) {
  const byLearnt = {};
  for (const s of settings) if (s.codemax_branch) byLearnt[nameKey(s.codemax_branch)] = s.outlet_id;
  const byOutlet = {};
  for (const o of outlets) if (o.name) byOutlet[nameKey(o.name)] ??= o.outlet_id;
  return (name) => {
    const k = nameKey(name);
    if (!k) return { id: null };
    if (byLearnt[k]) return { id: byLearnt[k], learnt: false };
    if (byOutlet[k]) return { id: byOutlet[k], learnt: true };
    return { id: null };
  };
}

// Outlets the GRN Chaser leaves out: not monitored on the hub (outlets.monitored = false), or switched off in
// grn_chaser.outlet_settings.is_active (017 franchises, 018 MFM). -> Set of outlet ids
export function excludedOutlets(outlets, settings) {
  const out = new Set(outlets.filter((o) => o.monitored === false).map((o) => o.outlet_id));
  for (const s of settings) if (s.is_active === false) out.add(s.outlet_id);
  return out;
}

// Two lines of one file for the same outlet + PO + requisition -> one PO with the GRNs of both (by GRN number)
export function mergePO(prev, next) {
  if (!prev) return next;
  const grns = [...(prev.grns || [])];
  for (const g of next.grns || []) if (!grns.some((x) => x.grn_no === g.grn_no)) grns.push(g);
  return {
    ...prev,
    delivery_date: prev.delivery_date || next.delivery_date,
    supplier: prev.supplier || next.supplier,
    status: prev.status || next.status,
    grns,
  };
}

export async function handleImport(body, user, env) {
  const purchaseOrders = Array.isArray(body?.purchase_orders) ? body.purchase_orders : [];
  if (!purchaseOrders.length) throw new HttpError(400, 'no purchase orders in this file');
  if (purchaseOrders.length > MAX_ROWS) throw new HttpError(413, `too many rows (max ${MAX_ROWS}) — upload a shorter period`);

  const db = sb(env);
  const pub = sbPublic(env);
  const [outlets, settings] = await Promise.all([
    pub.get('outlets?select=outlet_id,code,name,monitored'),
    db.get('outlet_settings?select=outlet_id,codemax_branch,is_active'),
  ]);
  const resolve = branchResolver(outlets, settings);
  // Left out of the GRN Chaser (franchises 5/10, MFM kiosks 6/10, anything not monitored on the hub): their POs are
  // skipped here, so an upload can never enrol them (12/10: it used to, if a franchise ever showed up in Codemax).
  const excluded = excludedOutlets(outlets, settings);
  const learnt = {};
  const unmatched = new Set();
  const skipped = new Set();
  const byKey = new Map(); // one row per outlet + PO + requisition (Postgres refuses an upsert that touches a row twice)
  for (const p of purchaseOrders) {
    const { id, learnt: isNew } = resolve(p.branch_name);
    if (!id) {
      unmatched.add(p.branch_name || '?');
      continue;
    }
    if (excluded.has(id)) {
      skipped.add(p.branch_name);
      continue;
    }
    if (isNew) learnt[id] = p.branch_name;
    const key = `${id}|${p.po_no}|${p.req_no || ''}`;
    // The same branch spelled two ways in one file lands on the same PO: keep the GRNs of both lines (12/10: the
    // last line used to replace the first, dropping its GRNs)
    byKey.set(key, mergePO(byKey.get(key), { ...p, outlet_id: id }));
  }
  const pos = [...byKey.values()];

  // An outlet that raises POs in Codemax is checked from now on (unless it is excluded above)
  const learntRows = Object.entries(learnt).map(([outlet_id, codemax_branch]) => ({ outlet_id, codemax_branch }));
  if (learntRows.length) await db.upsert('outlet_settings', learntRows, 'outlet_id');

  const [batch] = await db.insertReturning('import_batches', [{
    source: 'codemax:po',
    file_name: String(body.file_name || '').slice(0, 200) || null,
    business_date: null,
    row_count: pos.length,
    imported_by: user.email || user.id,
    notes: [
      body.from && `${body.from} – ${body.to}`,
      unmatched.size && `unmatched: ${[...unmatched].join(', ')}`,
      skipped.size && `not checked (excluded): ${[...skipped].join(', ')}`,
    ].filter(Boolean).join(' · ') || null,
  }]);
  const now = new Date().toISOString();
  const poRows = pos.map((p) => ({
    outlet_id: p.outlet_id,
    po_no: p.po_no,
    req_no: p.req_no || '',
    po_date: p.po_date,
    delivery_date: p.delivery_date || null,
    supplier: p.supplier || null,
    status: p.status || null,
    branch_name: p.branch_name || null,
    batch_id: batch.id,
    updated_at: now,
  }));
  for (let i = 0; i < poRows.length; i += 500) await db.upsert('purchase_orders', poRows.slice(i, i + 500), 'outlet_id,po_no,req_no');
  const grnRows = pos.flatMap((p) => (p.grns || []).map((g) => ({
    outlet_id: p.outlet_id, po_no: p.po_no, req_no: p.req_no || '', grn_no: g.grn_no, grn_date: g.grn_date, source: 'po', updated_at: now,
  })));
  for (let i = 0; i < grnRows.length; i += 1000) await db.upsert('po_grns', grnRows.slice(i, i + 1000), 'outlet_id,po_no,req_no,grn_no');

  // Re-check the last 5 weeks — and further back when this file reaches further: 15/10 a file from 1/9 carried GRNs keyed
  // on 13/10 for POs due 1-9/9, but those days were older than 5 weeks, so their checks stayed "missing" for good.
  const from = recheckFrom(pos, Date.now());
  await db.rpc('run_compliance', { p_from: from, p_to: null });

  // Open POs this file can't update: still without a GRN on the board, but dated before the period this file was
  // exported for (8/10: files exported "from the 1st of the month" left late GRNs on last month's POs unseen).
  const fileFrom = isDate(body.period_from) ? body.period_from : isDate(body.from) ? body.from : null;
  // Only the last STALE_WINDOW_DAYS count, the same "30 days back" the upload card asks for, so a 30-day export never warns.
  const window = new Date(Date.now() + 8 * 3600e3 - STALE_WINDOW_DAYS * 86400e3).toISOString().slice(0, 10);
  const stale = fileFrom ? await staleOpenPOs(db, [...new Set(pos.map((p) => p.outlet_id))], fileFrom, window, outlets) : null;

  return {
    batch_id: batch.id,
    outlets: new Set(pos.map((p) => p.outlet_id)).size,
    purchase_orders: pos.length,
    grns: grnRows.length,
    linked: learntRows.length,
    unmatched: [...unmatched],
    not_checked: [...skipped],
    stale,
  };
}

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

// First day to re-check after an upload: 5 weeks back, or the earliest PO / delivery date in the file if that is older
// (capped at RECHECK_MAX_DAYS so a year-long export can't make one upload re-check everything).
export const RECHECK_MAX_DAYS = 120;
export function recheckFrom(pos, now = Date.now()) {
  const day = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10); // MYT date
  let from = day(now - 35 * 86400e3);
  const floor = day(now - RECHECK_MAX_DAYS * 86400e3);
  for (const p of pos) {
    for (const d of [p.po_date, p.delivery_date]) {
      if (isDate(d) && d < from) from = d;
    }
  }
  return from < floor ? floor : from;
}

// -> null, or { count, oldest, from, outlets: ['030', …] }: POs still listed as missing a GRN on a pending / missing check
// of these outlets (since `since`) whose PO date is before fileFrom — so no upload of this period can ever show their GRN.
export async function staleOpenPOs(db, outletIds, fileFrom, since, outlets = []) {
  if (!outletIds.length) return null;
  const list = outletIds.join(',');
  const [checks, older] = await Promise.all([
    db.get(`compliance_checks?select=outlet_id,missing_refs&submission_type=eq.grn&status=in.(pending,missing)&business_date=gte.${since}&outlet_id=in.(${list})`),
    db.get(`purchase_orders?select=outlet_id,po_no,po_date&po_date=lt.${fileFrom}&po_date=gte.${since}&outlet_id=in.(${list})`),
  ]);
  const open = new Set((checks || []).flatMap((c) => (c.missing_refs || []).map((ref) => `${c.outlet_id}|${ref}`)));
  const hit = new Map();
  for (const p of older || []) if (open.has(`${p.outlet_id}|${p.po_no}`)) hit.set(`${p.outlet_id}|${p.po_no}`, p);
  if (!hit.size) return null;
  const codeOf = Object.fromEntries(outlets.map((o) => [o.outlet_id, o.code]));
  const rows = [...hit.values()];
  return {
    count: rows.length,
    oldest: rows.map((p) => p.po_date).sort()[0],
    from: fileFrom,
    outlets: [...new Set(rows.map((p) => codeOf[p.outlet_id] || '?'))].sort(),
  };
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
