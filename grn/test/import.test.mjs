// Worker import (worker/import.js) against a fake Supabase: the Purchases Analysis upload links each PO to its outlet
// by branch name, stores it with every GRN on it, then re-checks.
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
    if (init.method === 'POST' && path === 'import_batches') return reply([{ id: 7 }], 201);
    writes.push({ method: init.method, path, query: u.search, body });
    return reply(null, 201);
  };
  return writes;
}

const po = (po_no, branch_name, grns = [], req_no = 'REQ/1') => ({
  po_no, req_no, branch_name, po_date: '2026-09-11', delivery_date: '2026-09-16', supplier: 'BGS TRADING SDN. BHD.', status: 'APPROVED', grns,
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
    file_name: 'REPORT_Purchases_Analysis_General.xlsx', from: '2026-09-01', to: '2026-10-02',
    purchase_orders: [
      po('PO-16216', 'Dpulze Shopping Centre', [{ grn_no: 'GRN/26/0007991', grn_date: '2026-09-18' }, { grn_no: 'GRN/26/0007992', grn_date: '2026-09-18' }]),
      po('PO-16340', 'Dpulze Shopping Centre'),
      po('PO-16340', 'Dpulze Shopping Centre'), // same PO twice (two files) -> one row
      po('PO-1', 'Lucernce Square'),
      po('PO-1', 'Lucernce Square', [], 'REQ/2'), // same number, other requisition -> its own PO
      po('PO-2', 'Main Office'),
    ],
  }, user, env);
  assert.equal(r.purchase_orders, 4);
  assert.equal(r.grns, 2);
  assert.deepEqual(r.unmatched, ['Main Office']);
  assert.equal(r.linked, 1); // 030 found by its outlet name -> saved as a Codemax branch (checked from now on)

  const settings = writes.find((w) => w.path === 'outlet_settings');
  assert.deepEqual(settings.body, [{ outlet_id: 'o30', codemax_branch: 'Dpulze Shopping Centre' }]);
  const pos = writes.find((w) => w.path === 'purchase_orders');
  assert.match(pos.query, /on_conflict=outlet_id,po_no,req_no/);
  assert.deepEqual(pos.body.map((p) => [p.outlet_id, p.po_no, p.req_no]),
    [['o30', 'PO-16216', 'REQ/1'], ['o30', 'PO-16340', 'REQ/1'], ['o78', 'PO-1', 'REQ/1'], ['o78', 'PO-1', 'REQ/2']]);
  assert.equal(pos.body[0].batch_id, 7);
  assert.equal(pos.body[0].supplier, 'BGS TRADING SDN. BHD.');
  const grns = writes.find((w) => w.path === 'po_grns');
  assert.match(grns.query, /on_conflict=outlet_id,po_no,req_no,grn_no/);
  assert.deepEqual(grns.body.map((g) => [g.po_no, g.req_no, g.grn_no, g.grn_date, g.source]),
    [['PO-16216', 'REQ/1', 'GRN/26/0007991', '2026-09-18', 'po'], ['PO-16216', 'REQ/1', 'GRN/26/0007992', '2026-09-18', 'po']]);
  const rpc = writes.find((w) => w.path === 'rpc/run_compliance');
  assert.ok(rpc && rpc.body.p_from, 're-checks after the upload');
});

test('a file with no purchase orders is refused', async () => {
  fakeSupabase();
  await assert.rejects(handleImport({ file_name: 'x.xlsx', purchase_orders: [] }, user, env), /no purchase orders/);
});
