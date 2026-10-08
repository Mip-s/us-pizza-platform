import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiSend } from '../api.js';

// Admin only (8/10): the Maintenance Tracker technician list. Technicians are assigned to faults automatically;
// operations can only switch them on / off duty. A technician with a login is added under Users (role Technician)
// and appears here too; vendors reached by phone can be added here without a login.

const EMPTY = { name: '', company: '', phone: '', email: '', specialties: [], regions: [], is_active: true };

function Chips({ label, hint, options, value, onChange }) {
  const set = new Set(value);
  const flip = (k) => onChange(set.has(k) ? value.filter((x) => x !== k) : [...value, k]);
  return (
    <fieldset className="tech-chipset">
      <legend className="login-label">{label} <span className="muted">{hint}</span></legend>
      <div className="chips">
        {options.map((o) => (
          <button type="button" key={o.value} className={`chip ${set.has(o.value) ? 'chip-on' : 'chip-off'}`} aria-pressed={set.has(o.value)} onClick={() => flip(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function TechnicianForm({ tech, types, regions, onSaved, onCancel }) {
  const creating = !tech;
  const [v, setV] = useState(() => ({ ...EMPTY, ...(tech || {}), company: tech?.company || '', phone: tech?.phone || '', email: tech?.email || '' }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setV((p) => ({ ...p, [k]: e.target.value }));

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = { name: v.name, company: v.company, phone: v.phone, email: v.email, specialties: v.specialties, regions: v.regions, ...(creating ? {} : { is_active: v.is_active }) };
      if (creating) await apiSend('POST', '/api/admin/technicians', payload);
      else await apiSend('PATCH', `/api/admin/technicians/${tech.id}`, payload);
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <form className="panel user-form" onSubmit={save}>
      <div className="panel-head">
        <div>
          <div className="eyebrow">{creating ? 'New technician' : 'Edit technician'}</div>
          <h2>{creating ? 'Add a technician' : v.name}</h2>
        </div>
        <button type="button" className="ghost-button" onClick={onCancel}>Close</button>
      </div>
      {error && <div className="login-error" role="alert">{error}</div>}
      {creating && (
        <p className="muted small">
          For a technician who signs in to see their jobs, add them under <strong>Users</strong> with the role Technician instead —
          they appear here automatically. Use this form for vendors without a login (operations record the fix for them).
        </p>
      )}
      {tech?.user_id && <p className="muted small">Has a login — the login email and password are managed under Users.</p>}
      <div className="form-grid">
        <div>
          <label className="login-label" htmlFor="t-name">Name</label>
          <input id="t-name" className="login-input" required maxLength={120} value={v.name} onChange={set('name')} />
        </div>
        <div>
          <label className="login-label" htmlFor="t-company">Company <span className="muted">(blank = in-house)</span></label>
          <input id="t-company" className="login-input" maxLength={120} value={v.company} onChange={set('company')} />
        </div>
        <div>
          <label className="login-label" htmlFor="t-phone">Phone</label>
          <input id="t-phone" className="login-input" type="tel" maxLength={40} value={v.phone} onChange={set('phone')} />
        </div>
        <div>
          <label className="login-label" htmlFor="t-email">Email <span className="muted">(optional)</span></label>
          <input id="t-email" className="login-input" type="email" maxLength={120} value={v.email} onChange={set('email')} />
        </div>
      </div>
      <Chips label="Handles" hint="(none = anything; preferred for these)" value={v.specialties}
        options={types.map((t) => ({ value: t.asset_type, label: t.label }))} onChange={(x) => setV((p) => ({ ...p, specialties: x }))} />
      <Chips label="Regions" hint="(none = all regions)" value={v.regions}
        options={regions.map((r) => ({ value: r, label: r }))} onChange={(x) => setV((p) => ({ ...p, regions: x }))} />
      {!creating && (
        <label className="picker-item">
          <input type="checkbox" checked={v.is_active} onChange={(e) => setV((p) => ({ ...p, is_active: e.target.checked }))} />
          Active — untick when they no longer work with us (their open jobs go back to the queue and are re-assigned)
        </label>
      )}
      <div className="form-actions">
        <button type="submit" className="primary-button" disabled={busy || !v.name.trim()}>{busy ? 'Saving…' : creating ? 'Add technician' : 'Save changes'}</button>
        <button type="button" className="ghost-button" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

export default function Technicians() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // null | 'new' | technician

  const load = useCallback(async () => {
    try {
      setData(await apiGet('/api/admin/technicians'));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const label = Object.fromEntries((data?.types || []).map((t) => [t.asset_type, t.label]));
  const saved = async () => { setEditing(null); await load(); };

  return (
    <section aria-labelledby="tech-title" className="tech-admin">
      <div className="section-head">
        <div>
          <div className="eyebrow">Admin · Maintenance Tracker</div>
          <h2 id="tech-title">Technicians</h2>
          <p className="section-sub">Who repairs equipment. Faults are assigned to them automatically; operations can only switch them on or off duty.</p>
        </div>
        {editing !== 'new' && <button type="button" className="primary-button" onClick={() => setEditing('new')}>+ Add technician</button>}
      </div>
      {error && <div className="login-error" role="alert">Couldn't load technicians: {error}</div>}
      {editing && data && (
        <TechnicianForm key={editing === 'new' ? 'new' : editing.id} tech={editing === 'new' ? null : editing}
          types={data.types} regions={data.regions} onSaved={saved} onCancel={() => setEditing(null)} />
      )}
      <div className="panel">
        <p className="muted small">{data ? `${data.technicians.filter((t) => t.is_active).length} active technicians` : 'Loading…'}</p>
        <ul className="user-list">
          {(data?.technicians || []).map((t) => (
            <li key={t.id} className={`${editing?.id === t.id ? 'is-editing' : ''} ${t.is_active ? '' : 'is-inactive'}`}>
              <div className="user-main">
                <div className="user-avatar" aria-hidden="true">{t.name.charAt(0).toUpperCase()}</div>
                <div className="user-text">
                  <strong>{t.name}{t.company ? <span className="muted"> · {t.company}</span> : ''}</strong>
                  <small>{[t.phone, t.email].filter(Boolean).join(' · ') || 'No contact details'}</small>
                </div>
              </div>
              <div className="user-meta">
                <span className={`role-pill ${t.is_active ? 'technician' : 'none'}`}>
                  {!t.is_active ? 'Inactive' : t.is_available ? 'On duty' : 'Off duty'}
                </span>
                <span className="small muted">{t.user_id ? 'Has login' : 'No login'}</span>
                <span className="small muted">{t.specialties?.length ? t.specialties.map((s) => label[s] || s).join(', ') : 'Anything'} · {t.regions?.length ? t.regions.join(', ') : 'All regions'}</span>
                {t.open_jobs > 0 && <span className="small muted">{t.open_jobs} open job{t.open_jobs > 1 ? 's' : ''}</span>}
              </div>
              <button type="button" className="ghost-button" onClick={() => { setEditing(t); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Edit</button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
