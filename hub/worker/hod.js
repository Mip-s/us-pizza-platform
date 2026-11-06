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
//   faults     — open equipment faults                               (live, Maintenance Tracker; added 9/10)
//   (Z report dropped 6/10 — not needed)
//   stock      — GRN repeat offenders (Codemax deliveries vs GRNs)  (live, GRN & Stock Chaser)
//   complaints — open review alerts + negative-review spike         (live, Review Watcher)
//   sales      — daily sales far below expected                       (Exception Agent, after each daily upload)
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

// Closed mode (6/11): the devices signal is grey, never red or amber, while ops have the outlet marked closed.
// Text format is parsed by signalText in HodPanel.jsx: "Outlet closed until dd/mm HH:MM · reason".
export function closedSignal(c) {
  const d = new Date(c.until + TZ_OFFSET_MIN * MIN);
  const p = (n) => String(n).padStart(2, '0');
  return { status: 'grey', text: `Outlet closed until ${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} · ${c.reason}` };
}

export const NOT_CONNECTED = { status: 'grey', text: 'Not connected yet' };

// Open faults per outlet, from the Maintenance Tracker (schema maintenance_tracker), read with the USER's token
// (row-level security: ops see every outlet, a technician only their jobs, Central Kitchen only urgent ones).
//   red   = an urgent fault (oven / fridge / freezer) not fixed yet — overdue = past its fix-by time
//   amber = a normal fault not fixed after 3+ days (stuck)
//   green = nothing urgent (with the number still open)
// "Fixed, waiting for the outlet to confirm" doesn't count: the equipment works again.
// Texts are English; the hub translates them (signalText in HodPanel.jsx) — keep the wording in sync.
const STUCK_DAYS = 3;
export async function loadOpenFaults(env, auth) {
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/faults?select=outlet_id,urgency,status,technician_id,sla_due_at,reported_at&status=not.in.(resolved,cancelled)&limit=5000`,
      { headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth, 'Accept-Profile': 'maintenance_tracker' } }
    );
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
export function faultSignals(faults, now) {
  if (!faults) return null;
  const by = {};
  for (const f of faults) {
    if (f.status === 'fixed') continue;
    const o = (by[f.outlet_id] ||= { urgent: 0, overdue: 0, stuck: 0, open: 0, oldest: null });
    o.open += 1;
    const t = Date.parse(f.reported_at);
    if (f.urgency === 'urgent') {
      o.urgent += 1;
      if (f.sla_due_at && Date.parse(f.sla_due_at) < now) o.overdue += 1;
      if (t && (!o.oldest || t < o.oldest)) o.oldest = t;
    } else if (t && now - t > STUCK_DAYS * 24 * 60 * MIN) o.stuck += 1;
  }
  return (id) => {
    const o = by[id];
    if (!o) return { status: 'green', text: 'No open faults' };
    if (o.overdue) return { status: 'red', text: `Urgent fault overdue (${o.overdue})`, since: o.oldest };
    if (o.urgent) return { status: 'red', text: `Urgent fault open (${o.urgent})`, since: o.oldest };
    if (o.stuck) return { status: 'amber', text: `Fault waiting ${STUCK_DAYS}+ days (${o.stuck})` };
    return { status: 'green', text: o.open === 1 ? '1 fault open' : `${o.open} faults open` };
  };
}

// Complaints per outlet, from Review Watcher (schema review_watcher), read with the hub's service key
// (only for the outlets this user can see — the outlet list above comes from their own token).
//   red   = an unresolved food-safety or low-rating (<=2★) review alert: resolve it in Review Watcher
//   amber = an unresolved complaint alert, or a spike (SPIKE_NEGATIVE+ negative reviews in 7 days)
//   green = reviews come in, nothing open
//   grey  = no reviews for this outlet yet
// Texts are English; the hub translates them (signalText in HodPanel.jsx) — keep the wording in sync.
const SPIKE_NEGATIVE = 3;
export async function complaintSignals(env, outletIds, now) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !outletIds.length) return null;
  const get = (path) =>
    fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Accept-Profile': 'review_watcher',
      },
    });
  const ids = `in.(${outletIds.join(',')})`;
  const week = new Date(now - 7 * 24 * 60 * MIN).toISOString();
  try {
    const [aRes, rRes, seenRes] = await Promise.all([
      get(`review_alerts?select=outlet_id,dispatched_at,severity,reviews(rating,review_classifications(summary_reason))&status=neq.resolved&outlet_id=${ids}`),
      get(`reviews?select=outlet_id,review_classifications(sentiment,llm_detail)&ingested_at=gte.${encodeURIComponent(week)}&outlet_id=${ids}&limit=5000`),
      get(`weekly_outlet_trends?select=outlet_id&outlet_id=${ids}&limit=5000`),
    ]);
    if (!aRes.ok || !rRes.ok) return null;
    const [alerts, recent] = await Promise.all([aRes.json(), rRes.json()]);
    const seen = new Set((seenRes.ok ? await seenRes.json() : []).map((r) => r.outlet_id));
    const one = (x) => (Array.isArray(x) ? x[0] : x) || null;

    const by = {};
    const at = (id) => (by[id] ||= { critical: 0, high: 0, warning: 0, oldest: null, negative: 0 });
    for (const a of alerts) {
      // 14/10: "rating looks like a mistake" (1-2★, happy text) is a CS task, not an outlet problem: ignored here
      if (a.severity === 'misclick' || a.severity === 'spam' || a.severity === 'fs_check') continue; // CS-only items (fs_check 15/10)
      const r = one(a.reviews);
      const why = one(r?.review_classifications)?.summary_reason || '';
      const sev = ['critical', 'high', 'warning'].includes(a.severity) ? a.severity
        : /food-safety/.test(why) ? 'critical' : r?.rating != null && Number(r.rating) <= 2 ? 'high' : 'warning';
      const o = at(a.outlet_id);
      o[sev] += 1;
      const t = Date.parse(a.dispatched_at);
      if (t && (!o.oldest || t < o.oldest)) o.oldest = t;
    }
    for (const r of recent) {
      seen.add(r.outlet_id);
      const rc = one(r.review_classifications);
      if (rc?.llm_detail?.spam) continue; // spam never counts toward a complaint spike (14/10)
      if (rc?.sentiment === 'negative') at(r.outlet_id).negative += 1;
    }

    const out = {};
    for (const id of outletIds) {
      const o = by[id];
      const open = o ? o.critical + o.high + o.warning : 0;
      const urgent = o ? o.critical + o.high : 0; // 21/10: alerts (food-safety or low-rating), for the hub card count
      if (o?.critical) out[id] = { status: 'red', text: `Food-safety complaint · ${open} open`, since: o.oldest, open, urgent };
      else if (o?.high) out[id] = { status: 'red', text: `Low-rating review · ${open} open`, since: o.oldest, open, urgent };
      else if (open) out[id] = { status: 'amber', text: `Complaint · ${open} open`, since: o.oldest, open, urgent };
      else if (o?.negative >= SPIKE_NEGATIVE) out[id] = { status: 'amber', text: `${o.negative} negative reviews in 7 days` };
      else if (seen.has(id) || o) out[id] = { status: 'green', text: 'No open complaints' };
      else out[id] = { status: 'grey', text: 'No reviews yet' };
    }
    return out;
  } catch {
    return null;
  }
}

// GRN signal per outlet, from the GRN & Stock Chaser (schema grn_chaser), read with the user's token.
// Only REPEAT OFFENDERS reach the HOD: single missing / late GRNs are handled on the GRN board (the outlet is reminded).
//   red   = repeat offender (outlet_compliance: 3+ missing GRNs, or 50%+ of its deliveries missing, in the repeat window)
//   green = everything else (with its missed tally)
//   grey  = no Codemax data for this outlet (not checked)
export async function stockSignals(env, auth) {
  const get = (path) =>
    fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth, 'Accept-Profile': 'grn_chaser' },
    });
  try {
    const res = await get('outlet_compliance?select=outlet_id,is_repeat_offender,misses_in_window,recent_deliveries,repeat_window_days,missing_now&submission_type=eq.grn');
    if (!res.ok) return null; // schema not exposed yet / not deployed: show "Not connected yet"
    const board = await res.json();
    const out = {};
    for (const b of board) {
      const tally = `${b.misses_in_window} of ${b.recent_deliveries || 0} missed, ${b.repeat_window_days || 14} days`;
      out[b.outlet_id] = b.is_repeat_offender
        ? { status: 'red', text: `GRN repeat offender (${tally})`, missing: b.missing_now || 0 }
        : { status: 'green', text: `GRN OK (${tally})`, missing: b.missing_now || 0 };
    }
    return out;
  } catch {
    return null;
  }
}

// Sales signal per outlet, from the Exception Agent (schema exception_agent; service key, only these outlets).
//   red   = an open exception in the last 7 days: no sales in the report, below 30% of expected, or a discount /
//           void spike with RM500+ at stake
//   amber = any other open exception in the last 7 days (sales below half of expected, smaller discount / void spikes)
//   green = sales uploaded in the last 7 days, nothing open · grey = no sales data for this outlet yet
// Text: the worst open one ("No sales in the report (20/10)" > "Sales 36% of normal (20/10)" > "Discounts 41% of
// sales (20/10)" / "Voids RM620 (20/10)", most RM at stake first), translated in HodPanel.
export async function salesSignals(env, outletIds, now) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !outletIds.length) return null;
  const get = (path) =>
    fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Accept-Profile': 'exception_agent' },
    });
  const since = new Date(now + TZ_OFFSET_MIN * MIN - 7 * 24 * 60 * MIN).toISOString().slice(0, 10);
  const ids = `in.(${outletIds.join(',')})`;
  try {
    const [eRes, sRes] = await Promise.all([
      get(`exceptions?select=outlet_id,business_date,kind,pct_of_expected,value,impact&status=neq.resolved&business_date=gte.${since}&outlet_id=${ids}&order=impact.desc.nullslast`),
      get(`daily_sales?select=outlet_id&business_date=gte.${since}&outlet_id=${ids}&limit=5000`),
    ]);
    if (!eRes.ok || !sRes.ok) return null; // schema not exposed yet / not deployed: "Not connected yet"
    const [open, recent] = await Promise.all([eRes.json(), sRes.json()]);
    const seen = new Set(recent.map((r) => r.outlet_id));
    const by = {};
    for (const e of open) (by[e.outlet_id] ||= []).push(e);
    const dm = (d) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
    const out = {};
    for (const id of outletIds) {
      const list = by[id];
      if (list?.length) {
        const drops = list.filter((e) => e.kind === 'sales_drop').sort((a, b) => a.pct_of_expected - b.pct_of_expected);
        const worst = list.find((e) => e.kind === 'no_sales') || drops[0] || list[0]; // list: most RM at stake first
        const day = dm(worst.business_date);
        const text = worst.kind === 'no_sales' ? `No sales in the report (${day})`
          : worst.kind === 'sales_drop' ? `Sales ${worst.pct_of_expected}% of normal (${day})`
          : worst.kind === 'discount_spike' ? `Discounts ${Math.round(worst.value)}% of sales (${day})`
          : `Voids RM${Math.round(worst.value)} (${day})`;
        const red = list.some((e) => e.kind === 'no_sales' || (e.kind === 'sales_drop' && e.pct_of_expected < 30) || Number(e.impact) >= 500);
        out[id] = { status: red ? 'red' : 'amber', text, open: list.length };
      } else {
        out[id] = seen.has(id) ? { status: 'green', text: 'Sales normal', open: 0 } : { status: 'grey', text: 'No sales data yet', open: 0 };
      }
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
    supabase(env, auth, '/rest/v1/outlets?select=outlet_id,code,name,region&monitored=is.true&order=code'),
  ]);
  if (!profRes.ok || !outletsRes.ok) return json({ error: 'could not load from Supabase' }, 502);
  const [profile] = await profRes.json();
  if (!HOD_ROLES.includes(profile?.role)) return json({ error: 'not allowed' }, 403);
  const outlets = await outletsRes.json();

  const now = Date.now();
  const [{ stationsBy, hoursBy, closedBy }, stock, complaints, faults, sales] = await Promise.all([
    loadStations(env),
    stockSignals(env, auth),
    complaintSignals(env, outlets.map((o) => o.outlet_id), now),
    loadOpenFaults(env, auth).then((list) => faultSignals(list, now)),
    salesSignals(env, outlets.map((o) => o.outlet_id), now),
  ]);
  const rows = outlets.map((o) => {
    const signals = {
      devices: closedBy[o.outlet_id] ? closedSignal(closedBy[o.outlet_id]) : deviceSignal(stationsBy[o.outlet_id] || []),
      faults: faults ? faults(o.outlet_id) : NOT_CONNECTED,
      stock: stock ? stock[o.outlet_id] || { status: 'grey', text: 'No Codemax data yet' } : NOT_CONNECTED,
      complaints: complaints ? complaints[o.outlet_id] : NOT_CONNECTED,
      sales: sales ? sales[o.outlet_id] : NOT_CONNECTED,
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

// Live device state per outlet from the uptime monitor's D1 (binding UPTIME_DB).
export async function loadStations(env) {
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
  // "Outlet closed" mode (set in the POS Uptime Monitor): outlets closed right now. Table missing = none.
  const closedBy = {};
  try {
    const now = Date.now();
    const rows = (await db.prepare(
      `SELECT outlet_id, reason, MIN(COALESCE(ended_at, closed_until), closed_until) AS until FROM outlet_closures
        WHERE MIN(COALESCE(ended_at, closed_until), closed_until) > ? AND created_at <= ? ORDER BY created_at, id`
    ).bind(now, now).all()).results;
    for (const r of rows) closedBy[r.outlet_id] = r;
  } catch {
    /* migration not applied yet */
  }
  return { stationsBy, hoursBy, closedBy };
}
