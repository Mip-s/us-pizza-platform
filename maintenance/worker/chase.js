// The maintenance chaser: runs every 5 minutes (cron). First retries auto-assign for faults nobody could take,
// then decides per open fault (worker/rules.js), pushes,
// and records what it did on the fault (last_chased_at / chase_count / notified_supply_chain_at) and in its history.

import { sb, sbPublic } from './supabase.js';
import { pushToUser } from './push.js';
import { decide, compose, STALE_DAYS } from './rules.js';

export async function runChaser(env, now = Date.now(), { send = pushToUser } = {}) {
  const db = sb(env);
  const pub = sbPublic(env);
  const since = new Date(now - STALE_DAYS * 24 * 3600 * 1000).toISOString();
  // a technician may have become available since the fault was reported
  const reassigned = await db.rpc('assign_waiting', {});
  const uncovered = new Set(await db.rpc('uncovered_faults', {})); // waiting faults no technician covers
  const [faults, types] = await Promise.all([
    db.get(
      'faults?select=id,fault_no,outlet_id,asset_id,asset_type,description,urgency,status,reported_at,sla_due_at,technician_id,assigned_at,' +
        'last_chased_at,chase_count,notified_supply_chain_at,reopened_count' +
        `&status=in.(reported,approved,assigned,in_progress,on_hold)&or=(reported_at.gte.${encodeURIComponent(since)},assigned_at.gte.${encodeURIComponent(since)})`
    ),
    db.get('asset_types?select=asset_type,label,notify_supply_chain'),
  ]);
  const result = { open: faults.length, auto_assigned: reassigned || 0, tech_pushes: 0, ck_notices: 0, ops_notices: 0, delivered: 0 };
  const typeBy = Object.fromEntries(types.map((t) => [t.asset_type, t]));
  const todo = faults.map((f) => ({ f, act: decide({ ...f, uncovered: uncovered.has(f.id) }, typeBy[f.asset_type], now) })).filter((x) => x.act.chaseTech || x.act.notifyCk || x.act.notifyOps);
  if (!todo.length) return result;

  const ids = (xs) => [...new Set(xs.filter(Boolean))].join(',');
  const [outlets, assets, techs, ckUsers, opsUsers] = await Promise.all([
    pub.get(`outlets?select=outlet_id,code,name&outlet_id=in.(${ids(todo.map((x) => x.f.outlet_id))})`),
    ids(todo.map((x) => x.f.asset_id)) ? db.get(`assets?select=id,label&id=in.(${ids(todo.map((x) => x.f.asset_id))})`) : [],
    ids(todo.map((x) => x.f.technician_id)) ? db.get(`technician_pool?select=id,name,user_id&id=in.(${ids(todo.map((x) => x.f.technician_id))})`) : [],
    todo.some((x) => x.act.notifyCk) ? pub.get('profiles?select=user_id,full_name,preferred_language&role=eq.central_kitchen') : [],
    todo.some((x) => x.act.notifyOps) ? pub.get('profiles?select=user_id,full_name,preferred_language&role=eq.operations_team') : [],
  ]);
  const techUsers = techs.map((t) => t.user_id).filter(Boolean);
  const techProfiles = techUsers.length ? await pub.get(`profiles?select=user_id,preferred_language&user_id=in.(${techUsers.join(',')})`) : [];
  const outletBy = Object.fromEntries(outlets.map((o) => [o.outlet_id, o]));
  const assetBy = Object.fromEntries(assets.map((a) => [a.id, a]));
  const techBy = Object.fromEntries(techs.map((t) => [t.id, t]));
  const langBy = Object.fromEntries(techProfiles.map((p) => [p.user_id, p.preferred_language]));

  const allNotes = []; // notification-centre rows of the whole run: saved in ONE request at the end (request budget)
  for (const { f, act } of todo) {
    try {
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
    const ctx = { fault: f, outlet: outletBy[f.outlet_id], assetLabel: assetBy[f.asset_id]?.label || typeBy[f.asset_type]?.label || f.asset_type };
    const url = `/maintenance?q=${encodeURIComponent(`#${f.fault_no}`)}`;
    const events = [];
    // 15/10: notification centre (hub /notifications) — one row per person told, saved in one request per fault
    const notes = [];
    const note = (userId, category, msg, devices) =>
      notes.push({ user_id: userId, module: 'maintenance', category, title: msg.title, body: msg.body || null, url, outlet_id: f.outlet_id || null, delivered: devices > 0 });
    const patch = {};

    if (act.chaseTech) {
      const tech = techBy[f.technician_id];
      let devices = 0;
      if (tech?.user_id) {
        const msg = compose(act.kind, langBy[tech.user_id], ctx);
        devices = await send(env, tech.user_id, { ...msg, tag: `mt-${f.id}`, urgency: f.urgency === 'urgent' ? 'high' : 'normal', url });
        note(tech.user_id, 'technician', msg, devices);
      }
      // 15/10: never earlier than the assignment. A fault this run's own assign_waiting just assigned has
      // assigned_at AFTER `now` (taken at the start of the run); last_chased_at = now then looked like a re-assignment
      // after the last chase, and the technician got the first "Urgent repair" push twice, 5 minutes apart (#32, 7/10).
      const chasedAt = Math.max(now, Date.parse(f.assigned_at) || 0);
      Object.assign(patch, { last_chased_at: new Date(chasedAt).toISOString(), chase_count: (f.chase_count || 0) + 1 });
      events.push({
        fault_id: f.id, event_type: 'notified', note: null, actor_name: 'Maintenance chaser',
        data: { to: 'technician', kind: act.kind, technician: tech?.name || null, reached: devices, ...(tech?.user_id ? {} : { error: 'technician has no login' }) },
      });
      result.tech_pushes += 1;
      result.delivered += devices ? 1 : 0;
    }

    if (act.notifyCk) {
      let reached = 0;
      for (const u of ckUsers) {
        const msg = compose('ck', u.preferred_language, ctx);
        const d = await send(env, u.user_id, { ...msg, tag: `mt-ck-${f.id}`, urgency: 'high', url });
        note(u.user_id, 'central_kitchen', msg, d);
        reached += d ? 1 : 0;
      }
      patch.notified_supply_chain_at = new Date(now).toISOString();
      events.push({
        fault_id: f.id, event_type: 'notified', note: null, actor_name: 'Maintenance chaser',
        data: { to: 'central_kitchen', people: ckUsers.length, reached, ...(ckUsers.length ? {} : { error: 'no Central Kitchen login' }) },
      });
      result.ck_notices += 1;
      result.delivered += reached;
    }

    if (act.notifyOps) {
      let reached = 0;
      for (const u of opsUsers) {
        const msg = compose('no_tech', u.preferred_language, ctx);
        const d = await send(env, u.user_id, { ...msg, tag: `mt-ops-${f.id}`, urgency: f.urgency === 'urgent' ? 'high' : 'normal', url });
        note(u.user_id, 'no_technician', msg, d);
        reached += d ? 1 : 0;
      }
      patch.last_chased_at = new Date(now).toISOString(); // marks "ops told"; a later assignment starts the technician chase fresh
      events.push({
        fault_id: f.id, event_type: 'notified', note: null, actor_name: 'Maintenance chaser',
        data: { to: 'operations', kind: 'no_technician', people: opsUsers.length, reached, ...(opsUsers.length ? {} : { error: 'no operations login' }) },
      });
      result.ops_notices += 1;
      result.delivered += reached;
    }

    await db.patch(`faults?id=eq.${f.id}`, patch);
    if (events.length) await db.insert('fault_events', events);
    allNotes.push(...notes); // saved after the loop, only for faults whose state was saved
  }
}
