// Reads / writes for the compliance board. Supabase row-level security decides what each role sees:
//   operations_team: every outlet · area_manager: their outlets · outlet_manager: own outlet(s)
import { supabase, gc } from './supabase.js';
import { isHiddenOutlet } from './platform.js'; // Singapore hidden for now (shared/platform.js HIDE_SINGAPORE)

export const ROLES = ['operations_team', 'area_manager', 'outlet_manager'];
const DAY = 24 * 60 * 60 * 1000;
const TZ = 8 * 3600 * 1000;
export const localDate = (ms = Date.now()) => new Date(ms + TZ).toISOString().slice(0, 10);

function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

// Supabase returns at most 1000 rows per request (a bigger .limit() is ignored): read in pages until a short one.
// makeQuery() builds a fresh query each time (a query can only be awaited once).
export async function readAll(makeQuery, page = 1000) {
  const rows = [];
  for (let from = 0; ; from += page) {
    const got = check(await makeQuery().range(from, from + page - 1));
    rows.push(...got);
    if (got.length < page) return rows;
  }
}

export async function loadAll(userId) {
  const from = localDate(Date.now() - 31 * DAY); // up to a 31-day strip + 30-day stats
  const [profile, allOutlets, settings, rules, board, checks, chases] = await Promise.all([
    supabase.from('profiles').select('full_name,role,preferred_language').eq('user_id', userId).maybeSingle().then(check),
    // monitored only (franchises / MFM left out on the hub, 26/10: same rule as the import and every other module)
    supabase.from('outlets').select('outlet_id,code,name,region').eq('monitored', true).order('code').then(check),
    // outlets switched off for the GRN Chaser (is_active = false: franchises — supabase/017, MFM kiosks — 018) are not shown either
    gc().from('outlet_settings').select('outlet_id,is_active').then(check),
    gc().from('rules').select('*').order('submission_type').then(check),
    gc().from('outlet_compliance').select('*').then(check),
    // 26/10 (M6): every row in pages; .limit(5000) silently stopped at 1000 and dropped the NEWEST days
    readAll(() =>
      gc()
        .from('compliance_checks')
        .select('id,outlet_id,business_date,submission_type,due_at,status,submitted_at,chase_count,last_chased_at,escalated_at,excuse_reason,expected_docs,received_docs,missing_refs,uploads_seen')
        .gte('business_date', from)
        .order('business_date')
        .order('id')
    ),
    gc()
      .from('chase_log')
      .select('id,outlet_id,level,recipient_role,language,title,body,delivered,error,sent_at')
      .gte('sent_at', new Date(Date.now() - 7 * DAY).toISOString())
      .order('sent_at', { ascending: false })
      .limit(300)
      .then(check),
  ]);
  const off = new Set(settings.filter((x) => x.is_active === false).map((x) => x.outlet_id));
  const outlets = allOutlets.filter((o) => !off.has(o.outlet_id) && !isHiddenOutlet(o));
  // rows of hidden outlets (Singapore for now) are left out too, so no count or list shows them
  const shown = new Set(outlets.map((o) => o.outlet_id));
  const keep = (r) => !r.outlet_id || shown.has(r.outlet_id);
  return { profile, outlets, rules, board: board.filter(keep), checks: checks.filter(keep), chases: chases.filter(keep), loadedAt: Date.now() };
}

// Outlet + area manager names / phones / emails for these outlets (only outlets the viewer may see)
export const outletContacts = (outletIds) =>
  outletIds.length ? gc().rpc('outlet_contacts', { p_outlet_ids: outletIds }).then(check) : Promise.resolve([]);

export const excuse = (checkId, reason) => gc().rpc('excuse_check', { p_check_id: checkId, p_reason: reason }).then(check);

// Operations: delete every uploaded row (purchase orders, GRNs, checks, messages, upload history). Rules stay.
export const clearAllData = () => gc().rpc('clear_all_data').then(check);

export const saveRule = (type, patch) =>
  gc().from('rules').update({ ...patch, updated_at: new Date().toISOString() }).eq('submission_type', type).then(check);

// Operations: Worker endpoints
async function post(path, payload) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`${import.meta.env.BASE_URL}api/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${data.session?.access_token || ''}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

// Run the compliance check + chaser now. One Worker call may only make 50 requests (Cloudflare free plan), so the
// chaser does what fits and reports `remaining` — keep calling until it's done (a few rounds at most). -> totals
export async function runNow(maxRounds = 8) {
  const total = { chased: 0, escalated: 0, messages: 0, delivered: 0, remaining: 0 };
  for (let i = 0; i < maxRounds; i++) {
    const r = await post('run');
    for (const k of ['chased', 'escalated', 'messages', 'delivered']) total[k] += r[k] || 0;
    total.remaining = r.remaining || 0;
    if (!total.remaining || !(r.chased || r.escalated)) break; // done, or no progress
  }
  return total;
}

// The area managers' daily summary (after runNow), same "call again while remaining" rule. -> totals
export async function runSummaries(maxRounds = 4) {
  const total = { summaries: 0, summaries_delivered: 0, remaining: 0 };
  for (let i = 0; i < maxRounds; i++) {
    const r = await post('summaries');
    total.summaries += r.summaries || 0;
    total.summaries_delivered += r.summaries_delivered || 0;
    total.remaining = r.remaining || 0;
    if (!total.remaining || !r.summaries) break;
  }
  return total;
}

// Upload one parsed Codemax export (hub/src/uploads/purchases.js)
export const importReport = (payload) => post('import', payload);

// Local date of the last successful Purchases Analysis upload (null = none yet). Operations can read import_batches.
export async function lastUploadDate() {
  const rows = check(
    await gc().from('import_batches').select('imported_at').eq('source', 'codemax:po').order('imported_at', { ascending: false }).limit(1)
  );
  return rows[0]?.imported_at ? localDate(Date.parse(rows[0].imported_at)) : null;
}
