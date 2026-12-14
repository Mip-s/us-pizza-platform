// Remembered filters + last-loaded data, shared by every app (9/12). Copied into each app by scripts/sync-shared.mjs:
// edit this file, never the copies.
//
// Filters: useSticky('review', { platform: '', ... }) keeps the picks in localStorage, per account on this browser. The region is
// kept once for all apps ('ops.f.region'), so picking Penang in one app shows Penang in the others too.
// A link's ?q= / ?outlet= (hub, push alerts) is passed in as an override for that visit and isn't remembered.
//
// Last data: readCache / writeCache keep each app's last API answer per signed-in user, so the page shows it straight
// away and refreshes in the background. Cleared on sign-out (clearCache) and ignored for another user.
import { useEffect, useState } from 'react';
import { SUPABASE_URL } from './platform.js';

// Filters are kept per account (mip, 10/12): two managers sharing one PC each get their own picks. The signed-in
// user is read from supabase-js's own session entry (same key as hub/static/nav.js); no session = 'anon'.
const TOKEN_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`;
function currentUser() {
  try {
    const s = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
    return s?.user?.id || s?.currentSession?.user?.id || 'anon';
  } catch {
    return 'anon';
  }
}
const fkey = (name) => `ops.f.${currentUser()}.${name}`;
const C = 'ops.cache.';
const SHARED = ['region']; // filter keys kept once for every app
const MAX_CACHE_CHARS = 1500000; // ~3 MB of localStorage (UTF-16); bigger answers just aren't cached

function get(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? undefined : JSON.parse(raw);
  } catch {
    return undefined; // private mode / bad JSON
  }
}
function put(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // full or blocked
  }
}

// Remembered values for these filter keys (only the keys in `defaults`, only the same type).
export function readSticky(app, defaults) {
  const saved = get(fkey(app)) || {};
  const out = { ...defaults };
  for (const k of Object.keys(defaults)) {
    const v = SHARED.includes(k) ? get(fkey(k)) : saved[k];
    if (v !== undefined && typeof v === typeof defaults[k]) out[k] = v;
  }
  return out;
}

export function writeSticky(app, value, keys) {
  const own = { ...(get(fkey(app)) || {}) }; // merge: an app can remember several filter groups under one name
  for (const k of keys) {
    if (!(k in value)) continue;
    if (SHARED.includes(k)) put(fkey(k), value[k]);
    else own[k] = value[k];
  }
  put(fkey(app), own);
}

// Like useState for a filter object. `defaults` lists the keys to remember. `overrides` come from the link (hub, push
// alert): when any is set, this visit starts from the defaults plus the link, so a remembered region or category can't
// hide the outlet or alert the link points at. Nothing is saved until the person changes a filter.
export function hasLink(overrides) {
  return Object.values(overrides || {}).some((v) => v !== undefined && v !== null && v !== '');
}
export function useSticky(app, defaults, overrides = {}) {
  const keys = Object.keys(defaults);
  const [value, setValue] = useState(() =>
    hasLink(overrides) ? { ...defaults, ...overrides } : { ...readSticky(app, defaults), ...overrides }
  );
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (touched) writeSticky(app, value, keys);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, value, touched]);
  const set = (next) => {
    setTouched(true);
    setValue(next);
  };
  return [value, set];
}

// One remembered value (a period, a sort order).
// fromLink: the page was opened from a link, so start from `initial` this visit.
export function useStickyValue(app, key, initial, fromLink = false) {
  const [obj, setObj] = useSticky(app, { [key]: initial }, fromLink ? { [key]: initial, _link: '1' } : {});
  return [obj[key], (v) => setObj((p) => ({ ...p, [key]: typeof v === 'function' ? v(p[key]) : v }))];
}

// Last data for this app + user, or null. maxAgeMs: older than this = don't show (default 1 day).
export function readCache(app, userId, maxAgeMs = 24 * 3600 * 1000) {
  if (!userId) return null;
  const c = get(C + app);
  if (!c || c.user !== userId || !c.at || Date.now() - c.at > maxAgeMs) return null;
  return { data: c.data, at: c.at };
}

export function writeCache(app, userId, data) {
  if (!userId || data == null) return;
  let text;
  try {
    text = JSON.stringify({ user: userId, at: Date.now(), data });
  } catch {
    return;
  }
  if (text.length > MAX_CACHE_CHARS) {
    try { localStorage.removeItem(C + app); } catch { /* ignore */ }
    return;
  }
  try {
    localStorage.setItem(C + app, text);
  } catch {
    // Full: drop every app's cached data (filters stay) and try once more
    clearCache();
    try { localStorage.setItem(C + app, text); } catch { /* skip */ }
  }
}

// Sign-out: forget every app's last data on this device (shared outlet PCs).
export function clearCache() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(C)) localStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

// A remembered pick this app (or this person) doesn't have, e.g. a region from another app or an outlet of the person
// who used this device before: clear it once the lists have loaded, so the page never filters down to nothing.
// lists: { region: ['Penang', ...], outlet: ['<id>', ...] } (null/empty = not loaded yet, left alone)
export function useValidPicks(value, setValue, lists) {
  const sig = JSON.stringify(lists);
  useEffect(() => {
    const bad = Object.entries(lists).filter(([k, list]) => list?.length && value[k] && !list.includes(value[k]));
    if (bad.length) setValue((p) => ({ ...p, ...Object.fromEntries(bad.map(([k]) => [k, ''])) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, value.region, value.outlet]);
}

// "Clear filters" button (9/12): shown only while a filter is on. `filters` = the filter values to check.
export function anyFilter(filters) {
  return Object.values(filters).some((v) => v !== undefined && v !== null && v !== '' && v !== false && v !== 'ALL');
}
// After clearing, drop the link's ?q= / ?outlet= / ?outlets= / ?alert= so a reload doesn't bring them back.
export function clearLinkParams() {
  try {
    const u = new URL(window.location.href);
    let changed = false;
    for (const k of ['q', 'outlet', 'outlets', 'alert']) {
      if (u.searchParams.has(k)) { u.searchParams.delete(k); changed = true; }
    }
    if (changed) window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
  } catch {
    /* ignore */
  }
}
