import { useState } from 'react';
import { saveTechnician } from './data.js';
// `t` is a technician row in this file, so the translator is imported as `tr`
import { t as tr } from './i18n.js';

// Operations team: the technician list (read-only). Technicians are added / edited by the admin in the hub's
// User admin (8/10); operations can only switch someone on or off duty for the day.
export default function Technicians({ technicians, types, open = [], onChanged }) {
  const [err, setErr] = useState('');
  const typeLabel = Object.fromEntries(types.map((x) => [x.asset_type, x.label]));
  const jobs = {};
  for (const f of open) if (f.technician_id && ['assigned', 'in_progress', 'on_hold'].includes(f.status)) jobs[f.technician_id] = (jobs[f.technician_id] || 0) + 1;

  const toggle = async (t) => {
    setErr('');
    try {
      await saveTechnician({ id: t.id, is_available: !t.is_available });
      await onChanged();
    } catch (e) {
      setErr(e.message);
    }
  };
  const active = technicians.filter((t) => t.is_active);

  return (
    <section className="card">
      <div className="card-head">
        <h2>{tr('Technicians')}</h2>
      </div>
      <p className="muted small tech-help">
        {tr('Technicians are added and edited by the admin (hub → Users → Technicians). Here you can switch someone on or off duty: off duty = no new jobs, and their urgent jobs not started yet go to another technician.')}
      </p>
      {err && <div className="error small">{err}</div>}
      {active.length === 0 ? (
        <p className="muted">{tr('No technicians yet — ask the admin to add them.')}</p>
      ) : (
        <div className="table-wrap">
          <table className="grid-table tech-table">
            <thead>
              <tr><th scope="col">{tr('Name')}</th><th scope="col">{tr('Contact')}</th><th scope="col">{tr('Handles')}</th><th scope="col">{tr('Regions')}</th><th scope="col">{tr('Open jobs')}</th><th scope="col">{tr('On duty')}</th></tr>
            </thead>
            <tbody>
              {active.map((t) => (
                <tr key={t.id}>
                  <th scope="row">{t.name}{t.company && <div className="muted small">{t.company}</div>}</th>
                  <td>{t.phone && <a href={`tel:${t.phone}`}>{t.phone}</a>}<div className="small">{t.user_id ? <span className="ok-text">{tr('Has login')}</span> : <span className="muted">{tr('No login')}</span>}</div></td>
                  <td className="small">{t.specialties?.length ? t.specialties.map((s) => typeLabel[s] || s).join(', ') : <span className="muted">{tr('Anything')}</span>}</td>
                  <td className="small">{t.regions?.length ? t.regions.join(', ') : <span className="muted">{tr('All')}</span>}</td>
                  <td>{jobs[t.id] || 0}</td>
                  <td>
                    <label className="switch">
                      <input type="checkbox" checked={t.is_available} onChange={() => toggle(t)} />
                      <span>{t.is_available ? tr('Yes') : tr('Off duty')}</span>
                    </label>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
