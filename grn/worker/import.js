// POST /api/import — operations upload a Codemax Report Center export through the board.
// The page parses the Excel file (src/importers.js) and sends the rows here; this links them to outlets and
// writes them with the service key. Inserting fires the after_import triggers, which re-check compliance.
//
// body: { file_name, kind: 'do' | 'po' | 'grn' | 'movement', from, to,
//         branches: [{ code, name }], storages: [{ storage, branch_code, branch_name }],
//         deliveries: [...], submissions: [...], purchase_orders: [...] }   (shapes: src/importers.js)
//
// Daily uploads: Delivery Order Listing (deliveries + item lines) and Purchases Analysis General (the outlets' POs
// with their GRN No. / GRN Date). A delivery is linked to its PO by items (SQL match_deliveries); the PO says if and
// when it was GRN'd. The GRN Report Summary is optional — its GRNs are added to po_grns too.

import { sb, sbPublic } from './supabase.js';

const KINDS = ['do', 'po', 'grn', 'movement'];
const TYPES = ['grn', 'opening_count', 'closing_count'];
const MAX_ROWS = 20000;
const lower = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
// Codemax branch code -> outlet code: MY-070 -> 070, SG-003 stays SG-003
const outletCode = (branchCode) => String(branchCode || '').trim().toUpperCase().replace(/^MY-/, '');
const storageName = (storage) => String(storage || '').replace(/\s*\[[^\]]*\]\s*$/, '');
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
  if (!KINDS.includes(body?.kind)) throw new HttpError(400, 'unknown report type');
  const branches = Array.isArray(body.branches) ? body.branches : [];
  const storages = Array.isArray(body.storages) ? body.storages : [];
  const deliveries = Array.isArray(body.deliveries) ? body.deliveries : [];
  const submissions = (Array.isArray(body.submissions) ? body.submissions : []).filter((s) => TYPES.includes(s.submission_type));
  const purchaseOrders = Array.isArray(body.purchase_orders) ? body.purchase_orders : [];
  if (deliveries.length + submissions.length + purchaseOrders.length > MAX_ROWS) throw new HttpError(413, `too many rows (max ${MAX_ROWS}) — upload a shorter period`);

  const db = sb(env);
  const pub = sbPublic(env);
  const [outlets, settings] = await Promise.all([
    pub.get('outlets?select=outlet_id,code,name'),
    db.get('outlet_settings?select=outlet_id,codemax_branch'),
  ]);
  const byCode = Object.fromEntries(outlets.map((o) => [String(o.code).toUpperCase(), o.outlet_id]));
  const byName = {}; // Codemax branch name (lower case) -> outlet
  for (const s of settings) if (s.codemax_branch) byName[lower(s.codemax_branch)] = s.outlet_id;

  // Learn branch names from this file (the GRN report prints code + name). Only the GRN report marks an outlet as
  // "keys GRNs in Codemax" (= gets checked): the DO listing also covers franchises
  // and Singapore, which receive deliveries but never GRN in Codemax.
  const learnt = {};
  for (const b of branches) {
    const id = byCode[outletCode(b.code)];
    if (id && b.name) {
      byName[lower(b.name)] = id;
      if (body.kind !== 'do') learnt[id] = b.name;
    }
  }
  const storageCode = {};
  for (const s of storages) {
    const id = byCode[outletCode(s.branch_code)] || byName[lower(s.branch_name)] || byName[lower(storageName(s.storage))];
    if (id) {
      storageCode[s.storage] = id;
      byName[lower(storageName(s.storage))] ??= id;
      if (!Object.values(settings).some((x) => x.outlet_id === id && x.codemax_branch) && !learnt[id]) learnt[id] = s.branch_name || storageName(s.storage);
    }
  }
  const resolve = (row) =>
    byCode[outletCode(row.branch_code)] || storageCode[row.storage] || byName[lower(storageName(row.storage))] || null;

  // Save what we learnt so the next upload (and the daily checks) know these outlets are in Codemax
  const learntRows = Object.entries(learnt).map(([outlet_id, codemax_branch]) => ({ outlet_id, codemax_branch }));
  if (learntRows.length) await db.upsert('outlet_settings', learntRows, 'outlet_id');

  if (body.kind === 'po') return importPurchaseOrders(body, purchaseOrders, user, db, outlets, settings);

  const unmatched = new Set();
  const withOutlet = (rows) =>
    rows.flatMap((r) => {
      const id = resolve(r);
      if (!id) {
        unmatched.add(r.branch_code || r.storage || '?');
        return [];
      }
      const { branch_code, storage, ...rest } = r;
      return [{ ...rest, outlet_id: id }];
    });
  // One row per key even if the page sent repeats (two files of the same period, an edited sheet): Postgres
  // refuses an upsert that touches the same row twice, and a repeat must never count as a second GRN / delivery.
  const uniq = (rows, key) => [...new Map(rows.map((r) => [key(r), r])).values()];
  const subRows = uniq(withOutlet(submissions), (r) => `${r.outlet_id}|${r.submission_type}|${r.codemax_ref}`);
  const delRows = uniq(withOutlet(deliveries), (r) => r.do_no);
  // Delivery sources with no GRN supplier set (grn_chaser.delivery_sources) are matched against rules.grn_supplier
  let unknownSources = [];
  const srcs = [...new Set(delRows.map((r) => r.source).filter(Boolean))];
  if (srcs.length) {
    const known = new Set((await db.get('delivery_sources?select=source')).map((r) => r.source));
    unknownSources = srcs.filter((x) => !known.has(x));
  }

  const [batch] = await db.insertReturning('import_batches', [{
    source: `codemax:${body.kind}`,
    file_name: String(body.file_name || '').slice(0, 200) || null,
    business_date: body.from && body.from === body.to ? body.from : null,
    row_count: subRows.length + delRows.length,
    imported_by: user.email || user.id,
    notes: [body.from && `${body.from} – ${body.to}`, unmatched.size && `unmatched: ${[...unmatched].join(', ')}`].filter(Boolean).join(' · ') || null,
  }]);

  // GRNs / counts first, then deliveries: each insert re-checks compliance (trigger), the last one sees both.
  // Re-uploading the same file is safe: existing GRNs / counts are kept, deliveries are updated.
  for (let i = 0; i < subRows.length; i += 1000) {
    await db.upsert('stock_submissions', subRows.slice(i, i + 1000).map((r) => ({ ...r, batch_id: batch.id })), 'outlet_id,submission_type,codemax_ref', { ignore: true });
  }
  // GRN report: each GRN names its PO (Source Document No) -> also a GRN of that PO
  const poGrns = uniq(
    subRows.filter((r) => r.submission_type === 'grn' && r.raw?.po_no && r.business_date)
      .map((r) => ({ outlet_id: r.outlet_id, po_no: r.raw.po_no, grn_no: r.codemax_ref, grn_date: r.business_date, source: 'grn' })),
    (r) => `${r.outlet_id}|${r.po_no}|${r.grn_no}`
  );
  for (let i = 0; i < poGrns.length; i += 1000) {
    await db.upsert('po_grns', poGrns.slice(i, i + 1000), 'outlet_id,po_no,grn_no', { ignore: true });
  }
  for (let i = 0; i < delRows.length; i += 1000) {
    await db.upsert('deliveries', delRows.slice(i, i + 1000).map((r) => ({ ...r, batch_id: batch.id })), 'do_no');
  }
  // Newly linked outlets get their daily checks straight away
  if (learntRows.length) await db.rpc('run_compliance', { p_from: body.from || null, p_to: null });

  return {
    batch_id: batch.id,
    outlets: new Set([...subRows, ...delRows].map((r) => r.outlet_id)).size,
    submissions: subRows.length,
    deliveries: delRows.length,
    linked: learntRows.length,
    unmatched: [...unmatched],
    unknown_sources: unknownSources,
  };
}

// Purchases Analysis General: the outlets' POs (+ items) and the GRNs keyed against them. Re-uploading updates each
// PO in place (that is how a PO picks up its GRN once the outlet keys it), so ops can upload "last 30 days" daily.
async function importPurchaseOrders(body, purchaseOrders, user, db, outlets, settings) {
  const resolve = branchResolver(outlets, settings);
  const learnt = {};
  const unmatched = new Set();
  const rows = [];
  for (const p of purchaseOrders) {
    const { id, learnt: isNew } = resolve(p.branch_name);
    if (!id) {
      unmatched.add(p.branch_name || '?');
      continue;
    }
    if (isNew) learnt[id] = p.branch_name;
    rows.push({ ...p, outlet_id: id });
  }
  // An outlet that raises POs in Codemax is checked from now on (franchises / Singapore never appear here)
  const learntRows = Object.entries(learnt).map(([outlet_id, codemax_branch]) => ({ outlet_id, codemax_branch }));
  if (learntRows.length) await db.upsert('outlet_settings', learntRows, 'outlet_id');

  const byKey = new Map(rows.map((r) => [`${r.outlet_id}|${r.po_no}`, r]));
  const pos = [...byKey.values()];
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
    po_date: p.po_date,
    delivery_date: p.delivery_date || null,
    supplier: p.supplier || null,
    status: p.status || null,
    branch_name: p.branch_name || null,
    items: p.items || null,
    line_count: p.line_count ?? null,
    ordered_value: p.ordered_value ?? null,
    batch_id: batch.id,
    updated_at: now,
  }));
  for (let i = 0; i < poRows.length; i += 500) await db.upsert('purchase_orders', poRows.slice(i, i + 500), 'outlet_id,po_no');
  const grnRows = pos.flatMap((p) => (p.grns || []).map((g) => ({
    outlet_id: p.outlet_id, po_no: p.po_no, grn_no: g.grn_no, grn_date: g.grn_date, source: 'po', updated_at: now,
  })));
  for (let i = 0; i < grnRows.length; i += 1000) await db.upsert('po_grns', grnRows.slice(i, i + 1000), 'outlet_id,po_no,grn_no');

  // Re-check the last 5 weeks: deliveries are matched to these POs and their GRNs counted
  const from = new Date(Date.now() + 8 * 3600e3 - 35 * 86400e3).toISOString().slice(0, 10);
  await db.rpc('run_compliance', { p_from: from, p_to: null });

  return {
    batch_id: batch.id,
    outlets: new Set(pos.map((p) => p.outlet_id)).size,
    purchase_orders: pos.length,
    grns: grnRows.length,
    submissions: 0,
    deliveries: 0,
    linked: learntRows.length,
    unmatched: [...unmatched],
    unknown_sources: [],
  };
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
