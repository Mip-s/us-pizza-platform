// Worker import (worker/import.js) against a fake Supabase: the Purchases Analysis upload links each PO to its outlet
// by branch name, stores its items and every GRN on it, then re-checks; the DO listing keeps item lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleImport, branchResolver, nameKey } from '../worker/import.js';

const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' };
const user = { id: 'u1', email: 'ops@uspizza.com' };

function fakeSupabase() {
  const writes = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace('/rest/v1/', '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    const reply = (x, status = 200) => new Response(x === null ? '' : JSON.stringify(x), { status });
    if (init.method === 'GET' && path === 'outlets') {
      return reply([
        { outlet_id: 'o30', code: '030', name: 'US Pizza Dpulze Shopping Centre' },
        { outlet_id: 'o51', code: '051', name: 'US Pizza Taman Connaught' },
        { outlet_id: 'o78', code: '078', name: 'US Pizza Lucerne Residence Penang' },
      ]);
    }
    if (init.method === 'GET' && path === 'outlet_settings') {
      return reply([{ outlet_id: 'o78', codemax_branch: 'Lucernce Square' }, { outlet_id: 'o30', codemax_branch: null }]);
    }
    if (init.method === 'GET' && path === 'delivery_sources') return reply([{ source: 'PKT-KL' }]);
    if (init.method === 'POST' && path === 'import_batches') return reply([{ id: 7 }], 201);
    writes.push({ method: init.method, path, query: u.search, body });
    return reply(null, 201);
  };
  return writes;
}

const po = (po_no, branch_name, grns = [], items = { USRW1: 2 }) => ({
  po_no, branch_name, po_date: '2026-09-11', delivery_date: '2026-09-16', supplier: 'MY US FOOD SDN BHD', status: 'APPROVED',
  grns, items, line_count: Object.keys(items).length, ordered_value: 100,
});

test('branch names: learnt Codemax name first, then the outlet name (spacing, case, "US Pizza" ignored)', () => {
  const r = branchResolver(
    [{ outlet_id: 'o30', name: 'US Pizza Dpulze Shopping Centre' }, { outlet_id: 'o78', name: 'US Pizza Lucerne Residence Penang' }],
    [{ outlet_id: 'o78', codemax_branch: 'Lucernce Square' }]
  );
  assert.deepEqual(r('Lucernce  Square'), { id: 'o78', learnt: false });
  assert.deepEqual(r('DPULZE shopping centre'), { id: 'o30', learnt: true });
  assert.deepEqual(r('Main Office'), { id: null });
  assert.equal(nameKey('US Pizza  Kota-Damansara'), 'kotadamansara');
});

test('Purchases Analysis upload: POs + every GRN on them, outlets linked by name, then a re-check', async () => {
  const writes = fakeSupabase();
  const r = await handleImport({
    kind: 'po', file_name: 'REPORT_Purchases_Analysis_General.xlsx', from: '2026-09-01', to: '2026-10-02',
    branches: [{ code: null, name: 'Dpulze Shopping Centre' }],
    purchase_orders: [
      po('PO-16216', 'Dpulze Shopping Centre', [{ grn_no: 'GRN/26/0007991', grn_date: '2026-09-18' }, { grn_no: 'GRN/26/0007992', grn_date: '2026-09-18' }]),
      po('PO-16340', 'Dpulze Shopping Centre'),
      po('PO-1', 'Lucernce Square'),
      po('PO-2', 'Main Office'),
    ],
  }, user, env);
  assert.equal(r.purchase_orders, 3);
  assert.equal(r.grns, 2);
  assert.deepEqual(r.unmatched, ['Main Office']);
  assert.equal(r.linked, 1); // 030 found by its outlet name -> saved as a Codemax branch (checked from now on)

  const settings = writes.find((w) => w.path === 'outlet_settings');
  assert.deepEqual(settings.body, [{ outlet_id: 'o30', codemax_branch: 'Dpulze Shopping Centre' }]);
  const pos = writes.find((w) => w.path === 'purchase_orders');
  assert.match(pos.query, /on_conflict=outlet_id,po_no/);
  assert.deepEqual(pos.body.map((p) => [p.outlet_id, p.po_no]), [['o30', 'PO-16216'], ['o30', 'PO-16340'], ['o78', 'PO-1']]);
  assert.deepEqual(pos.body[0].items, { USRW1: 2 });
  assert.equal(pos.body[0].batch_id, 7);
  const grns = writes.find((w) => w.path === 'po_grns');
  assert.deepEqual(grns.body.map((g) => [g.po_no, g.grn_no, g.grn_date, g.source]),
    [['PO-16216', 'GRN/26/0007991', '2026-09-18', 'po'], ['PO-16216', 'GRN/26/0007992', '2026-09-18', 'po']]);
  const rpc = writes.find((w) => w.path === 'rpc/run_compliance');
  assert.ok(rpc && rpc.body.p_from, 're-checks after the upload');
});

test('DO listing upload keeps item lines and the sales order', async () => {
  const writes = fakeSupabase();
  await handleImport({
    kind: 'do', file_name: 'do.xlsx', from: '2026-09-16', to: '2026-09-16',
    branches: [{ code: 'MY-030', name: 'DPULZE' }],
    deliveries: [{ do_no: 'DO-05490', branch_code: 'MY-030', delivery_date: '2026-09-16', status: 'SHIPPED', source: 'PKT-KL',
      item_count: 2, total_cost: 10, so_no: 'SO-05046', items: { USRW1: 1, USRW2: 3 }, raw: { customer_po: 'PO/26/0008217' } }],
  }, user, env);
  const d = writes.find((w) => w.path === 'deliveries');
  assert.equal(d.body[0].outlet_id, 'o30');
  assert.deepEqual(d.body[0].items, { USRW1: 1, USRW2: 3 });
  assert.equal(d.body[0].so_no, 'SO-05046');
});

test('GRN report (optional) also adds each GRN to its PO', async () => {
  const writes = fakeSupabase();
  await handleImport({
    kind: 'grn', file_name: 'grn.xlsx', from: '2026-09-18', to: '2026-09-18',
    branches: [{ code: 'MY-030', name: 'Dpulze Shopping Centre' }],
    submissions: [{ submission_type: 'grn', branch_code: 'MY-030', codemax_ref: 'GRN/26/0007991', business_date: '2026-09-18',
      raw: { po_no: 'PO-16216' } }],
  }, user, env);
  const g = writes.find((w) => w.path === 'po_grns');
  assert.deepEqual(g.body, [{ outlet_id: 'o30', po_no: 'PO-16216', grn_no: 'GRN/26/0007991', grn_date: '2026-09-18', source: 'grn' }]);
  assert.match(g.query, /on_conflict=outlet_id,po_no,grn_no/);
});
