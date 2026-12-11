import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabase.js';

// Notification centre (15/10): every alert pushed to this person by any module (public.notifications, own rows only —
// row-level security). Written by the module Workers; the GRN Chaser's come from a trigger on its chase_log.

export const MODULE_KEYS = ['uptime', 'review', 'maintenance', 'grn', 'exception'];
export const MODULE_LABEL = { uptime: 'Uptime', review: 'Reviews', maintenance: 'Maintenance', grn: 'GRN', exception: 'Exceptions' };

// Types per module (category column). Unknown ones are shown as they are.
export const TYPES = {
  uptime: { critical_down: 'Outlet down', degraded: 'Partly down', healthy: 'Back online', lan_down: 'LAN device down', lan_ok: 'LAN device back' },
  review: { critical: 'Food safety', fs_check: 'Possible food safety', high: 'Low rating', warning: 'Complaint' },
  maintenance: {
    technician: 'Repair job', central_kitchen: 'Stock at risk', back_working: 'Back working', no_technician: 'No technician free',
    on_hold: 'On hold too long', queue_waiting: 'Waiting in queue', stale_urgent: 'Open for days', confirm_fix: 'Confirm the fix',
  },
  grn: { chase: 'GRN reminder', escalation: 'Repeat miss', summary: 'Area summary', upload_reminder: 'Upload reminder' },
  exception: { sales_drop: 'Sales below normal', daily: 'Daily exceptions' },
};
// red = needs someone now, amber = follow up, green = good news, blue = information
export const TONE = {
  'uptime:critical_down': 'red', 'uptime:degraded': 'amber', 'uptime:healthy': 'green', 'uptime:lan_down': 'amber', 'uptime:lan_ok': 'green',
  'review:critical': 'red', 'review:fs_check': 'red', 'review:high': 'amber', 'review:warning': 'amber',
  'maintenance:technician': 'amber', 'maintenance:central_kitchen': 'red', 'maintenance:no_technician': 'red',
  'maintenance:back_working': 'green', 'maintenance:on_hold': 'amber', 'maintenance:queue_waiting': 'amber',
  'maintenance:stale_urgent': 'red', 'maintenance:confirm_fix': 'blue',
  'grn:chase': 'amber', 'grn:escalation': 'red', 'grn:summary': 'blue', 'grn:upload_reminder': 'blue',
  'exception:sales_drop': 'red', 'exception:daily': 'red',
};

export const PAGE = 50;
const CHANGED = 'ops-notifs-changed';
export const announceChange = () => window.dispatchEvent(new Event(CHANGED));

// Search (11/12): every word must appear in the title or text (case ignored). A word that is an outlet code
// (e.g. 081, SG-002) also matches that outlet's name, since alerts are titled by name.
const clean = (w) => w.replace(/[,()"'\\%*:]/g, '');
let outletList = null;
async function outletNames() {
  if (!outletList) {
    const { data } = await supabase.from('outlets').select('code,name');
    outletList = data || [];
  }
  return outletList;
}
export async function searchTerms(q) {
  const words = String(q || '').trim().split(/\s+/).map(clean).filter(Boolean).slice(0, 6);
  if (!words.length) return [];
  const needOutlets = words.some((w) => /\d/.test(w));
  const list = needOutlets ? await outletNames().catch(() => []) : [];
  return words.map((w) => {
    const hit = list.find((o) => String(o.code || '').toLowerCase() === w.toLowerCase());
    const name = hit ? clean(String(hit.name || '').replace(/^US Pizza\s+/i, '')).trim() : '';
    return name ? [w, name] : [w];
  });
}

// One page of the list. filters: { module, type, unread, q }
export async function fetchNotifications({ module, type, unread, q: search }, offset = 0) {
  let q = supabase
    .from('notifications')
    .select('id,module,category,title,body,url,delivered,created_at,read_at')
    .order('created_at', { ascending: false })
    .range(offset, offset + PAGE - 1);
  if (module) q = q.eq('module', module);
  if (module && type) q = q.eq('category', type);
  if (unread) q = q.is('read_at', null);
  for (const alts of await searchTerms(search)) {
    q = q.or(alts.flatMap((v) => [`title.ilike."*${v}*"`, `body.ilike."*${v}*"`]).join(','));
  }
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

export async function markRead(ids) {
  if (!ids.length) return;
  const { error } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids).is('read_at', null);
  if (error) throw error;
  announceChange();
}

export async function markAllRead() {
  const { data } = await supabase.auth.getUser();
  if (!data?.user) return;
  const { error } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', data.user.id).is('read_at', null);
  if (error) throw error;
  announceChange();
}

export async function unreadCount() {
  const { count, error } = await supabase.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
  if (error) throw error;
  return count || 0;
}

// Unread count for the header bell: every minute, when the tab comes back, and right after marking things read.
export function useUnreadCount(enabled = true) {
  const [count, setCount] = useState(0);
  const refresh = useCallback(() => {
    if (!enabled) return;
    unreadCount().then(setCount, () => {});
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return undefined;
    refresh();
    const timer = setInterval(() => document.visibilityState === 'visible' && refresh(), 60 * 1000); // on screen only
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    window.addEventListener(CHANGED, refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener(CHANGED, refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, refresh]);
  return count;
}
