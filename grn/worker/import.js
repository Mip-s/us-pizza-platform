// POST /api/import — operations upload the Codemax Purchases Analysis General through the board.
// The page parses the Excel file (src/importers.js) and sends the POs here; this links each to its outlet by branch
// name and writes them with the service key, then re-checks (SQL run_compliance: every PO due needs a GRN).
//
// body: { file_name, from, to, purchase_orders: [{ po_no, req_no, branch_name, po_date, delivery_date, supplier, status,
//         grns: [{ grn_no, grn_date }] }] }
// Re-uploading updates each PO in place (that is how a PO picks up its GRN once the outlet keys it), so ops can upload
// "last 30 days" daily.

import { sb, sbPublic } from './supabase.js';

const MAX_ROWS = 20000;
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

export async function handleImport(body, user, env) {
  const purchaseOrders = Array.isArray(body?.purchase_orders) ? body.purchase_orders : [];
  if (!purchaseOrders.length) throw new HttpError(400, 'no purchase orders in this file');
  if (purchaseOrders.length > MAX_ROWS) throw new HttpError(413, `too many rows (max ${MAX_ROWS}) — upload a shorter period`);

  const db = sb(env);
  const pub = sbPublic(env);
  const [outlets, settings] = await Promise.all([
    pub.get('outlets?select=outlet_id,code,name'),
    db.get('outlet_settings?select=outlet_id,codemax_branch'),
  ]);
  const resolve = branchResolver(outlets, settings);
  const learnt = {};
  const unmatched = new Set();
  const byKey = new Map(); // one row per outlet + PO + requisition (Postgres refuses an upsert that touches a row twice)
  for (const p of purchaseOrders) {
    const { id, learnt: isNew } = resolve(p.branch_name);
    if (!id) {
      unmatched.add(p.branch_name || '?');
      continue;
    }
    if (isNew) learnt[id] = p.branch_name;
    byKey.set(`${id}|${p.po_no}|${p.req_no || ''}`, { ...p, outlet_id: id });
  }
  const pos = [...byKey.values()];

  // An outlet that raises POs in Codemax is checked from now on (franchises / Singapore never appear here)
  const learntRows = Object.entries(learnt).map(([outlet_id, codemax_branch]) => ({ outlet_id, codemax_branch }));
  if (learntRows.length) await db.upsert('outlet_settings', learntRows, 'outlet_id');

  const [batch] = await db.insertReturning('import_batches', [{
    source: 'codemax:po',
    file_name: String(body.file_name || '').slice(0, 200) || null,
    business_date: null,
    row_count: pos.length,
    imported_by: user.email || user.id,
    notes: [body.from && `${body.from} – ${body.to}`, unmatched.size && `unmatched: ${[...unmatched].join(', ')}`].filter(Boolean).join(' · ') || null,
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

  // Re-check the last 5 weeks
  const from = new Date(Date.now() + 8 * 3600e3 - 35 * 86400e3).toISOString().slice(0, 10);
  await db.rpc('run_compliance', { p_from: from, p_to: null });

  return {
    batch_id: batch.id,
    outlets: new Set(pos.map((p) => p.outlet_id)).size,
    purchase_orders: pos.length,
    grns: grnRows.length,
    linked: learntRows.length,
    unmatched: [...unmatched],
  };
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
