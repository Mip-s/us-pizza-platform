// GET /api/stats — one live line per dashboard card on the hub (9/10), for the signed-in user's own scope:
// everything is read with THEIR token where row-level security applies (outlets, faults, GRN), so an outlet
// manager sees their outlet's numbers, ops see everyone's. Review alerts are read with the service key but only
// for the outlets this user can see (same as the HOD panel).
//
//   uptime      { down, critical, monitored }  outlets with a device down / of which CRITICAL (red on uptime; the rest
//                                              are DEGRADED, orange) / outlets with an agent
//   review      { open, urgent }               unresolved review alerts / of which red on Review Watcher (food safety,
//                                              + "possible food safety" for CS / operations, who see those there)
//   maintenance { open, urgent, overdue, toConfirm, mine }   open faults (not fixed) / urgent / past fix-by /
//                                                            fixed, waiting for the outlet to confirm / technician: their jobs
//   grn         { missing, offenders, days, lastUpload }   outlet-days with a PO still missing its GRN in the last
//                                                          `days` days + today (same count as the GRN board's
//                                                          "Missing" tile) / repeat-offender outlets / newest
//                                                          Purchases Analysis upload (epoch ms), so the card can say
//                                                          when the numbers are old
//   exception   { open, outlets, red, data }   open exceptions (sales / discount / void, 35 days as the board) / outlets with
//                                              one / of which with a red one / outlets with sales data
// A module the role can't open (or whose data can't be read) is left out; the card then shows no line.
import { isHiddenOutlet } from '../../shared/platform.js';
import { deviceSignal, lanDownFor, loadStations, complaintSignals, stockSignals, loadOpenFaults, salesSignals, GRN_DAYS } from './hod.js';

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Keep in sync with allowedRoles in src/modules.jsx
const OPS_STAFF = ['operations_team', 'area_manager', 'outlet_manager'];
const CAN = {
  uptime: OPS_STAFF,
  review: [...OPS_STAFF, 'customer_service'],
  maintenance: [...OPS_STAFF, 'technician', 'central_kitchen'],
  grn: OPS_STAFF,
  exception: OPS_STAFF,
};

const settle = (p) => p.then((v) => v, () => null);

const TZ_OFFSET_MIN = 8 * 60; // MY & SG, no DST
const DAY = 24 * 60 * 60 * 1000;

// 11/12: the GRN card used outlet_compliance.missing_now, which is a yes/no per outlet ("any missing GRN in the last
// 30 days"), so it said "12 POs without a GRN" for 12 outlets with an old miss, long after the last upload. Now it
// counts the same thing as the GRN board's "Missing · 14 days" tile: missing checks (outlet-days) from today − window
// to today, read with the user's token (row-level security = their outlets), plus when the last upload came in.
async function grnMissing(env, auth, now, windowDays) {
  const since = new Date(now + TZ_OFFSET_MIN * 60 * 1000 - windowDays * DAY).toISOString().slice(0, 10);
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/compliance_checks?select=outlet_id&submission_type=eq.grn&status=eq.missing&business_date=gte.${since}&limit=5000`,
    { headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth, 'Accept-Profile': 'grn_chaser' } },
  );
  if (!res.ok) throw new Error(`compliance_checks ${res.status}`);
  return res.json();
}

// Newest Purchases Analysis upload. import_batches is operations-only under row-level security, so this one
// timestamp is read with the service key (no outlet data in it).
async function grnLastUpload(env) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/import_batches?select=imported_at&order=imported_at.desc.nullslast&limit=1`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Accept-Profile': 'grn_chaser' },
  });
  if (!res.ok) return null;
  const [row] = await res.json();
  return row?.imported_at ? Date.parse(row.imported_at) || null : null;
}

// Franchise outlets and MFM kiosks (outlets.monitored = false) are left out of every hub number. Read with the
// service key: technicians can't read the outlets table, but their faults must still be filtered (26/10, L1).
async function unmonitoredOutlets(env) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return new Set();
  // + Singapore while it is hidden (shared/platform.js HIDE_SINGAPORE)
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/outlets?select=outlet_id,code,country,region,monitored`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
  });
  return new Set(res.ok ? (await res.json()).filter((o) => o.monitored === false || isHiddenOutlet(o)).map((o) => o.outlet_id) : []);
}

export async function handleStats(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'not signed in' }, 401);
  const sb = (path) => fetch(`${env.SUPABASE_URL}${path}`, { headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth } });

  const userRes = await sb('/auth/v1/user');
  if (!userRes.ok) return json({ error: 'session expired' }, 401);
  const user = await userRes.json();
  const [profRes, outletsRes] = await Promise.all([
    sb(`/rest/v1/profiles?select=role&user_id=eq.${encodeURIComponent(user.id)}`),
    sb('/rest/v1/outlets?select=outlet_id,code,country,region&monitored=is.true'),
  ]);
  const [profile] = profRes.ok ? await profRes.json() : [];
  const role = profile?.role;
  if (!role) return json({ error: 'not allowed' }, 403);
  // Singapore hidden for now (shared/platform.js HIDE_SINGAPORE): left out of every module card number
  const ids = outletsRes.ok ? (await outletsRes.json()).filter((o) => !isHiddenOutlet(o)).map((o) => o.outlet_id) : [];
  const mine = new Set(ids);
  const can = (k) => CAN[k].includes(role);
  const now = Date.now();

  const [stations, complaints, stock, faults, sales, hidden, grnRows, grnUpload] = await Promise.all([
    can('uptime') && ids.length ? settle(loadStations(env)) : null,
    can('review') && ids.length ? settle(complaintSignals(env, ids, now)) : null,
    can('grn') ? settle(stockSignals(env, auth, now)) : null,
    can('maintenance') ? loadOpenFaults(env, auth) : null,
    can('exception') && ids.length ? settle(salesSignals(env, ids, now)) : null,
    can('maintenance') ? settle(unmonitoredOutlets(env)) : null,
    can('grn') ? settle(grnMissing(env, auth, now, GRN_DAYS)) : null,
    can('grn') ? settle(grnLastUpload(env)) : null,
  ]);

  const out = { generated_at: now };
  if (stations) {
    let down = 0;
    let critical = 0;
    let monitored = 0;
    for (const id of ids) {
      const s = deviceSignal(stations.stationsBy[id] || [], lanDownFor(id, stations, now));
      if (s.status !== 'grey') monitored += 1;
      if (s.status === 'red' || s.status === 'amber') down += 1;
      if (s.status === 'red') critical += 1;
    }
    out.uptime = { down, critical, monitored };
  }
  if (complaints) {
    let open = 0;
    let urgent = 0;
    // "possible food safety: please check" is shown (red) on Review Watcher only to CS and operations (review/worker/api.js)
    const seesFsCheck = ['operations_team', 'customer_service'].includes(role);
    for (const id of ids) {
      const c = complaints[id];
      const fs = seesFsCheck ? c?.fsCheck || 0 : 0;
      if (!c?.open && !fs) continue;
      open += (c.open || 0) + fs;
      // 21/10: count the urgent ALERTS (was: outlets shown red, so "5 open · 1 urgent" with 3 urgent alerts)
      urgent += (c.urgent || 0) + fs;
    }
    out.review = { open, urgent };
  }
  if (faults) {
    const m = { open: 0, urgent: 0, overdue: 0, toConfirm: 0 };
    for (const f of faults) {
      if (hidden?.has(f.outlet_id)) continue; // franchises / MFM kiosks are not on the hub
      if (f.status === 'fixed') {
        m.toConfirm += 1;
        continue;
      }
      m.open += 1;
      if (f.urgency === 'urgent') {
        m.urgent += 1;
        if (f.sla_due_at && Date.parse(f.sla_due_at) < now) m.overdue += 1;
      }
    }
    if (role === 'technician') m.mine = m.open; // row-level security: a technician only sees their own jobs
    out.maintenance = m;
  }
  if (stock && grnRows) {
    let offenders = 0;
    for (const [id, s] of Object.entries(stock)) {
      if (!mine.has(id)) continue; // franchises / MFM kiosks / Singapore are not on the hub
      if (s.status === 'red') offenders += 1;
    }
    const missing = grnRows.filter((r) => mine.has(r.outlet_id)).length;
    out.grn = { missing, offenders, days: GRN_DAYS, lastUpload: grnUpload || null };
  }
  if (sales) {
    let open = 0;
    let outlets = 0;
    let red = 0;
    let data = 0;
    for (const id of ids) {
      const s = sales[id];
      if (!s) continue;
      if (s.status !== 'grey') data += 1;
      if (s.open) {
        open += s.open;
        outlets += 1;
        if (s.red) red += 1;
      }
    }
    out.exception = { open, outlets, red, data };
  }
  return json(out);
}
