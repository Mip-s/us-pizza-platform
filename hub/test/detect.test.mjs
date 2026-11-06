import test from 'node:test';
import assert from 'node:assert/strict';
import { detectFile } from '../src/uploads/detect.js';

const purchases = [{ sheet: 'Summary', data: [
  ['Purchases Analysis General (01/11/2026 - 05/11/2026)'],
  ['P.O. No.', 'P.O. Date', 'Delivery Date', 'Branch', 'Supplier Name', 'Status', 'GRN No.', 'GRN Date', 'Requisition No.'],
  ['PO-1', '02/11/2026', '03/11/2026', 'SS2', 'Acme', 'APPROVED', 'GRN-1', '04/11/2026', 'REQ-1'],
  ['PO-2', '03/11/2026', '04/11/2026', 'Taipan', 'Acme', 'APPROVED', '', '', 'REQ-2'],
] }];
const sales = (status) => [{ sheet: 'S', data: [
  ['Sales Summary Listing'],
  [`Filters: ((Business Date from 5/11/2026 to 5/11/2026) and ${status})`],
  [null, 'Business Date', 'Gross Amount Excl.', 'Discount', 'Net Sales', 'Trans. Count', 'Guest Count'],
  ['Outlet: 001-US Pizza Kelana Jaya'],
  [null, '2026-11-05', 1000, 100, 900, 40, 80],
] }];

test('Purchases Analysis is recognised', () => {
  const d = detectFile(purchases);
  assert.equal(d.type, 'purchases');
  assert.equal(d.result.stats.pos, 2);
  assert.equal(d.result.stats.received, 1);
});
test('Sales Summary Active = sales, Voided + Cancelled = voids', () => {
  assert.equal(detectFile(sales('Status equal to Active')).type, 'sales');
  assert.equal(detectFile(sales('Status equal to Voided or Status equal to Cancelled')).type, 'voids');
});
test('mixed statuses and unrelated files are refused', () => {
  assert.equal(detectFile(sales('Status equal to Active or Status equal to Voided')).type, 'mixed');
  assert.equal(detectFile([{ sheet: 'x', data: [['a', 'b'], [1, 2]] }]).type, 'unknown');
});
