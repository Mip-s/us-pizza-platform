// GET /api/hod — HOD Operations: one health view per outlet, rolled up by region.
//
// Auth: the hub sends the user's Supabase access token. We ask Supabase who it is and
// check profiles.role is in HOD_ROLES (RLS lets a user read their own profile).
// (If area managers are ever added to HOD_ROLES, RLS already limits them to their own outlets,
// because the outlets query runs with THEIR token.)
// Outlets + regions come from Supabase with the SAME user token (RLS: ops sees all),
// live device status comes from the uptime monitor's D1 database (binding UPTIME_DB).
//
// Signals per outlet (worst one wins):
//   devices    — POS/KDS/kiosk/ODS from the uptime monitor          (live)
//   z_report   — end-of-day Z report submitted                      (not connected yet)
//   stock      — GRN + daily stock count keyed into Codemax         (live, GRN & Stock Chaser)
//   complaints — complaint spike from Review Watcher                (not connected yet)
//
// Health: red = needs attention, amber = warning, green = fine, grey = no data.

const TZ_OFFSET_MIN = 8 * 60; // MY & SG, no DST
const MIN = 60 * 1000;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const LABEL = { pos: 'POS', kds: 'KDS', kiosk: 'SOK', ods: 'ODS', delivery: 'Delivery' };
const RANK = { red: 3, amber: 2, green: 1, grey: 0 };
// Keep in sync with HOD_ROLES in src/auth.jsx
const HOD_ROLES = ['operations_team'];

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

async function supabase(env, auth, path) {
  const res = await fetch(`${env.SUPABASE_URL}${path}`, {
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth },
  });
  return res;
}

// Same rule as the uptime monitor (worker/core.js isOutletOpen), kept small here.
const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};
export function isOpen(outlet, now) {
  let hours = null;
  try {
    hours = outlet.operating_hours ? JSON.parse(outlet.operating_hours) : null;
  } catch {
    hours = null;
  }
  if (!hours) {
    if (!outlet.opening_time || !outlet.closing_time) return true;
    const r = [[outlet.opening_time.slice(0, 5), outlet.closing_time.slice(0, 5)]];
    hours = Object.fromEntries(DAYS.map((d) => [d, r]));
  }
  const local = new Date(now + TZ_OFFSET_MIN * MIN);
  const t = local.getUTCHours() * 60 + local.getUTCMinutes();
  const today = DAYS[local.getUTCDay()];
  const yday = DAYS[(local.getUTCDay() + 6) % 7];
  for (const [o, c] of hours[today] || []) {
    const open = toMin(o);
    const close = toMin(c);
    if (close > open ? t >= open && t < close : t >= open) return true; // close <= open: runs past midnight
  }
  for (const [o, c] of hours[yday] || []) {
    const open = toMin(o);
    const close = toMin(c);
    if (close <= open && t < close) return true; // yesterday's shift still running
  }
  return false;
}

// Device signal for one outlet, from its stations (same rules as the uptime monitor).
export function deviceSignal(stations) {
  const live = stations.filter((s) => s.status !== 'unknown');
  if (live.length === 0) return { status: 'grey', text: 'Not monitored yet' };

  const byChan = {};
  for (const s of live) {
    const c = (byChan[s.channel] ||= { total: 0, down: [] });
    c.total += 1;
    if (s.status === 'confirmed') c.down.push(s);
  }
  const fullyDown = Object.entries(byChan).filter(([, c]) => c.down.length === c.total).map(([k]) => k);
  const downNames = Object.entries(byChan).flatMap(([chan, c]) =>
    c.down.length === 0 ? [] : c.down.length === c.total && c.total === 1 ? [LABEL[chan] || chan] : c.down.map((s) => s.station)
  );
  const since = Math.min(...live.filter((s) => s.status === 'confirmed').map((s) => s.since || Infinity));

  if (fullyDown.includes('pos') || fullyDown.length >= 2) {
    return { status: 'red', text: `${downNames.join(', ')} down`, since: Number.isFinite(since) ? since : null };
  }
  if (downNames.length) {
    return { status: 'amber', text: `${downNames.join(', ')} down`, since: Number.isFinite(since) ? since : null };
  }
  return { status: 'green', text: 'All devices online' };
}

const NOT_CONNECTED = { status: 'grey', text: 'Not connected yet' };

// Stock signal per outlet, from the GRN & Stock Chaser (schema grn_chaser), read with the user's token.
// Looks at the newest due day of each check (GRN, daily stock count) and shows the worst:
//   red   = missing and the outlet is a repeat offender for that check
//   amber = missing (past the cut-off)
//   green = keyed in (on time, late or excused)
//   grey  = no Codemax data for this outlet yet
async function stockSignals(env, auth, now) {
  const since = new Date(now + TZ_OFFSET_MIN * MIN - 3 * 24 * 60 * MIN).toISOString().slice(0, 10);
  const get = (path) =>
    fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth, 'Accept-Profile': 'grn_chaser' },
    });
  try {
    const [cRes, bRes] = await Promise.all([
      get(`compliance_checks?select=outlet_id,submission_type,business_date,status,missing_refs&business_date=gte.${since}&status=neq.pending&order=business_date.desc`),
      get('outlet_compliance?select=outlet_id,submission_type,is_repeat_offender,misses_in_window'),
    ]);
    if (!cRes.ok || !bRes.ok) return null; // schema not exposed yet / not deployed: show "Not connected yet"
    const [checks, board] = await Promise.all([cRes.json(), bRes.json()]);
    const NAME = { grn: 'GRN', stock_count: 'Stock count' };
    const repeat = Object.fromEntries(board.map((b) => [`${b.outlet_id}:${b.submission_type}`, b]));
    const seen = new Set();
    const out = {};
    for (const c of checks) {
      const key = `${c.outlet_id}:${c.submission_type}`;
      if (seen.has(key)) continue; // newest due day per check only
      seen.add(key);
      const [, m, d] = c.business_date.split('-').map(Number);
      const day = `${d}/${m}`;
      const what = NAME[c.submission_type] || c.submission_type;
      const r = repeat[key];
      const refs = c.missing_refs?.length ? ` · ${c.missing_refs.slice(0, 3).join(', ')}` : '';
      const sig =
        c.status === 'missing'
          ? r?.is_repeat_offender
            ? { status: 'red', text: `${what} missing (${day})${refs} · repeat offender, ${r.misses_in_window} misses` }
            : { status: 'amber', text: `${what} missing (${day})${refs}` }
          : { status: 'green', text: c.status === 'late' ? `${what} keyed late (${day})` : `${what} done (${day})` };
      const prev = out[c.outlet_id];
      if (!prev || RANK[sig.status] > RANK[prev.status]) out[c.outlet_id] = sig;
      else if (sig.status === prev.status && sig.status === 'green') prev.text = `${prev.text}; ${sig.text}`;
    }
    return out;
  } catch {
    return null;
  }
}

export async function handleHod(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'not signed in' }, 401);

  // Who is this? (invalid / expired token -> 401)
  const userRes = await supabase(env, auth, '/auth/v1/user');
  if (!userRes.ok) return json({ error: 'session expired' }, 401);
  const user = await userRes.json();

  const [profRes, outletsRes] = await Promise.all([
    supabase(env, auth, `/rest/v1/profiles?select=role&user_id=eq.${encodeURIComponent(user.id)}`),
    supabase(env, auth, '/rest/v1/outlets?select=outlet_id,code,name,region&order=code'),
  ]);
  if (!profRes.ok || !outletsRes.ok) return json({ error: 'could not load from Supabase' }, 502);
  const [profile] = await profRes.json();
  if (!HOD_ROLES.includes(profile?.role)) return json({ error: 'not allowed' }, 403);
  const outlets = await outletsRes.json();

  const db = env.UPTIME_DB;
  const [stRows, hoursRows] = await db.batch([
    db.prepare(
      `SELECT s.outlet_id, s.channel, s.station, COALESCE(st.status, 'unknown') AS status,
              st.suspected_since AS since, st.last_seen_at
         FROM stations s
         LEFT JOIN station_state st
           ON st.outlet_id = s.outlet_id AND st.channel = s.channel AND st.station = s.station`
    ),
    db.prepare('SELECT outlet_id, operating_hours, opening_time, closing_time FROM outlets'),
  ]);
  const stationsBy = {};
  for (const r of stRows.results) (stationsBy[r.outlet_id] ||= []).push(r);
  const hoursBy = Object.fromEntries(hoursRows.results.map((r) => [r.outlet_id, r]));

  const now = Date.now();
  const stock = await stockSignals(env, auth, now);
  const rows = outlets.map((o) => {
    const signals = {
      devices: deviceSignal(stationsBy[o.outlet_id] || []),
      z_report: NOT_CONNECTED,
      stock: stock ? stock[o.outlet_id] || { status: 'grey', text: 'No Codemax data yet' } : NOT_CONNECTED,
      complaints: NOT_CONNECTED,
    };
    const health = Object.values(signals).reduce((w, s) => (RANK[s.status] > RANK[w] ? s.status : w), 'grey');
    const reasons = Object.values(signals).filter((s) => s.status === 'red' || s.status === 'amber').map((s) => s.text);
    return {
      outlet_id: o.outlet_id,
      code: o.code,
      name: o.name,
      region: o.region || 'Unassigned',
      open: hoursBy[o.outlet_id] ? isOpen(hoursBy[o.outlet_id], now) : null,
      health,
      reasons,
      signals,
    };
  });

  return json({ generated_at: now, outlets: rows });
}
