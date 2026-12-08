import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiGet, apiSend } from '../api.js';
import { ROLE_LABELS } from '../auth.jsx';
import Technicians from './Technicians.jsx';

// Admin only: manage who can sign in and what they see.
// Everything is saved through /api/admin/* (hub Worker, service key) — never directly from the browser.

const ROLE_HELP = {
  operations_team: 'HOD panel + every dashboard, all outlets',
  area_manager: 'Dashboards for the outlets picked below',
  outlet_manager: 'Dashboards for their own outlet(s)',
  customer_service: 'Review Watcher only, all outlets',
  technician: 'Maintenance Tracker only — just the repair jobs assigned to them. Set what they handle and their regions under Technicians below.',
  central_kitchen: 'Maintenance Tracker only, read-only — oven / fridge / freezer breakdowns (stock at risk), all outlets',
};
const OUTLET_ROLES = ['area_manager', 'outlet_manager'];
const MIN_PASSWORD = 8;

const EMPTY = { email: '', full_name: '', role: '', phone: '', password: '', outlet_ids: [] };

function makePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

const when = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-MY', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Never';

// ---------------------------------------------------------------------------
function OutletPicker({ outlets, value, onChange }) {
  const [q, setQ] = useState('');
  const selected = new Set(value);
  const shown = outlets.filter((o) => `${o.code} ${o.name} ${o.region || ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const byRegion = shown.reduce((acc, o) => ((acc[o.region || 'Unassigned'] ||= []).push(o), acc), {});
  const toggle = (id) => onChange(selected.has(id) ? value.filter((v) => v !== id) : [...value, id]);
  const setRegion = (list, on) =>
    onChange(on ? [...new Set([...value, ...list.map((o) => o.outlet_id)])] : value.filter((v) => !list.some((o) => o.outlet_id === v)));
  const codeOf = Object.fromEntries(outlets.map((o) => [o.outlet_id, o.code]));

  return (
    <div className="picker">
      <div className="picker-head">
        <input className="login-input" type="search" placeholder="Search outlet, code or region" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search outlets" />
        <span className="muted small">{value.length} selected</span>
      </div>
      {value.length > 0 && (
        <div className="chips">
          {value.map((id) => (
            <button type="button" key={id} className="chip" onClick={() => toggle(id)} title="Remove">
              {codeOf[id] || '?'} ✕
            </button>
          ))}
        </div>
      )}
      <div className="picker-list">
        {Object.entries(byRegion).map(([region, list]) => {
          const all = list.every((o) => selected.has(o.outlet_id));
          return (
            <fieldset key={region} className="picker-group">
              <legend>
                {region}
                <button type="button" className="link-button" onClick={() => setRegion(list, !all)}>
                  {all ? 'Clear' : 'Select all'}
                </button>
              </legend>
              {list.map((o) => (
                <label key={o.outlet_id} className="picker-item">
                  <input type="checkbox" checked={selected.has(o.outlet_id)} onChange={() => toggle(o.outlet_id)} />
                  <span className="code">{o.code}</span> {o.name.replace(/^US Pizza /, '')}
                </label>
              ))}
            </fieldset>
          );
        })}
        {shown.length === 0 && <p className="muted small">No outlets match.</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
function UserForm({ user, outlets, onSaved, onCancel }) {
  const creating = !user;
  const [v, setV] = useState(() => (creating ? { ...EMPTY, password: makePassword() } : { ...EMPTY, ...user }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwDone, setPwDone] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (k) => (e) => setV((p) => ({ ...p, [k]: e.target.value }));
  const needsOutlets = OUTLET_ROLES.includes(v.role);

  const save = async (e) => {
    e.preventDefault();
    setError('');
    if (creating && v.password.length < MIN_PASSWORD) return setError(`Password must be at least ${MIN_PASSWORD} characters.`);
    if (needsOutlets && v.outlet_ids.length === 0) return setError('Pick at least one outlet for this role.');
    setBusy(true);
    try {
      const payload = { email: v.email, full_name: v.full_name, role: v.role, phone: v.phone, outlet_ids: needsOutlets ? v.outlet_ids : [] };
      if (creating) await apiSend('POST', '/api/admin/users', { ...payload, password: v.password });
      else await apiSend('PATCH', `/api/admin/users/${user.id}`, payload);
      onSaved(creating ? { email: v.email, password: v.password, name: v.full_name } : null);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    setError('');
    setPwDone('');
    if (newPw.length < MIN_PASSWORD) return setError(`Password must be at least ${MIN_PASSWORD} characters.`);
    setBusy(true);
    try {
      await apiSend('POST', `/api/admin/users/${user.id}/password`, { password: newPw });
      setPwDone(newPw);
      setNewPw('');
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };

  const remove = async () => {
    setBusy(true);
    try {
      await apiSend('DELETE', `/api/admin/users/${user.id}`);
      onSaved(null);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <form className="panel user-form" onSubmit={save}>
      <div className="panel-head">
        <div>
          <div className="eyebrow">{creating ? 'New user' : 'Edit user'}</div>
          <h2>{creating ? 'Add a user' : v.full_name || v.email}</h2>
        </div>
        <button type="button" className="ghost-button" onClick={onCancel}>Close</button>
      </div>

      {error && <div className="login-error" role="alert">{error}</div>}

      <div className="form-grid">
        <div>
          <label className="login-label" htmlFor="u-name">Full name</label>
          <input id="u-name" className="login-input" required value={v.full_name} onChange={set('full_name')} />
        </div>
        <div>
          <label className="login-label" htmlFor="u-email">Email (login)</label>
          <input id="u-email" className="login-input" type="email" required autoComplete="off" placeholder="name@uspizza.com" value={v.email} onChange={set('email')} />
        </div>
        <div>
          <label className="login-label" htmlFor="u-role">Role</label>
          <select id="u-role" className="login-input" required value={v.role} onChange={set('role')}>
            <option value="" disabled>Choose a role…</option>
            {Object.keys(ROLE_HELP).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </select>
          {v.role && <small className="field-hint">{ROLE_HELP[v.role]}</small>}
        </div>
        <div>
          <label className="login-label" htmlFor="u-phone">Phone <span className="muted">(optional)</span></label>
          <input id="u-phone" className="login-input" type="tel" placeholder="012-345 6789" value={v.phone} onChange={set('phone')} />
        </div>
        {creating && (
          <div className="span-2">
            <label className="login-label" htmlFor="u-pw">Temporary password</label>
            <div className="input-row">
              <input id="u-pw" className="login-input mono" required minLength={MIN_PASSWORD} value={v.password} onChange={set('password')} />
              <button type="button" className="ghost-button" onClick={() => setV((p) => ({ ...p, password: makePassword() }))}>New</button>
            </div>
            <small className="field-hint">Send this to them — they can change it in the hub under “Change password”.</small>
          </div>
        )}
      </div>

      {needsOutlets && (
        <>
          <label className="login-label">{v.role === 'area_manager' ? 'Outlets they manage' : 'Their outlet(s)'}</label>
          <OutletPicker outlets={outlets} value={v.outlet_ids} onChange={(ids) => setV((p) => ({ ...p, outlet_ids: ids }))} />
        </>
      )}

      <div className="form-actions">
        <button type="submit" className="primary-button" disabled={busy}>
          {busy ? 'Saving…' : creating ? 'Create user' : 'Save changes'}
        </button>
        <button type="button" className="ghost-button" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>

      {!creating && (
        <div className="danger-zone">
          <div>
            <h3>Set a new password</h3>
            {pwDone && <div className="form-success" role="status">Password changed to <code>{pwDone}</code> — send it to {v.full_name || v.email}.</div>}
            <div className="input-row">
              <input className="login-input mono" placeholder={`At least ${MIN_PASSWORD} characters`} value={newPw} onChange={(e) => setNewPw(e.target.value)} aria-label="New password" />
              <button type="button" className="ghost-button" onClick={() => setNewPw(makePassword())}>Generate</button>
              <button type="button" className="ghost-button" onClick={resetPassword} disabled={busy || !newPw}>Set</button>
            </div>
          </div>
          <div>
            <h3>Delete user</h3>
            {!confirmDelete ? (
              <button type="button" className="danger-button" onClick={() => setConfirmDelete(true)}>Delete {v.full_name || 'user'}…</button>
            ) : (
              <div className="input-row">
                <span className="small">They won't be able to sign in any more. This can't be undone.</span>
                <button type="button" className="danger-button solid" onClick={remove} disabled={busy}>Yes, delete</button>
                <button type="button" className="ghost-button" onClick={() => setConfirmDelete(false)}>Keep</button>
              </div>
            )}
          </div>
        </div>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------
export default function Users() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [editing, setEditing] = useState(null); // null | 'new' | user
  const [created, setCreated] = useState(null); // { email, password, name } after creating

  useEffect(() => {
    document.title = 'Users · US Pizza Operations';
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await apiGet('/api/admin/users'));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const codeOf = useMemo(() => Object.fromEntries((data?.outlets || []).map((o) => [o.outlet_id, o.code])), [data]);
  const users = (data?.users || []).filter((u) => {
    if (role === 'none' ? u.role || u.is_admin : role && u.role !== role) return false;
    const text = `${u.full_name} ${u.email} ${u.outlet_ids.map((id) => codeOf[id]).join(' ')}`.toLowerCase();
    return text.includes(q.trim().toLowerCase());
  });
  const noRole = (data?.users || []).filter((u) => !u.role && !u.is_admin).length;

  const saved = async (info) => {
    setEditing(null);
    setCreated(info);
    await load();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <section aria-labelledby="users-title">
      <div className="section-head">
        <div>
          <div className="eyebrow">Admin</div>
          <h2 id="users-title">Users</h2>
          <p className="section-sub">Who can sign in to the Operations hub, their role and outlets.</p>
        </div>
        {editing !== 'new' && (
          <button type="button" className="primary-button" onClick={() => { setCreated(null); setEditing('new'); }}>+ Add user</button>
        )}
      </div>

      {error && <div className="login-error" role="alert">Couldn't load users: {error}</div>}
      {created && (
        <div className="form-success created" role="status">
          <strong>{created.name}</strong> can now sign in. Send them:
          <code>{created.email}</code> / <code>{created.password}</code>
          <button type="button" className="link-button" onClick={() => navigator.clipboard?.writeText(`Operations hub: ${window.location.origin}\nEmail: ${created.email}\nPassword: ${created.password}`)}>Copy</button>
          <button type="button" className="link-button" onClick={() => setCreated(null)}>Dismiss</button>
        </div>
      )}

      {editing && data && (
        <UserForm
          key={editing === 'new' ? 'new' : editing.id}
          user={editing === 'new' ? null : editing}
          outlets={data.outlets}
          onSaved={saved}
          onCancel={() => setEditing(null)}
        />
      )}

      <div className="panel">
        <div className="toolbar-row">
          <input className="login-input" type="search" placeholder="Search name, email or outlet code" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users" />
          <select className="login-input" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Filter by role">
            <option value="">All roles</option>
            {Object.keys(ROLE_HELP).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            <option value="none">No role{noRole ? ` (${noRole})` : ''}</option>
          </select>
        </div>
        <p className="muted small">{data ? `${users.length} of ${data.users.length} users` : 'Loading…'}</p>

        <ul className="user-list">
          {users.map((u) => (
            <li key={u.id} className={editing?.id === u.id ? 'is-editing' : ''}>
              <div className="user-main">
                <div className="user-avatar" aria-hidden="true">{(u.full_name || u.email).charAt(0).toUpperCase()}</div>
                <div className="user-text">
                  <strong>{u.full_name || <span className="muted">No name</span>}</strong>
                  <small>{u.email}</small>
                </div>
              </div>
              <div className="user-meta">
                {u.is_admin ? (
                  <span className="role-pill admin">Administrator</span>
                ) : u.role ? (
                  <span className={`role-pill ${u.role}`}>{ROLE_LABELS[u.role]}</span>
                ) : (
                  <span className="role-pill none">No role — can't see anything</span>
                )}
                {u.outlet_ids.length > 0 && (
                  <span className="small muted" title={u.outlet_ids.map((id) => codeOf[id]).join(', ')}>
                    {u.outlet_ids.length <= 4 ? u.outlet_ids.map((id) => codeOf[id]).join(', ') : `${u.outlet_ids.length} outlets`}
                  </span>
                )}
                <span className="small muted">Last sign-in: {when(u.last_sign_in_at)}</span>
              </div>
              {!u.is_admin && (
                <button type="button" className="ghost-button" onClick={() => { setCreated(null); setEditing(u); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                  Edit
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
      <Technicians />
    </section>
  );
}
