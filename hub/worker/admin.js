// User admin API — only for the fixed admin account (ADMIN_EMAILS).
//
//   GET    /api/admin/users                 users (login + profile + outlets) and the outlet list
//   POST   /api/admin/users                 create  { email, password, full_name, role, phone, outlet_ids }
//   PATCH  /api/admin/users/:id             update  { email?, full_name, role, phone, outlet_ids }
//   POST   /api/admin/users/:id/password    set a new password { password }
//   DELETE /api/admin/users/:id             delete the login (profile + assignments cascade)
//   GET    /api/admin/technicians           the Maintenance Tracker technician list (+ equipment types, regions)
//   POST   /api/admin/technicians           add a technician (no login needed — e.g. a vendor reached by phone)
//   PATCH  /api/admin/technicians/:id       edit / set inactive (open jobs then go back to the queue)
//   (8/10: only the admin manages technicians; operations can only switch them on / off duty)
//
// Auth: the hub sends the signed-in user's Supabase token; we ask Supabase who it is and only
// continue if the email is an admin email. All changes then use the service-role key
// (Worker secret SUPABASE_SERVICE_ROLE_KEY) — it never reaches the browser.
//
// What a role needs (same tables the dashboards' RLS reads):
//   outlet_manager  -> outlet_managers row per outlet + outlets.outlet_manager_id
//   area_manager    -> one area_managers row + outlets.area_manager_id on each of their outlets
//   operations_team / customer_service -> profile only (they see every outlet)
//   technician      -> linked row in maintenance_tracker.technician_pool (matched by email, created if missing);
//                      moving them to another role (or deleting the login) sets that row inactive

// Keep in sync with ADMIN_EMAILS in src/auth.jsx
export const ADMIN_EMAILS = ['admin@uspizza.com'];
const ROLES = ['operations_team', 'area_manager', 'outlet_manager', 'customer_service', 'technician', 'central_kitchen'];
const OUTLET_ROLES = ['area_manager', 'outlet_manager'];
const MIN_PASSWORD = 8;

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- Supabase (service role) ----------
function svc(env) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new HttpError(500, 'SUPABASE_SERVICE_ROLE_KEY is not set on the hub Worker');
  const call = async (method, path, body, prefer, schema) => {
    const res = await fetch(`${env.SUPABASE_URL}${path}`, {
      method,
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
        ...(prefer ? { Prefer: prefer } : {}),
        ...(schema ? { 'Accept-Profile': schema, 'Content-Profile': schema } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const msg = data?.msg || data?.message || data?.error_description || data?.error || text || `HTTP ${res.status}`;
      throw new HttpError(res.status === 422 || res.status === 400 ? 400 : 502, String(msg));
    }
    return data;
  };
  return {
    get: (path) => call('GET', `/rest/v1/${path}`),
    upsert: (table, rows, onConflict) =>
      call('POST', `/rest/v1/${table}?on_conflict=${onConflict}`, rows, 'return=representation,resolution=merge-duplicates'),
    patch: (path, body) => call('PATCH', `/rest/v1/${path}`, body, 'return=minimal'),
    del: (path) => call('DELETE', `/rest/v1/${path}`, undefined, 'return=minimal'),
    auth: (method, path, body) => call(method, `/auth/v1/admin/${path}`, body),
    // Maintenance Tracker tables
    mt: {
      get: (path) => call('GET', `/rest/v1/${path}`, undefined, undefined, 'maintenance_tracker'),
      insert: (table, row) => call('POST', `/rest/v1/${table}`, row, 'return=minimal', 'maintenance_tracker'),
      patch: (path, body) => call('PATCH', `/rest/v1/${path}`, body, 'return=minimal', 'maintenance_tracker'),
    },
  };
}

const inList = (ids) => `(${ids.map((id) => `"${id}"`).join(',')})`;
const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(String(s || ''));

async function requireAdmin(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) throw new HttpError(401, 'not signed in');
  const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: auth },
  });
  if (!res.ok) throw new HttpError(401, 'session expired');
  const user = await res.json();
  if (!ADMIN_EMAILS.includes(String(user.email || '').toLowerCase())) throw new HttpError(403, 'admin only');
  return user;
}

// ---------- validation ----------
function clean(body, { creating }) {
  const out = {};
  const email = String(body.email || '').trim().toLowerCase();
  if (creating || body.email !== undefined) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (ADMIN_EMAILS.includes(email)) throw new HttpError(400, 'That email is reserved for the admin account.');
    out.email = email;
  }
  out.full_name = String(body.full_name || '').trim();
  if (!out.full_name) throw new HttpError(400, 'Enter the person\'s name.');
  out.role = body.role;
  if (!ROLES.includes(out.role)) throw new HttpError(400, 'Pick a role.');
  out.phone = String(body.phone || '').trim() || null;
  out.outlet_ids = OUTLET_ROLES.includes(out.role) ? [...new Set((body.outlet_ids || []).filter(isUuid))] : [];
  if (OUTLET_ROLES.includes(out.role) && out.outlet_ids.length === 0) throw new HttpError(400, 'Pick at least one outlet for this role.');
  if (creating) {
    out.password = String(body.password || '');
    if (out.password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters.`);
  }
  return out;
}

// ---------- role assignments ----------
async function syncAssignments(sb, userId, { role, email, phone, outlet_ids, full_name }) {
  // Outlet manager
  const omRows = await sb.get(`outlet_managers?select=id,outlet_id&user_id=eq.${userId}`);
  if (role === 'outlet_manager') {
    const drop = omRows.filter((r) => !outlet_ids.includes(r.outlet_id)).map((r) => r.id);
    if (drop.length) await sb.del(`outlet_managers?id=in.${inList(drop)}`); // outlets.outlet_manager_id -> null (FK)
    const rows = await sb.upsert(
      'outlet_managers',
      outlet_ids.map((outlet_id) => ({ user_id: userId, outlet_id, phone, email, updated_at: new Date().toISOString() })),
      'user_id,outlet_id'
    );
    // Primary outlet manager on the outlet (used by the outlet_manager_see_own policy + manager views)
    await Promise.all(rows.map((r) => sb.patch(`outlets?outlet_id=eq.${r.outlet_id}`, { outlet_manager_id: r.id })));
  } else if (omRows.length) {
    await sb.del(`outlet_managers?user_id=eq.${userId}`);
  }

  // Area manager
  const [am] = await sb.get(`area_managers?select=id&user_id=eq.${userId}`);
  if (role === 'area_manager') {
    const [row] = await sb.upsert('area_managers', [{ user_id: userId, phone, email }], 'user_id');
    await sb.patch(`outlets?area_manager_id=eq.${row.id}&outlet_id=not.in.${inList(outlet_ids)}`, { area_manager_id: null });
    await sb.patch(`outlets?outlet_id=in.${inList(outlet_ids)}`, { area_manager_id: row.id });
  } else if (am) {
    await sb.del(`area_managers?id=eq.${am.id}`); // outlets.area_manager_id -> null (FK)
  }

  // Technician: link the login to their row in the technician list (same email), or add them to it
  const linked = await sb.mt.get(`technician_pool?select=id&user_id=eq.${userId}`);
  if (role === 'technician') {
    const [byEmail] = linked.length ? [] : await sb.mt.get(`technician_pool?select=id,user_id&email=ilike.${encodeURIComponent(email)}`);
    if (linked.length) {
      await sb.mt.patch(`technician_pool?user_id=eq.${userId}`, { email, is_active: true });
    } else if (byEmail && !byEmail.user_id) {
      await sb.mt.patch(`technician_pool?id=eq.${byEmail.id}`, { user_id: userId, is_active: true });
    } else if (byEmail) {
      throw new HttpError(400, 'Another login is already linked to the technician with this email.');
    } else {
      await sb.mt.insert('technician_pool', { name: full_name, email, phone, user_id: userId });
    }
  } else if (linked.length) {
    // Moved to another role: keep the technician row (history) but take them off the list so they
    // stop getting auto-assigned jobs — is_active=false sends their open jobs back to the queue.
    // The admin can re-activate them under Technicians if they're still a phone-only vendor.
    await sb.mt.patch(`technician_pool?user_id=eq.${userId}`, { user_id: null, is_active: false });
  }
}

// ---------- technicians (Maintenance Tracker) ----------
async function listTechnicians(sb) {
  const [technicians, types, outlets, jobs] = await Promise.all([
    sb.mt.get('technician_pool?select=*&order=is_active.desc,name'),
    sb.mt.get('asset_types?select=asset_type,label,category,sort_order&order=sort_order'),
    sb.get('outlets?select=region&monitored=is.true'),
    sb.mt.get('faults?select=technician_id&status=in.(assigned,in_progress,on_hold)&technician_id=not.is.null'),
  ]);
  const open = {};
  for (const j of jobs) open[j.technician_id] = (open[j.technician_id] || 0) + 1;
  return {
    technicians: technicians.map((t) => ({ ...t, open_jobs: open[t.id] || 0 })),
    types,
    regions: [...new Set(outlets.map((o) => o.region).filter(Boolean))].sort(),
  };
}

function cleanTechnician(body, types, regions) {
  const name = String(body.name || '').trim();
  if (!name) throw new HttpError(400, "Enter the technician's name.");
  const email = String(body.email || '').trim().toLowerCase() || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address (or leave it empty).');
  const list = (x) => (Array.isArray(x) ? [...new Set(x.map(String))] : []);
  return {
    name: name.slice(0, 120),
    company: String(body.company || '').trim().slice(0, 120) || null,
    phone: String(body.phone || '').trim().slice(0, 40) || null,
    email,
    specialties: list(body.specialties).filter((t) => types.includes(t)),
    regions: list(body.regions).filter((r) => regions.includes(r)),
    ...(body.is_active === undefined ? {} : { is_active: Boolean(body.is_active) }),
  };
}

async function saveTechnician(sb, id, body) {
  const ref = await listTechnicians(sb);
  const row = cleanTechnician(body, ref.types.map((t) => t.asset_type), ref.regions);
  if (row.email && ref.technicians.some((t) => t.email?.toLowerCase() === row.email && t.id !== id)) {
    throw new HttpError(400, 'Another technician already has this email.');
  }
  if (id) {
    if (!isUuid(id) || !ref.technicians.some((t) => t.id === id)) throw new HttpError(404, 'technician not found');
    await sb.mt.patch(`technician_pool?id=eq.${id}`, row);
  } else {
    await sb.mt.insert('technician_pool', { ...row, is_active: true });
  }
}

// ---------- handlers ----------
async function listUsers(sb) {
  const [authRes, profiles, om, am, outlets] = await Promise.all([
    sb.auth('GET', 'users?page=1&per_page=1000'),
    sb.get('profiles?select=user_id,full_name,role'),
    sb.get('outlet_managers?select=user_id,outlet_id,phone'),
    sb.get('area_managers?select=id,user_id,phone'),
    sb.get('outlets?select=outlet_id,code,name,region,area_manager_id&order=code'),
  ]);
  const profileBy = Object.fromEntries(profiles.map((p) => [p.user_id, p]));
  const amBy = Object.fromEntries(am.map((a) => [a.user_id, a]));
  const users = (authRes?.users || []).map((u) => {
    const p = profileBy[u.id];
    const a = amBy[u.id];
    const myOm = om.filter((r) => r.user_id === u.id);
    const outlet_ids =
      p?.role === 'area_manager' && a
        ? outlets.filter((o) => o.area_manager_id === a.id).map((o) => o.outlet_id)
        : myOm.map((r) => r.outlet_id);
    return {
      id: u.id,
      email: u.email,
      full_name: p?.full_name || (ADMIN_EMAILS.includes(String(u.email || '').toLowerCase()) ? 'Admin' : ''),
      role: p?.role || null,
      phone: (p?.role === 'area_manager' ? a?.phone : myOm[0]?.phone) || '',
      outlet_ids,
      created_at: u.created_at,
      last_sign_in_at: u.last_sign_in_at || null,
      is_admin: ADMIN_EMAILS.includes(String(u.email || '').toLowerCase()),
    };
  });
  users.sort((x, y) => Number(y.is_admin) - Number(x.is_admin) || (x.full_name || x.email).localeCompare(y.full_name || y.email));
  return { users, outlets: outlets.map(({ area_manager_id, ...o }) => o), roles: ROLES };
}

async function getTarget(sb, id) {
  if (!isUuid(id)) throw new HttpError(404, 'user not found');
  const u = await sb.auth('GET', `users/${id}`);
  if (ADMIN_EMAILS.includes(String(u?.email || '').toLowerCase())) throw new HttpError(400, 'The admin account can\'t be changed here.');
  return u;
}

export async function handleAdmin(request, env, pathname) {
  try {
    await requireAdmin(request, env);
    const sb = svc(env);
    const method = request.method;
    const body = method === 'GET' || method === 'DELETE' ? {} : await request.json().catch(() => ({}));
    const tm = pathname.match(/^\/api\/admin\/technicians(?:\/([^/]+))?$/);
    if (tm) {
      if (!tm[1] && method === 'GET') return json(await listTechnicians(sb));
      if (!tm[1] && method === 'POST') return json({ ok: true, ...(await saveTechnician(sb, null, body)) }, 201);
      if (tm[1] && method === 'PATCH') return json({ ok: true, ...(await saveTechnician(sb, tm[1], body)) });
      return json({ error: 'not found' }, 404);
    }

    const m = pathname.match(/^\/api\/admin\/users(?:\/([^/]+))?(\/password)?$/);
    if (!m) return json({ error: 'not found' }, 404);
    const [, id, pw] = m;

    if (!id && method === 'GET') return json(await listUsers(sb));

    if (!id && method === 'POST') {
      const v = clean(body, { creating: true });
      const created = await sb.auth('POST', 'users', {
        email: v.email,
        password: v.password,
        email_confirm: true,
        user_metadata: { full_name: v.full_name },
      });
      try {
        await sb.upsert('profiles', [{ user_id: created.id, full_name: v.full_name, role: v.role }], 'user_id');
        await syncAssignments(sb, created.id, { ...v, email: v.email });
      } catch (err) {
        await sb.auth('DELETE', `users/${created.id}`).catch(() => {}); // don't leave a half-made login
        throw err;
      }
      return json({ ok: true, id: created.id }, 201);
    }

    if (id && pw && method === 'POST') {
      await getTarget(sb, id);
      const password = String(body.password || '');
      if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters.`);
      await sb.auth('PUT', `users/${id}`, { password });
      return json({ ok: true });
    }

    if (id && !pw && method === 'PATCH') {
      const u = await getTarget(sb, id);
      const v = clean(body, { creating: false });
      const email = v.email || u.email;
      if (v.email && v.email !== u.email) await sb.auth('PUT', `users/${id}`, { email: v.email, email_confirm: true });
      await sb.upsert('profiles', [{ user_id: id, full_name: v.full_name, role: v.role }], 'user_id');
      await syncAssignments(sb, id, { ...v, email });
      return json({ ok: true });
    }

    if (id && !pw && method === 'DELETE') {
      await getTarget(sb, id);
      // Same as a role change: a deleted technician login must not keep getting auto-assigned jobs
      // (the FK only nulls user_id). Inactive -> their open jobs go back to the queue.
      await sb.mt.patch(`technician_pool?user_id=eq.${id}`, { is_active: false });
      await sb.auth('DELETE', `users/${id}`);
      return json({ ok: true });
    }

    return json({ error: 'not found' }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error('admin failed:', err.stack || err.message);
    return json({ error: 'internal error' }, 500);
  }
}
