// Reads / writes for the compliance board. Supabase row-level security decides what each role sees:
//   operations_team: every outlet · area_manager: their outlets · outlet_manager: own outlet(s)
import { supabase, gc } from './supabase.js';

export const ROLES = ['operations_team', 'area_manager', 'outlet_manager'];
const DAY = 24 * 60 * 60 * 1000;
const TZ = 8 * 3600 * 1000;
export const localDate = (ms = Date.now()) => new Date(ms + TZ).toISOString().slice(0, 10);

function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

export async function loadAll(userId) {
  const from = localDate(Date.now() - 31 * DAY); // up to a 31-day strip + 30-day stats
  const [profile, allOutlets, settings, rules, board, checks, chases] = await Promise.all([
    supabase.from('profiles').select('full_name,role,preferred_language').eq('user_id', userId).maybeSingle().then(check),
    supabase.from('outlets').select('outlet_id,code,name,region').order('code').then(check),
    // outlets switched off for the GRN Chaser (is_active = false: franchises — supabase/017, MFM kiosks — 018) are not shown
    gc().from('outlet_settings').select('outlet_id,is_active').then(check),
    gc().from('rules').select('*').order('submission_type').then(check),
    gc().from('outlet_compliance').select('*').then(check),
    gc()
      .from('compliance_checks')
      .select('id,outlet_id,business_date,submission_type,due_at,status,submitted_at,chase_count,last_chased_at,escalated_at,excuse_reason,expected_docs,received_docs,missing_refs,uploads_seen')
      .gte('business_date', from)
      .order('business_date')
      .limit(5000)
      .then(check),
    gc()
      .from('chase_log')
      .select('id,outlet_id,level,recipient_role,language,title,body,delivered,error,sent_at')
      .gte('sent_at', new Date(Date.now() - 7 * DAY).toISOString())
      .order('sent_at', { ascending: false })
      .limit(300)
      .then(check),
  ]);
  const off = new Set(settings.filter((x) => x.is_active === false).map((x) => x.outlet_id));
  const outlets = allOutlets.filter((o) => !off.has(o.outlet_id));
  return { profile, outlets, rules, board, checks, chases, loadedAt: Date.now() };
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

// Run the compliance check + chaser now
export const runNow = () => post('run');

// Upload one parsed Codemax export (src/importers.js)
export const importReport = (payload) => post('import', payload);
