// The two uploads the hub drop zone feeds. The hub forwards /grn/* and /exception/* to those Workers, so the same
// endpoints the modules' own upload pages use are called here with the signed-in user's token (operations team only).
import { supabase } from '../supabase.js';

export const localDate = (ms = Date.now()) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

async function post(base, path, payload) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`${base}/api/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${data.session?.access_token || ''}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}
const grn = (path, payload) => post('/grn', path, payload);
const exc = (path, payload) => post('/exception', path, payload);

// ---- GRN Chaser (same calls as grn-chaser-uspizza/src/data.js) ----
export const importReport = (payload) => grn('import', payload);

// Local date of the last successful Purchases Analysis upload (null = none yet)
export async function lastUploadDate() {
  const { data, error } = await supabase.schema('grn_chaser').from('import_batches').select('imported_at')
    .eq('source', 'codemax:po').order('imported_at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  return data[0]?.imported_at ? localDate(Date.parse(data[0].imported_at)) : null;
}

// Chase now: one Worker call only does what fits in Cloudflare's request cap and reports `remaining`
export async function runNow(maxRounds = 8) {
  const total = { chased: 0, escalated: 0, messages: 0, delivered: 0, remaining: 0 };
  for (let i = 0; i < maxRounds; i++) {
    const r = await grn('run');
    for (const k of ['chased', 'escalated', 'messages', 'delivered']) total[k] += r[k] || 0;
    total.remaining = r.remaining || 0;
    if (!total.remaining || !(r.chased || r.escalated)) break;
  }
  return total;
}

export async function runSummaries(maxRounds = 4) {
  const total = { summaries: 0, remaining: 0 };
  for (let i = 0; i < maxRounds; i++) {
    const r = await grn('summaries');
    total.summaries += r.summaries || 0;
    total.remaining = r.remaining || 0;
    if (!total.remaining || !r.summaries) break;
  }
  return total;
}

// ---- Exception Agent (same calls as us-pizza-exception/src/data.js) ----
export const importSales = (payload) => exc('import', payload);
export const notify = () => exc('notify', {});

// Date (YYYY-MM-DD) of the last sales day imported (null = none yet); operations only, same call as the Exception upload page
export async function lastSalesDate() {
  const { data } = await supabase.auth.getSession();
  const res = await fetch('/exception/api/last-sales', { headers: { Authorization: `Bearer ${data.session?.access_token || ''}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body.last_sales_date || null;
}

// Check the uploaded days, 7 at a time (the first call may wait ~1 min while the model wakes up)
export async function detectAll(days, onProgress = () => {}) {
  const total = { flagged: 0, sales: 0, discounts: 0, voids: 0, voids_checked: 0, partial_days: [] };
  for (let i = 0; i < days.length; i += 7) {
    onProgress(i, days.length);
    const r = await exc('detect', { days: days.slice(i, i + 7) });
    total.flagged += r.flagged || 0;
    for (const k of ['sales', 'discounts', 'voids', 'voids_checked']) total[k] += r[k] || 0;
    total.partial_days.push(...(r.partial_days || []));
  }
  onProgress(days.length, days.length);
  return total;
}

// ---- Clearing uploaded data (operations only) ----
// Exception Agent: kind = sales | voids | both, outlet_id null = all outlets (POST /exception/api/delete)
export const deleteSales = (from, to, kind, outletId) => exc('delete', { from, to, kind, outlet_id: outletId || null });
// GRN Chaser: POs whose due day is in the range (needs supabase/020_clear_po_range.sql in the GRN repo)
export async function clearPoRange(from, to, outletId) {
  const { data, error } = await supabase.schema('grn_chaser').rpc('clear_po_range', { p_from: from, p_to: to, p_outlet: outletId || null });
  if (error) throw new Error(/clear_po_range/.test(error.message) ? 'The GRN range-delete is not installed in Supabase yet (run supabase/020_clear_po_range.sql).' : error.message);
  return data;
}
export async function clearAllGrn() {
  const { data, error } = await supabase.schema('grn_chaser').rpc('clear_all_data');
  if (error) throw new Error(error.message);
  return data;
}
export async function listOutlets() {
  const { data, error } = await supabase.from('outlets').select('outlet_id, code, name').order('code');
  if (error) throw new Error(error.message);
  return data || [];
}
