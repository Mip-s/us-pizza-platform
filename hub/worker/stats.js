// GET /api/stats — one live line per dashboard card on the hub (9/10), for the signed-in user's own scope:
// everything is read with THEIR token where row-level security applies (outlets, faults, GRN), so an outlet
// manager sees their outlet's numbers, ops see everyone's. Review alerts are read with the service key but only
// for the outlets this user can see (same as the HOD panel).
//
//   uptime      { down, monitored }            outlets with a device down / outlets with an agent
//   review      { open, urgent }               unresolved review alerts / of which food-safety or ≤2★
//   maintenance { open, urgent, overdue, toConfirm, mine }   open faults (not fixed) / urgent / past fix-by /
//                                                            fixed, waiting for the outlet to confirm / technician: their jobs
//   grn         { missing, offenders }         POs without a GRN now / repeat-offender outlets
//   exception   { open, outlets, data }        open exceptions (sales / discount / void, 7 days) / outlets with one / outlets with sales data
// A module the role can't open (or whose data can't be read) is left out; the card then shows no line.
import { isHiddenOutlet } from '../../shared/platform.js';
import { deviceSignal, loadStations, complaintSignals, stockSignals, loadOpenFaults, salesSignals } from './hod.js';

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

  const [stations, complaints, stock, faults, sales, hidden] = await Promise.all([
    can('uptime') && ids.length ? settle(loadStations(env)) : null,
    can('review') && ids.length ? settle(complaintSignals(env, ids, now)) : null,
    can('grn') ? settle(stockSignals(env, auth)) : null,
    can('maintenance') ? loadOpenFaults(env, auth) : null,
    can('exception') && ids.length ? settle(salesSignals(env, ids, now)) : null,
    can('maintenance') ? settle(unmonitoredOutlets(env)) : null,
  ]);

  const out = { generated_at: now };
  if (stations) {
    let down = 0;
    let monitored = 0;
    for (const id of ids) {
      const s = deviceSignal(stations.stationsBy[id] || []);
      if (s.status !== 'grey') monitored += 1;
      if (s.status === 'red' || s.status === 'amber') down += 1;
    }
    out.uptime = { down, monitored };
  }
  if (complaints) {
    let open = 0;
    let urgent = 0;
    for (const id of ids) {
      const c = complaints[id];
      if (!c?.open) continue;
      open += c.open;
      // 21/10: count the urgent ALERTS (was: outlets shown red, so "5 open · 1 urgent" with 3 urgent alerts)
      urgent += c.urgent || 0;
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
  if (stock) {
    let missing = 0;
    let offenders = 0;
    for (const [id, s] of Object.entries(stock)) {
      if (!mine.has(id)) continue; // franchises / MFM kiosks are not on the hub
      missing += s.missing || 0;
      if (s.status === 'red') offenders += 1;
    }
    out.grn = { missing, offenders };
  }
  if (sales) {
    let open = 0;
    let outlets = 0;
    let data = 0;
    for (const id of ids) {
      const s = sales[id];
      if (!s) continue;
      if (s.status !== 'grey') data += 1;
      if (s.open) {
        open += s.open;
        outlets += 1;
      }
    }
    out.exception = { open, outlets, data };
  }
  return json(out);
}
