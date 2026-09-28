// All reads / writes for the dashboard. Supabase row-level security does the access control:
//   operations_team: every outlet, can approve / assign / close faults and manage technicians
//   area_manager / outlet_manager: their outlets only, can report faults and add notes
import { supabase, mt } from './supabase.js';

const DAY = 24 * 60 * 60 * 1000;
export const ROLES = ['operations_team', 'area_manager', 'outlet_manager'];

function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

// Everything the page needs in one go
export async function loadAll(userId) {
  const since = new Date(Date.now() - 14 * DAY).toISOString();
  const [profile, outlets, types, assets, technicians, open, closed] = await Promise.all([
    supabase.from('profiles').select('full_name,role').eq('user_id', userId).maybeSingle().then(check),
    supabase.from('outlets').select('outlet_id,code,name,region').order('code').then(check),
    mt().from('asset_types').select('*').order('sort_order').then(check),
    mt().from('assets').select('id,outlet_id,asset_type,label,brand,model').eq('is_active', true).order('label').then(check),
    mt().from('technician_pool').select('*').order('name').then(check),
    mt().from('open_faults').select('*').then(check),
    mt()
      .from('faults')
      .select('id,fault_no,status,urgency,outlet_id,asset_type,asset_id,description,reported_at,resolved_at,sla_due_at,repair_cost,resolution_notes,cancelled_reason,updated_at,technician_id,assets(label)')
      .in('status', ['resolved', 'cancelled'])
      .gte('updated_at', since)
      .order('updated_at', { ascending: false })
      .limit(300)
      .then(check),
  ]);
  return { profile, outlets, types, assets, technicians, open, closed, loadedAt: Date.now() };
}

export const loadEvents = (faultId) =>
  mt().from('fault_events').select('*').eq('fault_id', faultId).order('created_at').then(check);

export const reportFault = (row) => mt().from('faults').insert(row).select('fault_no').single().then(check);

export const updateFault = (id, patch) => mt().from('faults').update(patch).eq('id', id).then(check);

export const addNote = (faultId, note) =>
  mt().from('fault_events').insert({ fault_id: faultId, event_type: 'note', note }).then(check);

export const saveTechnician = (row) =>
  row.id
    ? mt().from('technician_pool').update(row).eq('id', row.id).then(check)
    : mt().from('technician_pool').insert(row).then(check);
