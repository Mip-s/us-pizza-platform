// Which daily export is this? Told from the report's own column headings (never the file name).
//   purchases  Codemax "Purchases Analysis General"          -> GRN Chaser
//   sales      "Sales Summary Listing", Status = Active       -> Exception Agent
//   voids      "Sales Summary Listing", Voided + Cancelled    -> Exception Agent
//   mixed      a Sales Summary Listing with mixed bill statuses (refused: sales and voids can't be split)
//   unknown    anything else
import { readPurchasesWorkbook } from './purchases.js';
import { readSalesWorkbook } from './sales.js';

export function detectFile(sheets) {
  const p = readPurchasesWorkbook(sheets);
  if (p.result) return { type: 'purchases', result: p.result };
  const s = readSalesWorkbook(sheets);
  if (s.result) return s.result.kind === 'mixed' ? { type: 'mixed' } : { type: s.result.kind, result: s.result };
  return { type: 'unknown' };
}
