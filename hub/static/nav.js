/* US Pizza Operations — shared dashboard bar (12/10).
 *
 * One small script, served by the Operations hub at /nav.js and loaded by the hub and every module page
 * (/uptime, /review, /maintenance, /grn — they all share the hub's origin, login and language). On phones and
 * tablets it shows a bottom bar: Home · Uptime · Reviews · Maintenance · GRN, only the ones this person can open.
 * Hidden on wide screens (the "← Operations Hub" links are enough there), when signed out, for the admin account,
 * for anyone with only one dashboard, and while typing (so it never sits on top of the keyboard).
 *
 * 15/10: notification centre (/notifications, everyone) with an unread count, refreshed every minute. 23/10: shown as a
 * bell in the page header (.ops-bell-slot) instead of a 7th bar item, at every width.
 * Who can open what: keep in sync with allowedRoles in src/modules.jsx (and CAN in worker/stats.js).
 * Role: read once per sign-in from Supabase (profiles, the person's own row) and kept for the browser session.
 */
(function () {
  if (window.__opsNav) return;
  window.__opsNav = true;

  var SUPABASE_URL = 'https://yqigynppqmhmsohwrdof.supabase.co';
  var PUBLISHABLE_KEY = 'sb_publishable_uYlMQegmT74Y3IgEf8E7wg_pA2fPBjq';
  var TOKEN_KEY = 'sb-yqigynppqmhmsohwrdof-auth-token'; // supabase-js default storage key for this project
  var CACHE_KEY = 'ops.navRole';

  var OPS_STAFF = ['operations_team', 'area_manager', 'outlet_manager'];
  var ITEMS = [
    { key: 'home', href: '/', roles: null,
      icon: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>' },
    { key: 'uptime', href: '/uptime', roles: OPS_STAFF,
      icon: '<path d="M3 12h4l3-8 4 16 3-8h4"/>' },
    { key: 'review', href: '/review', roles: OPS_STAFF.concat(['customer_service']),
      icon: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>' },
    { key: 'maintenance', href: '/maintenance', roles: OPS_STAFF.concat(['technician', 'central_kitchen']),
      icon: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>' },
    { key: 'grn', href: '/grn', roles: OPS_STAFF,
      icon: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>' },
    { key: 'exception', href: '/exception', roles: OPS_STAFF,
      icon: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>' },
  ];
  // 23/10: the notification centre moved out of the bar (7 items didn't fit a phone) into a bell in each page header:
  // pages put an empty <span class="ops-bell-slot"></span> there and this script fills it (link + unread count).
  var BELL = '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>';
  var LABELS = {
    en: { home: 'Home', uptime: 'Uptime', review: 'Reviews', maintenance: 'Repairs', grn: 'GRN', exception: 'Sales', notifications: 'Notifications', unread: 'new', nav: 'Dashboards' },
    ms: { home: 'Utama', uptime: 'Uptime', review: 'Ulasan', maintenance: 'Baiki', grn: 'GRN', exception: 'Jualan', notifications: 'Pemberitahuan', unread: 'baharu', nav: 'Papan pemuka' },
    zh: { home: '主页', uptime: '在线监控', review: '评价', maintenance: '维修', grn: 'GRN', exception: '销售', notifications: '通知', unread: '新', nav: '看板' },
    my: { home: 'ပင်မ', uptime: 'Uptime', review: 'သုံးသပ်ချက်', maintenance: 'ပြုပြင်ရေး', grn: 'GRN', exception: 'ရောင်းအား', notifications: 'အသိပေး', unread: 'အသစ်', nav: 'Dashboard များ' },
  };

  var CSS =
    '.ops-bell{position:relative;display:grid;place-items:center;width:44px;height:44px;flex:0 0 auto;color:#14203f;background:#fff;' +
    'border:1px solid #e3e7f0;border-radius:14px;box-shadow:0 8px 24px #203a6410;text-decoration:none;box-sizing:border-box}' +
    '.ops-bell svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.ops-bell:hover{border-color:#aebbe6;color:#1f3a93}.ops-bell:focus-visible{outline:3px solid #1f3a93;outline-offset:2px}' +
    '.ops-bell b{position:absolute;top:-6px;right:-6px;min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;display:grid;place-items:center;' +
    'border-radius:999px;background:#c8102e;color:#fff;font-size:11px;font-weight:800;border:2px solid #fff}' +
    '.ops-bell-slot:empty{display:none}' +
    '.ops-nav{position:fixed;left:0;right:0;bottom:0;z-index:900;display:none;background:#fff;border-top:1px solid #e3e7f0;' +
    'box-shadow:0 -6px 20px #14203f14;padding:4px 4px calc(4px + env(safe-area-inset-bottom));font-family:inherit}' +
    '.ops-nav ul{display:flex;list-style:none;margin:0 auto;padding:0;max-width:640px}' +
    '.ops-nav li{flex:1 1 0;min-width:0}' +
    '.ops-nav a{position:relative;display:flex;flex-direction:column;align-items:center;gap:3px;padding:6px 2px;border-radius:10px;color:#6b7690;' +
    'text-decoration:none;font-size:11px;font-weight:700;line-height:1.1;text-align:center;-webkit-tap-highlight-color:transparent}' +
    '.ops-nav a span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.ops-nav svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.ops-nav a[aria-current="page"]{color:#c8102e;background:#fdeef1}' +
    '.ops-nav .ops-badge{position:absolute;top:1px;left:50%;margin-left:4px;min-width:18px;height:18px;padding:0 4px;border-radius:999px;' +
    'background:#c8102e;color:#fff;font-size:10px;font-weight:800;line-height:18px;text-align:center;border:2px solid #fff;box-sizing:content-box}' +
    '.ops-nav a:focus-visible{outline:3px solid #1f3a93;outline-offset:-3px}' +
    '@media (max-width:900px){body.ops-nav-on .ops-nav{display:block}' +
    'body.ops-nav-on{padding-bottom:calc(64px + env(safe-area-inset-bottom))}' +
    'body.ops-nav-on.ops-nav-typing .ops-nav{display:none}}' +
    '@media print{.ops-nav{display:none!important}}';

  function lang() {
    try {
      var l = localStorage.getItem('ops.lang');
      return LABELS[l] ? l : 'en';
    } catch (e) {
      return 'en';
    }
  }

  function session() {
    try {
      var s = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
      if (s && s.currentSession) s = s.currentSession; // older storage shape
      return s && s.access_token && s.user ? { token: s.access_token, uid: s.user.id } : null;
    } catch (e) {
      return null;
    }
  }

  function cached(uid) {
    try {
      var c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
      return c && c.uid === uid ? c.role : undefined;
    } catch (e) {
      return undefined;
    }
  }
  function remember(uid, role) {
    try {
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({ uid: uid, role: role }));
    } catch (e) { /* private mode */ }
  }

  function activeKey() {
    var p = location.pathname;
    for (var i = 1; i < ITEMS.length; i++) {
      var h = ITEMS[i].href;
      if (p === h || p.indexOf(h + '/') === 0) return ITEMS[i].key;
    }
    return p === '/' ? 'home' : null;
  }

  var nav = null;
  var shownFor = null; // "role|lang" currently drawn
  var role = null;
  var uid = null;
  var loading = false;
  var unread = 0; // notification centre count (15/10)
  var unreadAt = 0;

  function draw() {
    drawBell();
    var items = role ? ITEMS.filter(function (it) { return !it.roles || it.roles.indexOf(role) !== -1; }) : [];
    // the bar is only worth it with 2+ dashboards (Home + at least two modules)
    var show = items.length >= 3;
    document.body.classList.toggle('ops-nav-on', show);
    if (!show) return;
    var l = lang();
    var key = role + '|' + l + '|' + location.pathname + '|' + unread;
    if (shownFor === key) return;
    shownFor = key;
    var labels = LABELS[l];
    var active = activeKey();
    if (!nav) {
      nav = document.createElement('nav');
      nav.className = 'ops-nav';
      document.body.appendChild(nav);
    }
    nav.setAttribute('aria-label', labels.nav);
    nav.innerHTML = '<ul>' + items.map(function (it) {
      var badge = it.key === 'notifications' && unread > 0;
      return '<li><a href="' + it.href + '"' + (it.key === active ? ' aria-current="page"' : '') +
        (badge ? ' aria-label="' + labels[it.key] + ' (' + unread + ' ' + labels.unread + ')"' : '') + '>' +
        '<svg viewBox="0 0 24 24" aria-hidden="true">' + it.icon + '</svg><span>' + labels[it.key] + '</span>' +
        (badge ? '<b class="ops-badge" aria-hidden="true">' + (unread > 99 ? '99+' : unread) + '</b>' : '') + '</a></li>';
    }).join('') + '</ul>';
  }

  // Bell in the page header (23/10): every empty-or-stale .ops-bell-slot gets the link + unread count
  var bellFor = null;
  function drawBell() {
    var slots = document.querySelectorAll('.ops-bell-slot');
    var on = role && role !== 'admin';
    var l = lang();
    var key = on ? l + '|' + unread : '';
    for (var i = 0; i < slots.length; i++) {
      var el = slots[i];
      if (el.getAttribute('data-bell') === key) continue;
      el.setAttribute('data-bell', key);
      if (!on) { el.innerHTML = ''; continue; }
      var labels = LABELS[l];
      var label = unread > 0 ? labels.notifications + ' (' + unread + ' ' + labels.unread + ')' : labels.notifications;
      el.innerHTML = '<a class="ops-bell" href="/notifications" aria-label="' + label + '" title="' + labels.notifications + '">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true">' + BELL + '</svg>' +
        (unread > 0 ? '<b aria-hidden="true">' + (unread > 99 ? '99+' : unread) + '</b>' : '') + '</a>';
    }
  }

  function loadRole(s) {
    if (loading) return;
    loading = true;
    fetch(SUPABASE_URL + '/rest/v1/profiles?select=role&user_id=eq.' + encodeURIComponent(s.uid), {
      headers: { apikey: PUBLISHABLE_KEY, Authorization: 'Bearer ' + s.token },
    })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
      .then(function (rows) {
        if (uid !== s.uid) return; // signed in as someone else meanwhile
        role = (rows[0] && rows[0].role) || null;
        remember(s.uid, role);
        draw();
      })
      .catch(function () { /* expired token etc.: the page refreshes it; try again on the next check */ })
      .then(function () { loading = false; });
  }

  // New unread notifications (own rows only, row-level security): a HEAD-style count, at most once a minute
  // unless forced (tab comes back, or the hub says something was just marked read)
  function loadUnread(s, force) {
    if (!s || role === 'admin') return;
    if (!force && Date.now() - unreadAt < 60000) return;
    unreadAt = Date.now();
    // 17/12: only alerts since this person last opened Notifications (same key as hub/src/notifications.js seenSince)
    var since = null;
    try { since = localStorage.getItem('ops.notifsSeen.' + s.uid); } catch (e) { /* storage blocked */ }
    if (!since || isNaN(Date.parse(since))) since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    fetch(SUPABASE_URL + '/rest/v1/notifications?select=id&read_at=is.null&created_at=gt.' + encodeURIComponent(since), {
      headers: { apikey: PUBLISHABLE_KEY, Authorization: 'Bearer ' + s.token, Prefer: 'count=exact', Range: '0-0' },
    })
      .then(function (r) {
        var range = r.headers.get('content-range') || '';
        var n = Number(range.split('/')[1]);
        if (uid === s.uid && Number.isFinite(n) && n !== unread) { unread = n; draw(); }
      })
      .catch(function () { /* offline / expired token: next check */ });
  }

  // Cheap check (no network unless the signed-in person changed): every few seconds and when the tab comes back
  function check() {
    var s = session();
    var id = s ? s.uid : null;
    if (id !== uid) {
      uid = id;
      role = id ? cached(id) : null;
      shownFor = null;
      if (id && role === undefined) {
        role = null;
        loadRole(s);
      }
    } else if (id && role === null && !loading && cached(id) === undefined) {
      loadRole(s);
    }
    if (!id) unread = 0;
    else loadUnread(s, false);
    draw();
  }

  // Don't sit on top of the keyboard while typing
  function typing(e) {
    var t = e.target;
    var on = e.type === 'focusin' && t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    document.body.classList.toggle('ops-nav-typing', Boolean(on));
  }

  function start() {
    var style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    check();
    setInterval(check, 3000);
    window.addEventListener('storage', function (e) {
      if (e.key === TOKEN_KEY || e.key === 'ops.lang') { shownFor = null; check(); }
      if (e.key && e.key.indexOf('ops.notifsSeen.') === 0) loadUnread(session(), true); // Notifications opened in another tab
    });
    window.addEventListener('ops-lang', function () { shownFor = null; draw(); }); // language changed in this tab
    window.addEventListener('ops-notifs-changed', function () { loadUnread(session(), true); }); // marked read in the hub
    window.addEventListener('popstate', draw); // hub page changes (SPA)
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { unreadAt = 0; check(); }
    });
    document.addEventListener('focusin', typing);
    document.addEventListener('focusout', typing);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
