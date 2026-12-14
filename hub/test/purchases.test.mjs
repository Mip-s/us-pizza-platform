// Purchases Analysis General parser (src/uploads/purchases.js): the only Codemax report the GRN Chaser uses, uploaded on the hub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPurchasesWorkbook as readWorkbook, parsePurchaseOrders, ymd, docRef, isCancelled } from '../src/uploads/purchases.js';

const PO_HEAD = ['P.O. No.', 'P.O. Date', 'Delivery Date', 'Requisition No.', 'GRN No.', 'GRN Date', 'Branch', 'Department', 'Supplier Code',
  'Supplier Name', 'Status', 'Grand Total (w/ Tax)'];
const PO_DETAIL = ['P.O. No.', 'Item Code', 'Item Description', 'Ordered Qty', 'Fulfilled Qty', 'WriteOff Qty', 'UOM', 'Tax Code',
  'Unit Cost (w/ Tax)', 'SubTotal (w/ Tax)'];
const poRow = (no, grn, grnDate, branch = 'Dpulze Shopping Centre', status = 'APPROVED', supplier = 'MY US FOOD SDN BHD') =>
  [no, '11/09/2026', '16/09/2026', 'REQ/1', grn, grnDate, branch, 'OTHERS', '400-M0001', supplier, status, 100];
const poSummary = [['Purchases Analysis General (01/09/2026 - 30/09/2026)'], PO_HEAD,
  poRow('PO-16216', 'GRN/26/0007991', '18/09/2026'),
  poRow('PO-16216', 'GRN/26/0007992', '18/09/2026'), // same PO, 2nd GRN -> one PO with two GRNs
  poRow('PO-16340', '', ''),                         // not received yet
  poRow('PO-16341 Kiara Bay', '-', '', 'Kiara Bay', 'CANCELLED', 'BGS TRADING SDN. BHD.'),
  PO_HEAD,                                           // header pasted again -> skipped
  [null, null, null, null, null, null, null, null, null, null, 'Grand Total:', 300]];

test('Purchases Analysis: one PO per number, every GRN on it, any supplier', () => {
  const r = parsePurchaseOrders(poSummary);
  assert.equal(r.stats.pos, 3);
  assert.equal(r.stats.received, 1);
  assert.equal(r.stats.grns, 2);
  assert.equal(r.stats.cancelled, 1);
  const p = r.purchase_orders.find((x) => x.po_no === 'PO-16216');
  assert.deepEqual(p.grns, [{ grn_no: 'GRN/26/0007991', grn_date: '2026-09-18' }, { grn_no: 'GRN/26/0007992', grn_date: '2026-09-18' }]);
  assert.equal(p.branch_name, 'Dpulze Shopping Centre');
  assert.equal(p.po_date, '2026-09-11');
  assert.equal(p.delivery_date, '2026-09-16');
  assert.equal(p.supplier, 'MY US FOOD SDN BHD');
  assert.deepEqual(r.purchase_orders.find((x) => x.po_no === 'PO-16340').grns, []);
  const c = r.purchase_orders.find((x) => x.po_no === 'PO-16341'); // outlet name after the number is dropped
  assert.equal(c.supplier, 'BGS TRADING SDN. BHD.');
  assert.deepEqual(c.grns, []);
  assert.deepEqual(r.branches, ['Dpulze Shopping Centre', 'Kiara Bay']);
  assert.equal(r.from, '2026-09-11');
});

test('a P.O. No. can repeat (other branch, or other requisition at the same branch): each is its own PO', () => {
  const row = (no, req, branch, supplier, grn) => [no, '22/08/2026', '26/08/2026', req, grn, grn ? '24/08/2026' : '', branch, 'OTHERS', 'S', supplier, 'APPROVED', 1];
  const r = parsePurchaseOrders([PO_HEAD,
    row('PO-15479', 'REQ/26/0006915', 'USJ Taipan', 'BGS TRADING SDN. BHD.', 'GRN/1'),
    row('PO-15479', 'REQ/26/0006915', 'USJ Taipan', 'BGS TRADING SDN. BHD.', 'GRN/2'),
    row('PO-15479', 'REQ/26/0006869', 'Ayer Keroh', 'ATLAS EDIBLE ICE', ''),
    row('PO-01548', 'REQ/26/0000524', 'West Coast Plaza', 'EB FOOD', 'GRN/3'),
    row('PO-01548', 'REQ/26/0000525', 'West Coast Plaza', 'LEONG HUP', '')]);
  assert.equal(r.stats.pos, 4);
  const at = (b, req) => r.purchase_orders.find((p) => p.branch_name === b && p.req_no === req);
  assert.deepEqual(at('USJ Taipan', 'REQ/26/0006915').grns.map((g) => g.grn_no), ['GRN/1', 'GRN/2']);
  assert.deepEqual(at('Ayer Keroh', 'REQ/26/0006869').grns, []); // not given USJ Taipan's GRNs
  assert.deepEqual(at('West Coast Plaza', 'REQ/26/0000525').grns, []);
  assert.equal(at('West Coast Plaza', 'REQ/26/0000525').supplier, 'LEONG HUP');
});

test('readWorkbook finds the Purchases Analysis on any sheet (Detail optional), refuses anything else', () => {
  const both = readWorkbook([{ sheet: 'Detail', data: [PO_DETAIL] }, { sheet: 'Summary', data: poSummary }]);
  assert.equal(both.result.stats.pos, 3);
  assert.equal(readWorkbook([{ sheet: 'Summary', data: poSummary }]).result.stats.pos, 3);
  assert.deepEqual(readWorkbook([{ sheet: 'Sheet1', data: [['Delivery Order No.', 'Delivery Order Date', 'Debtor Branch Code']] }]), { error: 'unknown' });
  assert.deepEqual(readWorkbook([{ sheet: 'Detail', data: [PO_DETAIL] }]), { error: 'unknown' });
});

test('dates and document numbers', () => {
  assert.equal(ymd('02/10/2026'), '2026-10-02');
  assert.equal(ymd(new Date(2026, 9, 2)), '2026-10-02');
  assert.equal(ymd(''), null);
  assert.equal(docRef('po/26/0007920 SS2'), 'PO/26/0007920');
  assert.equal(docRef('-'), null);
});

test('export period is read from the report title (8/10)', async () => {
  const { parsePurchaseOrders } = await import('../src/uploads/purchases.js');
  const r = parsePurchaseOrders([
    ['Purchases Analysis General (01/10/2026 - 31/10/2026)'],
    ['P.O. No.', 'P.O. Date', 'Delivery Date', 'Requisition No.', 'GRN No.', 'GRN Date', 'Branch', 'Status'],
    ['PO-1', '03/10/2026', '04/10/2026', 'REQ/1', '', '', 'SS15', 'APPROVED'],
  ]);
  assert.equal(r.period_from, '2026-10-01');
  assert.equal(r.period_to, '2026-10-31');
});

test('12/10: cancelled = status starts with "cancel" (same rule as grn_chaser.po_cancelled)', () => {
  assert.equal(isCancelled('CANCELLED'), true);
  assert.equal(isCancelled(' cancelled '), true);
  assert.equal(isCancelled('COMPLETED (PARTIAL)'), false);
  assert.equal(isCancelled('NOT CANCELLED'), false);
  assert.equal(isCancelled(null), false);
});
