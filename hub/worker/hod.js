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
//   devices    — POS/KDS/kiosk/ODS + LAN devices (CCTV, NVR, printers...) from the uptime monitor (live)
//   faults     — open equipment faults                               (live, Maintenance Tracker; added 9/10)
//   (Z report dropped 6/10 — not needed)
//   stock      — GRN repeat offenders (Codemax deliveries vs GRNs)  (live, GRN & Stock Chaser)
//   complaints — open review alerts + negative-review spike         (live, Review Watcher)
//   sales      — daily sales far below expected                       (Exception Agent, after each daily upload)
//
// Health: red = needs attention, amber = warning, green = fine, grey = no data.

import { isHiddenOutlet } from '../../shared/platform.js';
import { CONFIG } from '../../uptime/worker/config.js';
import { lanSeenAt } from '../../uptime/worker/lan.js';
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
// lanDown: names of LAN devices that uptime shows as down (lanDownNames). As on uptime (outletStatus.js
// getEffectiveStatus, dashboard #22), an otherwise healthy outlet with a LAN device down is DEGRADED -> amber.
export function deviceSignal(stations, lanDown = []) {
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
  if (lanDown.length) {
    const names = lanDown.length > 4 ? `${lanDown.slice(0, 4).join(', ')} +${lanDown.length - 4}` : lanDown.join(', ');
    return { status: 'amber', text: `${names} down` };
  }
  return { status: 'green', text: 'All devices online' };
}

// LAN devices uptime shows as 'down' for one outlet (same rules as uptime/worker/status.js): not while the POS is
// offline (it runs the pings, so the state is unknown) and not when the data is stale while the outlet is open.
export function lanDownNames(lan = [], stations = [], open = true, now = Date.now()) {
  if (!lan.length) return [];
  const staleAfter = CONFIG.HEARTBEAT_TIMEOUT_MIN * MIN;
  // A POS 'confirmed' down that still reported recently only has its app closed: it is on and still pinging.
  const appClosed = (s) => s.status === 'confirmed' && s.last_seen_at && now - s.last_seen_at <= staleAfter;
  const pos = stations.filter((s) => s.channel === 'pos' && s.status !== 'unknown');
  const posOffline = pos.length > 0 && !pos.some((s) => s.status === 'normal' || s.status === 'suspected' || appClosed(s));
  if (posOffline) return [];
  const seen = new Map(stations.map((s) => [`${s.channel}|${s.station}`, s.last_seen_at]));
  return lan
    .filter((d) => !d.ok)
    .filter((d) => !(open && now - (lanSeenAt(d, seen.get(d.by_station)) || 0) > staleAfter))
    .map((d) => d.device)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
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
// Colours follow Review Watcher's own alert pills (review/src/App.jsx SEVERITY, 14/12):
//   red   = an unresolved food-safety alert, or "possible food safety: please check" (fs_check; CS/ops only)
//   amber = an unresolved low-rating (<=2★) or complaint alert, or a spike (SPIKE_NEGATIVE+ negative reviews in 7 days)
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
    const at = (id) => (by[id] ||= { critical: 0, high: 0, warning: 0, fsCheck: 0, oldest: null, negative: 0 });
    for (const a of alerts) {
      // 14/10: "rating looks like a mistake" (1-2★, happy text) is a CS task, not an outlet problem: ignored here
      // misclick / spam are quiet CS items, not counted by Review Watcher's "Open alerts" tile either
      if (a.severity === 'misclick' || a.severity === 'spam') continue;
      const o0 = at(a.outlet_id);
      if (a.severity === 'fs_check') {
        // "possible food safety: please check" (15/10): red on Review Watcher and in its "Open alerts" tile, but only
        // CS and operations see it there, so it is kept apart (fsCheck) for the hub card's other roles
        o0.fsCheck += 1;
        const t = Date.parse(a.dispatched_at);
        if (t && (!o0.oldest || t < o0.oldest)) o0.oldest = t;
        continue;
      }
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
      // open / urgent: what every role sees; fsCheck: CS / operations only (Review Watcher hides it from outlets)
      const open = o ? o.critical + o.high + o.warning : 0;
      const urgent = o ? o.critical : 0; // food-safety alerts: the only red alerts on Review Watcher (14/12)
      const fsCheck = o ? o.fsCheck : 0;
      const all = open + fsCheck;
      const n = { since: o?.oldest, open, urgent, fsCheck };
      if (o?.critical) out[id] = { status: 'red', text: `Food-safety complaint · ${all} open`, ...n };
      else if (fsCheck) out[id] = { status: 'red', text: `Possible food safety · ${all} open`, ...n };
      else if (o?.high) out[id] = { status: 'amber', text: `Low-rating review · ${open} open`, ...n };
      else if (open) out[id] = { status: 'amber', text: `Complaint · ${open} open`, ...n };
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
//   red   = repeat offender (outlet_compliance: 3+ missing GRNs, or 50%+ of its deliveries missing, in the repeat window;
//           the red "repeat offender" tag on the GRN board)
//   amber = a PO still missing its GRN in the last GRN_DAYS days (red boxes on the GRN board, same count as its
//           "Missing" tile and the hub card; 14/12: was green, so the hub said "GRN OK" while the board showed misses)
//   green = everything else (with its missed tally)
//   grey  = no Codemax data for this outlet (not checked)
export const GRN_DAYS = 14; // the GRN board's default range (its repeat-offender window)
export async function stockSignals(env, auth, now = Date.now()) {
  const get = (path) =>
    fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth, 'Accept-Profile': 'grn_chaser' },
    });
  try {
    const since = new Date(now + TZ_OFFSET_MIN * MIN - GRN_DAYS * 24 * 60 * MIN).toISOString().slice(0, 10);
    const [res, mRes] = await Promise.all([
      get('outlet_compliance?select=outlet_id,is_repeat_offender,misses_in_window,recent_deliveries,repeat_window_days,missing_now&submission_type=eq.grn'),
      get(`compliance_checks?select=outlet_id&submission_type=eq.grn&status=eq.missing&business_date=gte.${since}&limit=5000`),
    ]);
    if (!res.ok) return null; // schema not exposed yet / not deployed: show "Not connected yet"
    const board = await res.json();
    const missingBy = {};
    for (const r of mRes.ok ? await mRes.json() : []) missingBy[r.outlet_id] = (missingBy[r.outlet_id] || 0) + 1;
    const out = {};
    for (const b of board) {
      const tally = `${b.misses_in_window} of ${b.recent_deliveries || 0} missed, ${b.repeat_window_days || 14} days`;
      const recent = missingBy[b.outlet_id] || 0;
      out[b.outlet_id] = b.is_repeat_offender
        ? { status: 'red', text: `GRN repeat offender (${tally})`, missing: b.missing_now || 0, recent }
        : recent
          ? { status: 'amber', text: `${recent === 1 ? '1 missing GRN' : `${recent} missing GRNs`} · last ${GRN_DAYS} days`, missing: b.missing_now || 0, recent }
          : { status: 'green', text: `GRN OK (${tally})`, missing: b.missing_now || 0, recent };
    }
    return out;
  } catch {
    return null;
  }
}

// Sales signal per outlet, from the Exception Agent (schema exception_agent; service key, only these outlets).
// Same window and colours as the Exception Agent board (exception/src/App.jsx: crit badge; /api/data default 35 days):
//   red   = an open exception in the last SALES_DAYS days: no sales in the report or sales below 30% of expected, or a
//           discount / void spike with RM500+ at stake
//   amber = any other open exception in that window (sales 30-50% of expected, smaller discount / void spikes)
//   green = sales uploaded in that window, nothing open · grey = no sales data for this outlet in that window
// 14/12: was 7 days and "RM500+ at stake" also made a sales drop red, so the hub showed nothing (or red) where the
// board showed open (amber) exceptions.
// Text: the worst open one ("No sales in the report (20/10)" > "Sales 36% of normal (20/10)" > "Discounts 41% of
// sales (20/10)" / "Voids RM620 (20/10)", most RM at stake first), translated in HodPanel.
export const SALES_DAYS = 35;
export const isRedException = (e) =>
  e.kind === 'no_sales' || e.kind === 'sales_drop' ? e.kind === 'no_sales' || Number(e.pct_of_expected) < 30 : Number(e.impact) >= 500;
export async function salesSignals(env, outletIds, now) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !outletIds.length) return null;
  const get = (path) =>
    fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Accept-Profile': 'exception_agent' },
    });
  const since = new Date(now + TZ_OFFSET_MIN * MIN - SALES_DAYS * 24 * 60 * MIN).toISOString().slice(0, 10);
  const ids = `in.(${outletIds.join(',')})`;
  // Supabase returns at most 1000 rows per request: 35 days x 50+ outlets of daily sales needs paging
  const getAll = async (path) => {
    const rows = [];
    for (let offset = 0; offset < 20000; offset += 1000) {
      const res = await get(`${path}&limit=1000&offset=${offset}`);
      if (!res.ok) return null;
      const page = await res.json();
      rows.push(...page);
      if (page.length < 1000) break;
    }
    return rows;
  };
  try {
    const [eRes, recent] = await Promise.all([
      get(`exceptions?select=outlet_id,business_date,kind,pct_of_expected,value,impact&status=neq.resolved&business_date=gte.${since}&outlet_id=${ids}&order=impact.desc.nullslast`),
      getAll(`daily_sales?select=outlet_id&business_date=gte.${since}&outlet_id=${ids}&order=outlet_id,business_date`),
    ]);
    if (!eRes.ok || !recent) return null; // schema not exposed yet / not deployed: "Not connected yet"
    const open = await eRes.json();
    const seen = new Set(recent.map((r) => r.outlet_id));
    const by = {};
    for (const e of open) (by[e.outlet_id] ||= []).push(e);
    const dm = (d) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
    const out = {};
    for (const id of outletIds) {
      const list = by[id];
      if (list?.length) {
        // the worst one: red before amber, then no sales > lowest % of normal > most RM at stake (list order)
        const pick = (l) => {
          const drops = l.filter((e) => e.kind === 'sales_drop').sort((a, b) => a.pct_of_expected - b.pct_of_expected);
          return l.find((e) => e.kind === 'no_sales') || drops[0] || l[0];
        };
        const reds = list.filter(isRedException);
        const worst = pick(reds.length ? reds : list);
        const day = dm(worst.business_date);
        const text = worst.kind === 'no_sales' ? `No sales in the report (${day})`
          : worst.kind === 'sales_drop' ? `Sales ${worst.pct_of_expected}% of normal (${day})`
          : worst.kind === 'discount_spike' ? `Discounts ${Math.round(worst.value)}% of sales (${day})`
          : `Voids RM${Math.round(worst.value)} (${day})`;
        out[id] = { status: reds.length ? 'red' : 'amber', text, open: list.length, red: reds.length };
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
    supabase(env, auth, '/rest/v1/outlets?select=outlet_id,code,name,region,country&monitored=is.true&order=code'),
  ]);
  if (!profRes.ok || !outletsRes.ok) return json({ error: 'could not load from Supabase' }, 502);
  const [profile] = await profRes.json();
  if (!HOD_ROLES.includes(profile?.role)) return json({ error: 'not allowed' }, 403);
  // Singapore hidden for now, one switch for every module (shared/platform.js HIDE_SINGAPORE, mip 10/12).
  // Supabase monitored flags untouched; set HIDE_SINGAPORE to false to bring them back here and on uptime.
  const outlets = (await outletsRes.json()).filter((o) => !isHiddenOutlet(o));

  const now = Date.now();
  const [{ stationsBy, hoursBy, lanBy }, stock, complaints, faults, sales] = await Promise.all([
    loadStations(env),
    stockSignals(env, auth),
    complaintSignals(env, outlets.map((o) => o.outlet_id), now),
    loadOpenFaults(env, auth).then((list) => faultSignals(list, now)),
    salesSignals(env, outlets.map((o) => o.outlet_id), now),
  ]);
  const rows = outlets.map((o) => {
    const signals = {
      devices: deviceSignal(stationsBy[o.outlet_id] || [], lanDownFor(o.outlet_id, { stationsBy, hoursBy, lanBy }, now)),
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
  const [stRows, hoursRows, lanRows] = await db.batch([
    db.prepare(
      `SELECT s.outlet_id, s.channel, s.station, COALESCE(st.status, 'unknown') AS status,
              st.suspected_since AS since, st.last_seen_at
         FROM stations s
         LEFT JOIN station_state st
           ON st.outlet_id = s.outlet_id AND st.channel = s.channel AND st.station = s.station`
    ),
    db.prepare('SELECT outlet_id, operating_hours, opening_time, closing_time FROM outlets'),
    // Only devices that are down right now (LAN devices that are up never change the outlet's health)
    db.prepare('SELECT outlet_id, device, ok, by_station, last_seen_at FROM lan_state WHERE ok = 0'),
  ]);
  const stationsBy = {};
  for (const r of stRows.results) (stationsBy[r.outlet_id] ||= []).push(r);
  const hoursBy = Object.fromEntries(hoursRows.results.map((r) => [r.outlet_id, r]));
  const lanBy = {};
  for (const r of lanRows.results) (lanBy[r.outlet_id] ||= []).push(r);
  return { stationsBy, hoursBy, lanBy };
}

// LAN devices down at one outlet, from loadStations' result.
export function lanDownFor(outletId, { stationsBy, hoursBy, lanBy }, now = Date.now()) {
  const lan = lanBy?.[outletId] || [];
  if (!lan.length) return [];
  const open = hoursBy?.[outletId] ? isOpen(hoursBy[outletId], now) : true;
  return lanDownNames(lan, stationsBy[outletId] || [], open, now);
}
