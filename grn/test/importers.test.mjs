// node --test test/  — Codemax export parsing (src/importers.js), with rows shaped like the real exports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detect, parseGrn, parseDeliveryOrders, parseMovement, parseBalance, movementTypes, defaultCountTypes, stamp } from '../src/importers.js';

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
  assert.deepEqual([d.branch_code, d.delivery_date, d.item_count, d.total_cost, d.raw.customer_po], ['MY-005', '2026-09-01', 2, 630, 'PO/26/0007920']);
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

test('Stock balance: storage -> branch', () => {
  const rows = [['Stock Balance (Stock Value By Date) (Finished Goods) (Closing Balance as at 28/09/2026)'],
    ['Item Code', 'Item Description', 'Branch Code', 'Branch Name', 'Storage Code', 'Storage Name', 'Quantity', 'UOM (Inv)'],
    ['A', 'x', 'MY-083', 'LSH 33 Sentul', 'LSH 33 SENTUL [FG]', 'LSH 33 SENTUL [FG]', 1, 'KG']];
  assert.equal(detect(rows), 'balance');
  const r = parseBalance(rows);
  assert.equal(r.from, '2026-09-28');
  assert.deepEqual(r.storages, [{ storage: 'LSH 33 SENTUL [FG]', branch_code: 'MY-083', branch_name: 'LSH 33 Sentul' }]);
});

test('timestamps: 12 AM / 12 PM', () => {
  assert.equal(stamp('01/09/2026 12:05:09 AM').iso, '2026-09-01T00:05:09+08:00');
  assert.equal(stamp('01/09/2026 12:38:47 PM').iso, '2026-09-01T12:38:47+08:00');
  assert.equal(stamp('29/09/2026 02:36:00 PM').iso, '2026-09-29T14:36:00+08:00');
});

test('Duplicate rows in an export are ignored (no doubled lines / value), header pasted twice is skipped', () => {
  const line1 = grnRow('01/09/2026', 'GRN/1', 'PO-1', 'NO', '01/09/2026', 'MY-070');
  const line2 = grnRow('01/09/2026', 'GRN/1', 'PO-1', 'NO', '01/09/2026', 'MY-070', 3);
  const rows = [GRN_HEAD, line1, line2, [...line1], GRN_HEAD, [...line1], [...line2]];
  const r = parseGrn(rows);
  assert.equal(r.stats.rows, 2);
  assert.equal(r.stats.dupes, 3);
  assert.equal(r.submissions.length, 1);
  assert.equal(r.submissions[0].item_count, 2);
  assert.equal(r.submissions[0].total_value, 50);

  const S = 'Bangi Shoplot [RM]';
  const a = mv('02/09/2026 09:05:00 AM', S, '(STOCK TAKE) ST-1');
  const m = parseMovement([MV_HEAD, a, [...a], [...a]], ['STOCK TAKE']);
  assert.equal(m.stats.dupes, 2);
  assert.equal(m.submissions[0].item_count, 1);
});
