// All reads / writes for the dashboard. Supabase row-level security + the fault_a_guard trigger do the
// access control (the page only hides buttons people can't use):
//   operations_team : every outlet; reassign, urgency, cancel, technicians on / off duty (the admin adds them). Does not report faults.
//                     (No approval step: the database auto-assigns a technician when a fault is reported.)
//   outlet_manager  : own outlet(s); report, notes, confirm a fix / reopen
//   area_manager    : their outlets; same as outlet manager
//   technician      : only faults assigned to them; ETA, arrived, on hold, fixed (notes + cost), notes, own availability
//   central_kitchen : read-only — oven / fridge / freezer faults at every outlet (stock at risk); gets the CK notice
import { supabase, mt } from './supabase.js';
import { isHiddenOutlet } from './platform.js';

const DAY = 24 * 60 * 60 * 1000;
export const ROLES = ['operations_team', 'area_manager', 'outlet_manager', 'technician', 'central_kitchen'];
export const REPORTER_ROLES = ['outlet_manager', 'area_manager'];

function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

// Everything the page needs in one go
export async function loadAll(userId, { closedDays = 14 } = {}) {
  const since = new Date(Date.now() - closedDays * DAY).toISOString();
  const [profile, outlets, directory, types, assets, technicians, myTechId, open, closed] = await Promise.all([
    supabase.from('profiles').select('full_name,role,preferred_language').eq('user_id', userId).maybeSingle().then(check),
    // outlets this user works with (report form, filters)
    supabase.from('outlets').select('outlet_id,code,name,region').eq('monitored', true).order('code').then(check), // franchises / MFM left out (6/10)
    // every outlet's code + name, only for showing where a fault is (technicians have no outlet access)
    mt().rpc('outlet_directory').then(check),
    mt().from('asset_types').select('*').order('sort_order').then(check),
    mt().from('assets').select('id,outlet_id,asset_type,label,brand,model').eq('is_active', true).order('label').then(check),
    mt().from('technician_pool').select('*').order('name').then(check),
    mt().rpc('my_technician_id').then(check),
    mt().from('open_faults').select('*').then(check),
    mt()
      .from('faults')
      .select('id,fault_no,status,urgency,outlet_id,asset_type,asset_id,description,source,reporter_name,reported_at,arrived_at,fixed_at,resolved_at,sla_due_at,repair_cost,resolution_notes,cancelled_reason,reopened_count,updated_at,technician_id,assets(label)')
      .in('status', ['resolved', 'cancelled'])
      .gte('updated_at', since)
      .order('updated_at', { ascending: false })
      .limit(1000)
      .then(check),
  ]);
  // Singapore hidden for now (shared/platform.js HIDE_SINGAPORE): left out of the outlet list, report form, filters and
  // every fault / asset list. Checked by outlet code from the directory, so technicians (no outlet access) match too.
  const hidden = new Set(directory.filter(isHiddenOutlet).map((o) => o.outlet_id));
  const keep = (r) => !hidden.has(r.outlet_id);
  return {
    profile, outlets: outlets.filter((o) => !isHiddenOutlet(o)), directory: directory.filter(keep), types, assets: assets.filter(keep),
    technicians, myTechId, open: open.filter(keep), closed: closed.filter(keep), loadedAt: Date.now(),
  };
}

export const loadEvents = (faultId) =>
  mt().from('fault_events').select('*').eq('fault_id', faultId).order('created_at').then(check);

// Report + its before photos in one go (the database refuses a report without a photo). Returns the fault number.
export const reportFault = ({ outlet_id, asset_id, asset_type, description, photos }) =>
  mt().rpc('report_fault', { p_outlet_id: outlet_id, p_asset_id: asset_id, p_asset_type: asset_type, p_description: description, p_photos: photos }).then(check);

// Mark fixed + the after photos (technician, or operations for a technician without a login)
export const markFixed = (faultId, { notes, cost, photos }) =>
  mt().rpc('mark_fixed', { p_fault: faultId, p_notes: notes, p_cost: cost, p_photos: photos }).then(check);

export const loadPhotos = (faultId) =>
  mt().from('fault_photos').select('id,kind,round,r2_key,uploader_name,created_at').eq('fault_id', faultId).order('id').then(check);

export const updateFault = (id, patch) => mt().from('faults').update(patch).eq('id', id).select('id').then((res) => {
  const rows = check(res);
  if (!rows?.length) throw new Error("You can't change this fault.");
  return rows;
});

export const addNote = (faultId, note) =>
  mt().from('fault_events').insert({ fault_id: faultId, event_type: 'note', note }).then(check);

export const saveTechnician = (row) =>
  row.id
    ? mt().from('technician_pool').update(row).eq('id', row.id).then(check)
    : mt().from('technician_pool').insert(row).then(check);


// ---------- live updates (Supabase Realtime) ----------
// One connection for the page. Everyone watching gets every change as it happens — Supabase applies the
// same row-level security, so each person only receives faults / history they're allowed to see.
const historyListeners = new Map(); // fault_id -> Set(fn(event))

// A fault's history panel listens for its own new entries
export function onNewHistory(faultId, fn) {
  if (!historyListeners.has(faultId)) historyListeners.set(faultId, new Set());
  historyListeners.get(faultId).add(fn);
  return () => {
    historyListeners.get(faultId)?.delete(fn);
    if (!historyListeners.get(faultId)?.size) historyListeners.delete(faultId);
  };
}

// onFaultsChanged: a fault was reported / changed (reload the lists); onStatus(true|false): live or not
export function startLive({ onFaultsChanged, onStatus }) {
  const channel = supabase
    .channel('maintenance-live')
    .on('postgres_changes', { event: '*', schema: 'maintenance_tracker', table: 'faults' }, () => onFaultsChanged())
    .on('postgres_changes', { event: 'INSERT', schema: 'maintenance_tracker', table: 'fault_events' }, ({ new: ev }) => {
      historyListeners.get(ev.fault_id)?.forEach((fn) => fn(ev));
    })
    .subscribe((status) => onStatus(status === 'SUBSCRIBED'));
  return () => supabase.removeChannel(channel);
}
