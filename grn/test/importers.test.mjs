// node --test test/  — Codemax export parsing (src/importers.js), with rows shaped like the real exports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detect, readWorkbook, parseGrn, parseDeliveryOrders, parsePurchaseOrders, parseMovement, movementTypes, defaultCountTypes, stamp } from '../src/importers.js';

const GRN_HEAD = ['GRN Date', 'GRN No', 'Source Document No', 'Is GRN Cancelled', 'PO Delivery Date', 'Supplier Code', 'Supplier Name',
  'Supplier DO/Invoice No', 'Branch Code', 'Branch Name', 'Remarks', 'Category', 'Sub Category', 'Item Code', 'Item Description', 'PO Unit Price', 'Quantity'];
const grnRow = (date, no, po, cancelled, poDate, code, qty = 2) =>
  [date, no, po, cancelled, poDate, 'S1', 'MY US FOOD SDN BHD', 'DO1', code, 'Bangi Shoplot', '', 'FOOD', '', 'X1', 'Item', 10, qty];

test('GRN report: one GRN per GRN No, dated by the GRN date, no deliveries (those come from the DO listing)', () => {
  const rows = [['GRN REPORT SUMMARY (01/09/2026 - 30/09/2026)'], GRN_HEAD,
    grnRow('01/09/2026', 'GRN/1', 'PO-1', 'NO', '02/09/2026', 'MY-070'),
    grnRow('01/09/2026', 'GRN/1', 'PO-1', 'NO', '02/09/2026', 'MY-070', 3),    // 2nd line of the same GRN
    grnRow('05/09/2026', 'GRN/2', 'PO-2', 'NO', '03/09/2026', 'MY-070'),
    grnRow('06/09/2026', 'GRN/3', 'PO-3', 'YES', '06/09/2026', 'MY-070')];     // cancelled -> ignored
  assert.equal(detect(rows), 'grn');
  const r = parseGrn(rows);
  assert.equal(r.stats.grns, 2);
  assert.equal(r.stats.cancelled, 1);
  assert.equal(r.deliveries.length, 0);
  const g1 = r.submissions.find((s) => s.codemax_ref === 'GRN/1');
  assert.equal(g1.item_count, 2);
  assert.equal(g1.total_value, 50);
  assert.equal(g1.supplier, 'MY US FOOD SDN BHD');
  const g2 = r.submissions.find((s) => s.codemax_ref === 'GRN/2');
  assert.equal(g2.business_date, '2026-09-05');
  assert.equal(g2.submitted_at, '2026-09-05T00:00:00+08:00');
  assert.equal(g2.raw.po_no, 'PO-2');
});

const DO_HEAD = ['Delivery Order No.', 'Delivery Order Date', 'Source Doc No.', 'Delivered Date', 'Approved By', 'Approved Date', 'Status',
  'Created By', 'Created Date', 'Remarks', 'Driver Name', 'Branch Code', 'Branch Name', 'Debtor Code', 'Debtor Name', 'Debtor Branch Code',
  'Debtor Branch Name', 'Customer PO No.', 'Item Code', 'Item Name', 'Item Quantity', 'UOM', 'Unit Price', 'SubTotal'];
const doRow = (no, date, status, debtor, po, sub = 10, delivered = null) =>
  [no, date, 'SO-1', delivered, '', null, status, 'x@my.uspizza.com', date, null, ' ', 'PKT-KL', 'WAREHOUSE PKT', '300-M0006',
    'MY US PIZZA SDN BHD', debtor, 'SS2', po, 'USRW1', 'Dough', 1, 'CTN', sub, sub];
const footer = (total) => [...Array(DO_HEAD.length - 2).fill(null), 'Grand Total', total];

test('Delivery order listing: one delivery per DO to an outlet, internal transfers skipped, footers not duplicates', () => {
  const rows = [['Delivery Order By Delivery Date (01/09/2026 - 30/09/2026)'], DO_HEAD,
    doRow('DO-05135', '01/09/2026', 'SHIPPED', 'MY-005', 'PO/26/0007920 SS2', 600),
    doRow('DO-05135', '01/09/2026', 'SHIPPED', 'MY-005', 'PO/26/0007920 SS2', 30),
    footer(630), [], footer(630),
    doRow('DO/26/0003876', '02/09/2026', 'SHIPPED', '', ''),                         // warehouse -> kitchen
    doRow('DO/26/0003876', '02/09/2026', 'SHIPPED', '', '', 20),
    doRow('DO-05700', '30/09/2026', 'CONFIRMED', 'MY-081A', 'USPCK5171 KD'),
    doRow('DO-05701', '29/09/2026', 'SHIPPED', 'MY-070', '', 5, '28/09/2026')];     // delivered date wins
  assert.equal(detect(rows), 'do');
  const r = parseDeliveryOrders(rows);
  assert.equal(r.stats.deliveries, 3);
  assert.equal(r.stats.internal, 1);
  assert.equal(r.stats.dupes, 0);
  assert.deepEqual(r.stats.statuses, { SHIPPED: 2, CONFIRMED: 1 });
  const d = r.deliveries.find((x) => x.do_no === 'DO-05135');
  assert.deepEqual([d.branch_code, d.delivery_date, d.item_count, d.total_cost, d.raw.customer_po, d.source], ['MY-005', '2026-09-01', 2, 630, 'PO/26/0007920', 'PKT-KL']);
  assert.deepEqual(r.stats.sources, { 'PKT-KL': 3 });
  assert.equal(r.deliveries.find((x) => x.do_no === 'DO-05701').delivery_date, '2026-09-28');
  assert.deepEqual(r.branches.map((b) => b.code).sort(), ['MY-005', 'MY-070', 'MY-081A']);
});

const MV_HEAD = ['Movement Date', 'Product Code', 'Product Name', 'Storage Location', 'Qty IN', 'IN UOM', 'Qty OUT', 'OUT UOM', 'Created By', 'Remarks'];
const mv = (when, storage, remarks) => [when, 'P1', 'Item', storage, 0, 'KG', 1, 'KG', 'staff@x', remarks];

test('Stock movement: count rows -> sessions -> opening / close count of the right business day', () => {
  const S = 'Bangi Shoplot [RM]';
  const rows = [MV_HEAD,
    mv('01/09/2026 11:34:09 AM', 'Bangi Shoplot [FG]', '(POS ADJUSTMENT) MY-070 | P1 | 042/1'),
    mv('02/09/2026 09:05:00 AM', S, '(STOCK TAKE) ST-1'),
    mv('02/09/2026 09:40:00 AM', S, '(STOCK TAKE) ST-1'),     // same session (gap 35 min)
    mv('02/09/2026 11:42:00 AM', S, '(STOCK TAKE) ST-2'),     // new session, still opening time
    mv('02/09/2026 10:15:00 PM', S, '(STOCK TAKE) ST-3'),     // close count of 2/9
    mv('03/09/2026 01:10:00 AM', S, '(STOCK TAKE) ST-4'),     // after midnight -> close count of 2/9
    mv('-', S, 'No movement')];
  assert.equal(detect(rows), 'movement');
  const types = movementTypes(rows);
  assert.deepEqual(defaultCountTypes(types), ['STOCK TAKE']);
  const r = parseMovement(rows, ['STOCK TAKE']);
  const got = r.submissions.map((s) => [s.submission_type, s.business_date, s.submitted_at.slice(11, 16), s.item_count]);
  assert.deepEqual(got, [
    ['opening_count', '2026-09-02', '09:05', 2],
    ['opening_count', '2026-09-02', '11:42', 1],
    ['closing_count', '2026-09-02', '22:15', 1],
    ['closing_count', '2026-09-02', '01:10', 1],
  ]);
  // storage linked through the branch name (the RM storage has no POS rows) — the Worker resolves it by name
  assert.equal(r.storages.find((s) => s.storage === S).branch_name, 'Bangi Shoplot');
  assert.equal(r.storages.find((s) => s.storage === 'Bangi Shoplot [FG]').branch_code, 'MY-070');
});

test('timestamps: 12 AM / 12 PM', () => {
  assert.equal(stamp('01/09/2026 12:05:09 AM').iso, '2026-09-01T00:05:09+08:00');
  assert.equal(stamp('01/09/2026 12:38:47 PM').iso, '2026-09-01T12:38:47+08:00');
  assert.equal(stamp('29/09/2026 02:36:00 PM').iso, '2026-09-29T14:36:00+08:00');
});

test('Identical lines are kept (same item keyed twice on one GRN), a header pasted twice is skipped', () => {
  const line1 = grnRow('01/09/2026', 'GRN/1', 'PO-1', 'NO', '01/09/2026', 'MY-070');
  const rows = [GRN_HEAD, line1, [...line1], GRN_HEAD, grnRow('02/09/2026', 'GRN/2', 'PO-2', 'NO', '02/09/2026', 'MY-070')];
  const r = parseGrn(rows);
  assert.equal(r.stats.rows, 3);
  assert.equal(r.submissions.length, 2);
  assert.equal(r.submissions.find((x) => x.codemax_ref === 'GRN/1').item_count, 2);
});


// ---------------- Purchases Analysis General + auto-detect (one drop zone) ----------------
const PO_HEAD = ['P.O. No.', 'P.O. Date', 'Delivery Date', 'Requisition No.', 'GRN No.', 'GRN Date', 'Branch', 'Department', 'Supplier Code',
  'Supplier Name', 'Status', 'Grand Total (w/ Tax)'];
const PO_DETAIL = ['P.O. No.', 'Item Code', 'Item Description', 'Ordered Qty', 'Fulfilled Qty', 'WriteOff Qty', 'UOM', 'Tax Code',
  'Unit Cost (w/ Tax)', 'SubTotal (w/ Tax)'];
const poRow = (no, grn, grnDate, branch = 'Dpulze Shopping Centre', status = 'APPROVED') =>
  [no, '11/09/2026', '16/09/2026', 'REQ/1', grn, grnDate, branch, 'OTHERS', '400-M0001', 'MY US FOOD SDN BHD', status, 100];
const poSummary = [['Purchases Analysis General (01/09/2026 - 30/09/2026)'], PO_HEAD,
  poRow('PO-16216', 'GRN/26/0007991', '18/09/2026'),
  poRow('PO-16216', 'GRN/26/0007992', '18/09/2026'), // same PO, 2nd GRN -> one PO with two GRNs
  poRow('PO-16340', '', ''),                         // not received yet
  [null, null, null, null, null, null, null, null, null, null, 'Grand Total:', 300]];
const poDetail = [['Purchases Analysis General (01/09/2026 - 30/09/2026)'], PO_DETAIL,
  ['PO-16216', 'USRW00205', 'Large dough', 4, 4, 0, 'CTN', 'STE', 10, 40],
  ['PO-16216', 'usrw00221 ', 'Bolognese', 2, 2, 0, 'BOX', 'STE', 5, 10],
  ['PO-16340', 'USRW00487', 'Sauce', 1, 0, 0, 'BTL', 'STE', 114, 0]];

test('Purchases Analysis: one PO per number, every GRN on it, items from the Detail sheet', () => {
  assert.equal(detect(poSummary), 'po');
  const r = parsePurchaseOrders(poSummary, poDetail);
  assert.equal(r.stats.pos, 2);
  assert.equal(r.stats.received, 1);
  assert.equal(r.stats.grns, 2);
  const p = r.purchase_orders.find((x) => x.po_no === 'PO-16216');
  assert.deepEqual(p.grns, [{ grn_no: 'GRN/26/0007991', grn_date: '2026-09-18' }, { grn_no: 'GRN/26/0007992', grn_date: '2026-09-18' }]);
  assert.deepEqual(p.items, { USRW00205: 4, USRW00221: 2 }); // codes upper-cased and trimmed
  assert.equal(p.line_count, 2);
  assert.equal(p.ordered_value, 50);
  assert.equal(p.branch_name, 'Dpulze Shopping Centre');
  assert.equal(p.po_date, '2026-09-11');
  assert.equal(p.delivery_date, '2026-09-16');
  assert.deepEqual(r.purchase_orders.find((x) => x.po_no === 'PO-16340').grns, []);
  assert.deepEqual(r.branches, [{ code: null, name: 'Dpulze Shopping Centre' }]);
});

test('Delivery order listing keeps item lines and the sales order number (links the delivery to its PO)', () => {
  const rows = [['Delivery Order By Delivery Date'], DO_HEAD,
    doRow('DO-1', '16/09/2026', 'CONFIRMED', 'MY-030', 'PO/26/0008217', 10),
    [...doRow('DO-1', '16/09/2026', 'CONFIRMED', 'MY-030', 'PO/26/0008217', 5).slice(0, 18), 'USRW2', 'Sauce', 3, 'BOX', 5, 5]];
  const d = parseDeliveryOrders(rows).deliveries[0];
  assert.equal(d.so_no, 'SO-1');
  assert.deepEqual(d.items, { USRW1: 1, USRW2: 3 });
  assert.equal(d.status, 'CONFIRMED');
});

test('readWorkbook recognises each report by its headings, whatever the file is called', () => {
  const doSheet = [['Delivery Order By Delivery Date'], DO_HEAD, doRow('DO-1', '16/09/2026', 'SHIPPED', 'MY-030', 'PO/26/1')];
  assert.equal(readWorkbook([{ sheet: 'DETAIL', data: doSheet }]).kind, 'do');
  const po = readWorkbook([{ sheet: 'Summary', data: poSummary }, { sheet: 'Detail', data: poDetail }]);
  assert.equal(po.kind, 'po');
  assert.equal(po.result.stats.pos, 2);
  // PO summary exported without its Detail sheet: recognised, but refused (items are needed to link deliveries)
  assert.deepEqual(readWorkbook([{ sheet: 'Summary', data: poSummary }]), { kind: 'po', error: 'no_po_detail' });
  const grn = [['GRN REPORT SUMMARY'], GRN_HEAD, grnRow('01/09/2026', 'GRN/1', 'PO-1', 'NO', '02/09/2026', 'MY-070')];
  assert.equal(readWorkbook([{ sheet: 'Summary', data: grn }]).kind, 'grn');
  assert.deepEqual(readWorkbook([{ sheet: 'Sheet1', data: [['Sales Order Listing'], ['Sales Order No.', 'Item Code']] }]), { kind: null, error: 'unknown' });
});
