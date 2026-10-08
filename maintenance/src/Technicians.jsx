import { useState } from 'react';
import { saveTechnician } from './data.js';
// `t` is a technician row in this file, so the translator is imported as `tr`
import { t as tr } from './i18n.js';

// Operations team: the technician list used when assigning faults.
export default function Technicians({ technicians, types, regions, onChanged }) {
  const [editing, setEditing] = useState(null); // technician row, {} for new, or null
  const [err, setErr] = useState('');

  const toggle = async (t, field) => {
    setErr('');
    try {
      await saveTechnician({ id: t.id, [field]: !t[field] });
      await onChanged();
    } catch (e) {
      setErr(e.message);
    }
  };
  const typeLabel = Object.fromEntries(types.map((t) => [t.asset_type, t.label]));

  return (
    <section className="card">
      <div className="card-head">
        <h2>{tr('Technicians')}</h2>
        <button type="button" className="tool" onClick={() => setEditing({})}>{tr('+ Add technician')}</button>
      </div>
      <p className="muted small tech-help">
        {tr("To give a technician a login: add them here with their email, then create a Technician user with the same email in the hub's User admin. They'll only see the jobs assigned to them.")}
      </p>
      {editing && (
        <TechForm
          initial={editing}
          types={types}
          regions={regions}
          onCancel={() => setEditing(null)}
          onSaved={async () => { setEditing(null); await onChanged(); }}
        />
      )}
      {err && <div className="error small">{err}</div>}
      {technicians.length === 0 ? (
        <p className="muted">{tr('No technicians yet. Add the in-house team and vendors so faults can be assigned.')}</p>
      ) : (
        <div className="table-wrap">
          <table className="grid-table tech-table">
            <thead>
              <tr><th scope="col">{tr('Name')}</th><th scope="col">{tr('Contact')}</th><th scope="col">{tr('Handles')}</th><th scope="col">{tr('Regions')}</th><th scope="col">{tr('On duty')}</th><th scope="col"><span className="sr-only">{tr('Edit')}</span></th></tr>
            </thead>
            <tbody>
              {technicians.map((t) => (
                <tr key={t.id} className={t.is_active ? '' : 'row-off'}>
                  <th scope="row">{t.name}{t.company && <div className="muted small">{t.company}</div>}{!t.is_active && <div className="muted small">{tr('Inactive')}</div>}</th>
                  <td>{t.phone && <a href={`tel:${t.phone}`}>{t.phone}</a>}{t.email && <div className="small">{t.email}</div>}<div className="small">{t.user_id ? <span className="ok-text">{tr('Has login')}</span> : <span className="muted">{tr('No login')}</span>}</div></td>
                  <td className="small">{t.specialties?.length ? t.specialties.map((s) => typeLabel[s] || s).join(', ') : <span className="muted">{tr('Anything')}</span>}</td>
                  <td className="small">{t.regions?.length ? t.regions.join(', ') : <span className="muted">{tr('All')}</span>}</td>
                  <td>
                    <label className="switch">
                      <input type="checkbox" checked={t.is_available} onChange={() => toggle(t, 'is_available')} disabled={!t.is_active} />
                      <span>{t.is_available ? tr('Yes') : tr('Off duty')}</span>
                    </label>
                  </td>
                  <td><button type="button" className="link-btn" onClick={() => setEditing(t)}>{tr('Edit')}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function TechForm({ initial, types, regions, onCancel, onSaved }) {
  const [t, setT] = useState({
    name: '', company: '', phone: '', email: '', specialties: [], regions: [], is_active: true, ...initial,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setT((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const flip = (k, v) => setT((p) => ({ ...p, [k]: p[k].includes(v) ? p[k].filter((x) => x !== v) : [...p[k], v] }));

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const { id, name, company, phone, email, specialties, regions: rg, is_active } = t;
      await saveTechnician({
        ...(id ? { id } : {}),
        name: name.trim(), company: company?.trim() || null, phone: phone?.trim() || null, email: email?.trim() || null,
        specialties, regions: rg, is_active,
      });
      await onSaved();
    } catch (e2) {
      setErr(e2.message);
      setBusy(false);
    }
  };

  return (
    <form className="tech-form" onSubmit={submit}>
      <div className="form-grid">
        <label className="field"><span>{tr('Name')}</span><input value={t.name} onChange={set('name')} required maxLength={120} /></label>
        <label className="field"><span>{tr('Company (blank = in-house)')}</span><input value={t.company || ''} onChange={set('company')} maxLength={120} /></label>
        <label className="field"><span>{tr('Phone')}</span><input type="tel" value={t.phone || ''} onChange={set('phone')} maxLength={40} /></label>
        <label className="field"><span>{tr('Email (= their login email)')}</span><input type="email" value={t.email || ''} onChange={set('email')} maxLength={120} /></label>
      </div>
      <fieldset className="chip-set">
        <legend>{tr('Handles')} <span className="muted small">{tr('(none ticked = anything)')}</span></legend>
        {types.map((ty) => (
          <label key={ty.asset_type} className={`chip-toggle ${t.specialties.includes(ty.asset_type) ? 'on' : ''}`}>
            <input type="checkbox" checked={t.specialties.includes(ty.asset_type)} onChange={() => flip('specialties', ty.asset_type)} />
            {ty.label}
          </label>
        ))}
      </fieldset>
      <fieldset className="chip-set">
        <legend>{tr('Regions')} <span className="muted small">{tr('(none ticked = all)')}</span></legend>
        {regions.map((r) => (
          <label key={r} className={`chip-toggle ${t.regions.includes(r) ? 'on' : ''}`}>
            <input type="checkbox" checked={t.regions.includes(r)} onChange={() => flip('regions', r)} />
            {r}
          </label>
        ))}
      </fieldset>
      {t.id && (
        <label className="check"><input type="checkbox" checked={t.is_active} onChange={set('is_active')} /> {tr('Active (untick if they no longer work with us)')}</label>
      )}
      {err && <div className="error small">{err}</div>}
      <div className="buttons">
        <button type="submit" className="btn btn-primary" disabled={busy || !t.name.trim()}>{busy ? tr('Saving…') : tr('Save technician')}</button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>{tr('Cancel')}</button>
      </div>
    </form>
  );
}
