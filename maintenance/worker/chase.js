// The maintenance chaser: runs every 5 minutes (cron). First retries auto-assign for faults nobody could take,
// then decides per fault (worker/rules.js), pushes, and records what it did on the fault
// (last_chased_at / chase_count / notified_supply_chain_at / chaser_notices, or closes an unconfirmed fix)
// and in its history. Every push is also saved to the notification centre (hub /notifications), in one request.

import { sb, sbPublic } from './supabase.js';
import { pushToUser } from './push.js';
import { isHiddenOutlet } from '../../shared/platform.js';
import { decide, compose, isOpen, STALE_DAYS, STALE_TELL_DAYS, CONFIRM_H } from './rules.js';

const FIELDS =
  'id,fault_no,outlet_id,asset_id,asset_type,description,urgency,status,reported_at,reported_by,sla_due_at,technician_id,assigned_at,' +
  'fixed_at,held_at,last_chased_at,chase_count,notified_supply_chain_at,reopened_count,chaser_notices';
// ops notice -> notification-centre category
// Cloudflare caps the requests one Worker run may make (50 on the free plan). A push costs one request per device,
// so the run is budgeted: once about BUDGET requests are spent the remaining faults are left untouched (nothing is
// marked, nothing sent) and picked up by the next run 5 minutes later. Without it a busy run died half way: pushes
// already sent but the fault not yet marked as chased, so the technician got the same push again.
export const BUDGET = 38; // requests this run may spend on pushes + writes (the reads before it use about 12)
const OPS_CATEGORY = { no_tech: 'no_technician', ops_queue: 'queue_waiting', ops_stale: 'stale_urgent', ops_hold: 'on_hold' };

export async function runChaser(env, now = Date.now(), { send = pushToUser } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);
  const iso = (ms) => encodeURIComponent(new Date(ms).toISOString());
  const since = now - STALE_DAYS * 24 * 3600 * 1000;
  // a technician may have become available since the fault was reported
  const reassigned = await db.rpc('assign_waiting', {});
  const uncovered = new Set(await db.rpc('uncovered_faults', {})); // waiting faults no technician covers
  const [recent, older, types] = await Promise.all([
    // open faults reported / assigned in the last STALE_DAYS
    db.get(`faults?select=${FIELDS}&status=in.(reported,approved,assigned,in_progress,on_hold)&or=(reported_at.gte.${iso(since)},assigned_at.gte.${iso(since)})`),
    // fixes waiting for the outlet (reminder / auto-close), fixes Central Kitchen should hear about, urgent faults open for days
    db.get(
      `faults?select=${FIELDS}&or=(` +
        `and(status.eq.fixed,fixed_at.lt.${iso(now - CONFIRM_H * 3600 * 1000)}),` +
        `and(status.in.(fixed,resolved),fixed_at.gte.${iso(since)},notified_supply_chain_at.not.is.null),` +
        // reopened by the outlet, not chased yet (the reopen clears last_chased_at): restarted below
        `and(status.eq.assigned,reopened_count.gt.0,last_chased_at.is.null),` +
        `and(urgency.eq.urgent,status.in.(reported,approved,assigned,in_progress,on_hold),reported_at.lt.${iso(since)},reported_at.gte.${iso(now - STALE_TELL_DAYS * 24 * 3600 * 1000)}))`
    ),
    db.get('asset_types?select=asset_type,label,notify_supply_chain,sla_hours'),
  ]);
  // A reopen ("No, still broken") starts the job again. The database only clears last_chased_at (the outlet may change
  // nothing else on a fault), so it is done here: assigned_at = now, and an urgent fault gets a fresh fix-by time. Before
  // this a fault reopened more than 3 days after its first assignment counted as stale and was never chased, and a
  // reopened urgent fault was overdue at once. It is saved with the chase below (which sets last_chased_at).
  const typeSla = Object.fromEntries(types.map((t) => [t.asset_type, t.sla_hours]));
  const restart = (f) => {
    if (!(f.status === 'assigned' && f.reopened_count > 0 && !f.last_chased_at && f.technician_id)) return f;
    const out = { ...f, assigned_at: new Date(now).toISOString(), _restart: true };
    if (f.urgency === 'urgent') out.sla_due_at = new Date(now + (typeSla[f.asset_type] || 2) * 3600 * 1000).toISOString();
    return out;
  };
  const faults = [...new Map([...recent, ...older].map((f) => [f.id, restart(f)])).values()];
  const result = { open: recent.length, auto_assigned: reassigned || 0, tech_pushes: 0, ck_notices: 0, ops_notices: 0, outlet_notices: 0, auto_closed: 0, delivered: 0, deferred: 0 };
  if (!faults.length) return result;

  const ids = (xs) => [...new Set(xs.filter(Boolean))].join(',');
  // outlet hours first: reminders wait while the outlet is closed
  const outlets = await pub.get(`outlets?select=outlet_id,code,name,operating_hours,opening_time,closing_time&outlet_id=in.(${ids(faults.map((f) => f.outlet_id))})`);
  const outletBy = Object.fromEntries(outlets.map((o) => [o.outlet_id, o]));
  const typeBy = Object.fromEntries(types.map((t) => [t.asset_type, t]));
  const todo = faults
    .filter((f) => !isHiddenOutlet(outletBy[f.outlet_id])) // Singapore hidden for now (shared/platform.js): no reminders
    .map((f) => ({ f, act: decide({ ...f, uncovered: uncovered.has(f.id) }, typeBy[f.asset_type], now, { open: isOpen(outletBy[f.outlet_id], now) }) }))
    .filter(({ act }) => act.chaseTech || act.notifyCk || act.notifyOps || act.ckBack || act.notifyOutlet || act.autoClose)
    // urgent first, so a busy run defers the minor ones
    .sort((a, b) => Number(b.f.urgency === 'urgent') - Number(a.f.urgency === 'urgent'));
  if (!todo.length) return result;

  const any = (k) => todo.some((x) => x.act[k]);
  const outletFaults = todo.filter((x) => x.act.notifyOutlet).map((x) => x.f);
  const [assets, techs, ckUsers, opsUsers, managers] = await Promise.all([
    ids(todo.map((x) => x.f.asset_id)) ? db.get(`assets?select=id,label&id=in.(${ids(todo.map((x) => x.f.asset_id))})`) : [],
    ids(todo.map((x) => x.f.technician_id)) ? db.get(`technician_pool?select=id,name,user_id&id=in.(${ids(todo.map((x) => x.f.technician_id))})`) : [],
    any('notifyCk') || any('ckBack') ? pub.get('profiles?select=user_id,full_name,preferred_language&role=eq.central_kitchen') : [],
    any('notifyOps') ? pub.get('profiles?select=user_id,full_name,preferred_language&role=eq.operations_team') : [],
    outletFaults.length ? pub.get(`outlet_managers?select=user_id,outlet_id&outlet_id=in.(${ids(outletFaults.map((f) => f.outlet_id))})`) : [],
  ]);
  // who gets "is it fixed?": the outlet's managers and whoever reported it
  const confirmTo = (f) => [...new Set([...managers.filter((m) => m.outlet_id === f.outlet_id).map((m) => m.user_id), f.reported_by].filter(Boolean))];
  const langUsers = [...new Set([...techs.map((t) => t.user_id), ...outletFaults.flatMap(confirmTo)].filter(Boolean))];
  const profiles = langUsers.length ? await pub.get(`profiles?select=user_id,preferred_language&user_id=in.(${langUsers.join(',')})`) : [];
  const assetBy = Object.fromEntries(assets.map((a) => [a.id, a]));
  const techBy = Object.fromEntries(techs.map((t) => [t.id, t]));
  const langBy = Object.fromEntries(profiles.map((p) => [p.user_id, p.preferred_language]));

  let spent = 0; // requests used so far (each push: 1 + one per device; each fault: its PATCH and history insert)
  const counted = async (...args) => {
    let devices = 0;
    try {
      devices = await send(...args);
      return devices;
    } finally {
      spent += 1 + (devices || 0);
    }
  };
  const allNotes = []; // notification-centre rows of the whole run: saved in ONE request at the end (request budget)
  for (const { f, act } of todo) {
    if (spent >= BUDGET) {
      result.deferred += 1; // next run
      continue;
    }
    try {
      spent += 2;
      await handle(f, act);
    } catch (err) {
      // one bad fault must not stop the others; it is retried on the next run
      result.errors = (result.errors || 0) + 1;
      console.error(`maintenance chaser: fault #${f.fault_no} failed:`, err.message);
    }
  }
  if (allNotes.length) {
    try {
      await pub.insert('notifications', allNotes);
    } catch (err) {
      console.error('notification centre: saving failed:', err.message);
    }
  }
  return result;

  async function handle(f, act) {
    const tech = techBy[f.technician_id];
    const ctx = { fault: f, outlet: outletBy[f.outlet_id], assetLabel: assetBy[f.asset_id]?.label || typeBy[f.asset_type]?.label || f.asset_type, techName: tech?.name };
    const url = `/maintenance?q=${encodeURIComponent(`#${f.fault_no}`)}`;
    const stamp = new Date(now).toISOString();
    const events = [];
    const notes = [];
    const note = (userId, category, msg, devices) =>
      notes.push({ user_id: userId, module: 'maintenance', category, title: msg.title, body: msg.body || null, url, outlet_id: f.outlet_id || null, delivered: devices > 0 });
    const patch = f._restart ? { assigned_at: f.assigned_at, ...(f.urgency === 'urgent' ? { sla_due_at: f.sla_due_at } : {}) } : {};
    const notices = { ...(f.chaser_notices || {}) };
    const event = (data) => events.push({ fault_id: f.id, event_type: 'notified', note: null, actor_name: 'Maintenance chaser', data });
    // tell a group (Central Kitchen / operations / the outlet); -> how many people it reached
    const tell = async (users, kind, category, tag, urgency, langOf = (u) => u.preferred_language) => {
      let reached = 0;
      for (const u of users) {
        const msg = compose(kind, langOf(u), ctx);
        const d = await counted(env, u.user_id, { ...msg, tag, urgency, url });
        note(u.user_id, category, msg, d);
        reached += d ? 1 : 0;
      }
      result.delivered += reached;
      return reached;
    };

    if (act.autoClose) {
      // the outlet never confirmed: close it (history: "Auto-close", see fault_log_events). Nothing else to send.
      await db.patch(`faults?id=eq.${f.id}&status=eq.fixed`, { status: 'resolved' });
      result.auto_closed += 1;
      return;
    }

    if (act.chaseTech) {
      let devices = 0;
      if (tech?.user_id) {
        const msg = compose(act.kind, langBy[tech.user_id], ctx);
        devices = await counted(env, tech.user_id, { ...msg, tag: `mt-${f.id}`, urgency: f.urgency === 'urgent' ? 'high' : 'normal', url });
        note(tech.user_id, 'technician', msg, devices);
      }
      // 15/10: never earlier than the assignment. A fault this run's own assign_waiting just assigned has
      // assigned_at AFTER `now` (taken at the start of the run); last_chased_at = now then looked like a re-assignment
      // after the last chase, and the technician got the first "Urgent repair" push twice, 5 minutes apart (#32, 7/10).
      const chasedAt = Math.max(now, Date.parse(f.assigned_at) || 0);
      Object.assign(patch, { last_chased_at: new Date(chasedAt).toISOString(), chase_count: (f.chase_count || 0) + 1 });
      event({ to: 'technician', kind: act.kind, technician: tech?.name || null, reached: devices, ...(tech?.user_id ? {} : { error: 'technician has no login' }) });
      result.tech_pushes += 1;
      result.delivered += devices ? 1 : 0;
    }

    if (act.notifyCk) {
      const reached = await tell(ckUsers, 'ck', 'central_kitchen', `mt-ck-${f.id}`, 'high');
      patch.notified_supply_chain_at = stamp;
      event({ to: 'central_kitchen', people: ckUsers.length, reached, ...(ckUsers.length ? {} : { error: 'no Central Kitchen login' }) });
      result.ck_notices += 1;
    }

    if (act.ckBack) {
      // same tag as "stock at risk": replaces it on their phones
      const reached = await tell(ckUsers, 'ck_back', 'back_working', `mt-ck-${f.id}`, 'normal');
      notices.ck_back = stamp;
      event({ to: 'central_kitchen', kind: 'back_working', people: ckUsers.length, reached, ...(ckUsers.length ? {} : { error: 'no Central Kitchen login' }) });
      result.ck_notices += 1;
    }

    if (act.notifyOps) {
      const k = act.opsKind || 'no_tech';
      const reached = await tell(opsUsers, k, OPS_CATEGORY[k], `mt-ops-${f.id}`, f.urgency === 'urgent' ? 'high' : 'normal');
      if (k === 'no_tech') patch.last_chased_at = stamp; // marks "ops told"; a later assignment starts the technician chase fresh
      else notices[k] = k === 'ops_hold' ? f.held_at : stamp; // ops_hold: once per hold
      event({ to: 'operations', kind: OPS_CATEGORY[k], people: opsUsers.length, reached, ...(opsUsers.length ? {} : { error: 'no operations login' }) });
      result.ops_notices += 1;
    }

    if (act.notifyOutlet) {
      const users = confirmTo(f).map((user_id) => ({ user_id }));
      const reached = await tell(users, 'confirm', 'confirm_fix', `mt-ok-${f.id}`, 'normal', (u) => langBy[u.user_id]);
      notices.confirm = stamp;
      event({ to: 'outlet', kind: 'confirm_fix', people: users.length, reached, ...(users.length ? {} : { error: 'no outlet manager login' }) });
      result.outlet_notices += 1;
    }

    if (JSON.stringify(notices) !== JSON.stringify(f.chaser_notices || {})) patch.chaser_notices = notices;
    if (Object.keys(patch).length) await db.patch(`faults?id=eq.${f.id}`, patch);
    if (events.length) await db.insert('fault_events', events);
    allNotes.push(...notes); // saved after the loop, only for faults whose state was saved
  }
}
