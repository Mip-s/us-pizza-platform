import { useEffect, useRef, useState } from 'react';
import { addNote, loadEvents, markFixed, onNewHistory, updateFault } from './data.js';
import { FaultPhotos, PhotoPicker, releasePhotos } from './Photos.jsx';
import { uploadPhotos, MAX_PHOTOS } from './photos.js';
import { STATUS, SOURCE, duration, hoursSince, slaState, when, money, shortName, toLocalInput, fromLocalInput } from './format.js';
import { t } from './i18n.js';

// One open fault: summary line, then (expanded) details, the actions this viewer can take, and the history.
// viewer = { role, techId }
export default function FaultCard({ fault: f, type, outlet, technicians, viewer, now, onChanged }) {
  const [open, setOpen] = useState(false);
  const sla = slaState(f, type?.sla_hours, now);
  const st = STATUS[f.status] || { label: f.status, cls: '' };
  const isMine = viewer.role === 'technician' && f.technician_id && f.technician_id === viewer.techId;
  const where = outlet ? `${outlet.code} ${shortName(outlet.name)}` : `${f.outlet_code || ''} ${shortName(f.outlet_name)}`;

  return (
    <li className={`fault ${f.urgency === 'urgent' ? 'fault-urgent' : ''} sla-${sla.cls} ${f.status === 'fixed' ? 'fault-fixed' : ''}`}>
      <button type="button" className="fault-summary" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <div className="fault-top">
          {f.urgency === 'urgent' ? (
            <span className="pill pill-red"><span className="pill-icon" aria-hidden="true">!</span>{t('Urgent')}</span>
          ) : (
            <span className="pill pill-grey"><span className="pill-icon" aria-hidden="true">–</span>{t('Normal')}</span>
          )}
          <span className={`status ${st.cls}`}>{t(st.label)}</span>
          <span className={`sla sla-text-${sla.cls}`}>{sla.text}</span>
          {f.reopened_count > 0 && <span className="tag-reopened">{t('Reopened')}{f.reopened_count > 1 ? ` ×${f.reopened_count}` : ''}</span>}
          <span className="fault-no muted small">#{f.fault_no}</span>
        </div>
        <div className="fault-title">
          <strong>{f.asset_label || f.asset_type_label}</strong>
          <span className="muted"> · {where}</span>
        </div>
        <div className="fault-desc">{f.description}</div>
        <div className="muted small">
          {t('Reported {d} ago', { d: duration(hoursSince(f.reported_at, now)) })}
          {f.technician_name && !isMine && <> · {t('Technician')}: <strong>{f.technician_name}</strong></>}
          {f.eta_at && f.status === 'assigned' && <> · {t('ETA')} {when(f.eta_at)}</>}
        </div>
        <span className="chevron" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>

      {open && (
        <div className="fault-body">
          <dl className="facts">
            <div><dt>{t('Equipment')}</dt><dd>{f.asset_label ? `${f.asset_label} (${f.asset_type_label})` : f.asset_type_label}</dd></div>
            <div><dt>{t('Outlet')}</dt><dd>{where}{f.region ? ` · ${f.region}` : ''}</dd></div>
            <div><dt>{t('Reported')}</dt><dd>{when(f.reported_at)}{f.reporter_name ? ` ${t('by {name}', { name: f.reporter_name })}` : ''} · {t('via {source}', { source: SOURCE[f.source] ? t(SOURCE[f.source]) : f.source })}</dd></div>
            {f.sla_due_at && <div><dt>{t('Fix by')}</dt><dd>{when(f.sla_due_at)}{type?.sla_hours ? ` (${t('{n} h target', { n: type.sla_hours })})` : ''}</dd></div>}
            {f.technician_name && (
              <div><dt>{t('Technician')}</dt><dd>{f.technician_name}{f.technician_phone && <> · <a href={`tel:${f.technician_phone}`}>{f.technician_phone}</a></>}</dd></div>
            )}
            {f.eta_at && <div><dt>{t('ETA')}</dt><dd>{when(f.eta_at)}</dd></div>}
            {f.fixed_at && <div><dt>{t('Fixed')}</dt><dd>{when(f.fixed_at)}{f.repair_cost != null ? ` · ${money(f.repair_cost)}` : ''}</dd></div>}
            {f.resolution_notes && <div className="facts-wide"><dt>{t('Work done')}</dt><dd>{f.resolution_notes}</dd></div>}
          </dl>

          {viewer.role === 'operations_team' && <OpsActions fault={f} type={type} technicians={technicians} onChanged={onChanged} />}
          {isMine && <TechnicianActions fault={f} onChanged={onChanged} />}
          {['outlet_manager', 'area_manager'].includes(viewer.role) && <ManagerActions fault={f} role={viewer.role} onChanged={onChanged} />}
          <FaultPhotos faultId={f.id} refreshKey={`${f.status}-${f.reopened_count}`} />
          <Timeline faultId={f.id} />
        </div>
      )}
    </li>
  );
}

// Shared: run a change (optionally writing a note first), then reload
function useRunner(f, onChanged, done) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (patch, note) => {
    setBusy(true);
    setErr('');
    try {
      // change first: if it's refused, no stray "Reopened: …" / "On hold: …" note is left behind
      if (patch) await updateFault(f.id, patch);
      if (note) await addNote(f.id, note);
      done?.();
      await onChanged();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, run };
}

// ---------- operations team: reassign, urgency, cancel (does not do the repair; assignment is automatic) ----------
function OpsActions({ fault: f, type, technicians, onChanged }) {
  const [mode, setMode] = useState(null); // 'assign' | 'fixed' | 'cancel' | 'reopen'
  const { busy, err, run } = useRunner(f, onChanged, () => setMode(null));
  const s = f.status;
  const canAssign = ['reported', 'approved', 'assigned', 'on_hold'].includes(s);
  const toggle = (m) => setMode(mode === m ? null : m);

  return (
    <div className="actions">
      <div className="actions-title">{t('Operations')}</div>
      <div className="buttons">
        {canAssign && (
          <button type="button" className={`btn ${f.technician_id ? '' : 'btn-primary'}`} disabled={busy} onClick={() => toggle('assign')}>
            {f.technician_id ? t('Change technician') : t('Assign technician')}
          </button>
        )}
        {s === 'fixed' && (
          <>
            <button type="button" className="btn btn-good" disabled={busy} onClick={() => run({ status: 'resolved' })} title={t('Close it without waiting for the outlet')}>
              {t('Close as fixed')}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => toggle('reopen')}>{t('Not fixed — reopen')}</button>
          </>
        )}
        {['assigned', 'in_progress', 'on_hold'].includes(s) && (
          <button type="button" className="btn" disabled={busy} onClick={() => toggle('fixed')} title={t('For technicians without a login: record the repair for them')}>
            {t('Record fix for technician')}
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => run({ urgency: f.urgency === 'urgent' ? 'normal' : 'urgent' })}
          title={f.urgency_source === 'manual' ? t('Urgency was set by hand') : type?.is_urgent ? t('Set automatically from the equipment type (urgent type)') : t('Set automatically from the equipment type')}
        >
          {f.urgency === 'urgent' ? t('Make normal') : t('Make urgent')}
        </button>
        <button type="button" className="btn btn-danger-quiet" disabled={busy} onClick={() => toggle('cancel')}>{t('Cancel fault')}</button>
      </div>

      {mode === 'assign' && <AssignForm fault={f} technicians={technicians} busy={busy} onSubmit={run} />}
      {mode === 'fixed' && <FixForm fault={f} onDone={async () => { setMode(null); await onChanged(); }} />}
      {mode === 'reopen' && (
        <TextForm label={t("What's still wrong?")} placeholder={t('e.g. Still not cooling below 8°C')} submitLabel={t('Reopen')} busy={busy}
          onSubmit={(text) => run({ status: 'assigned' }, `Reopened: ${text}`)} />
      )}
      {mode === 'cancel' && (
        <TextForm label={t('Why cancel?')} placeholder={t('e.g. Duplicate of #12 / fixed by staff')} submitLabel={t('Cancel fault')} busy={busy}
          onSubmit={(text) => run({ status: 'cancelled', cancelled_reason: text })} />
      )}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}

// ---------- technician: their own job ----------
function TechnicianActions({ fault: f, onChanged }) {
  const [mode, setMode] = useState(null); // 'eta' | 'hold' | 'fixed'
  const { busy, err, run } = useRunner(f, onChanged, () => setMode(null));
  const s = f.status;
  const toggle = (m) => setMode(mode === m ? null : m);
  if (!['assigned', 'in_progress', 'on_hold'].includes(s)) {
    return s === 'fixed' ? <p className="muted small actions-note">{t('You marked this fixed. Waiting for the outlet to confirm.')}</p> : null;
  }

  return (
    <div className="actions">
      <div className="actions-title">{t('Your job')}</div>
      <div className="buttons">
        {(s === 'assigned' || s === 'on_hold') && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run({ status: 'in_progress' })}>
            {s === 'on_hold' ? t('Back on it') : t("I've arrived")}
          </button>
        )}
        {s === 'assigned' && (
          <button type="button" className="btn" disabled={busy} onClick={() => toggle('eta')}>{f.eta_at ? t('Change ETA') : t('Set ETA')}</button>
        )}
        <button type="button" className="btn btn-good" disabled={busy} onClick={() => toggle('fixed')}>{t('Mark fixed')}</button>
        {s !== 'on_hold' && (
          <button type="button" className="btn" disabled={busy} onClick={() => toggle('hold')}>{t('On hold')}</button>
        )}
      </div>
      {mode === 'eta' && <EtaForm fault={f} busy={busy} onSubmit={(eta) => run({ eta_at: eta })} />}
      {mode === 'hold' && (
        <TextForm label={t('Why on hold?')} placeholder={t('e.g. Waiting for spare part, ETA Friday')} submitLabel={t('Put on hold')} busy={busy}
          onSubmit={(text) => run({ status: 'on_hold' }, `On hold: ${text}`)} />
      )}
      {mode === 'fixed' && <FixForm fault={f} onDone={async () => { setMode(null); await onChanged(); }} />}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}

// ---------- outlet / area manager: confirm the fix (the only human step) ----------
function ManagerActions({ fault: f, role, onChanged }) {
  const [reopening, setReopening] = useState(false);
  const { busy, err, run } = useRunner(f, onChanged, () => setReopening(false));
  if (f.status !== 'fixed') return null;

  return (
    <div className={`actions ${f.status === 'fixed' ? 'actions-confirm' : ''}`}>
      {f.status === 'fixed' && (
        <>
          <div className="actions-title">{t('Is it really fixed?')}</div>
          <div className="buttons">
            <button type="button" className="btn btn-good" disabled={busy} onClick={() => run({ status: 'resolved' })}>{t('Yes, confirm fixed')}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => setReopening((v) => !v)}>{t('No, still broken')}</button>
          </div>
          {reopening && (
            <TextForm label={t("What's still wrong?")} placeholder={t('e.g. Still not cooling below 8°C')} submitLabel={t('Send back to technician')} busy={busy}
              onSubmit={(text) => run({ status: 'assigned' }, `Reopened: ${text}`)} />
          )}
        </>
      )}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}

// ---------- small forms ----------
function AssignForm({ fault: f, technicians, busy, onSubmit }) {
  // Best matches first: available, knows this equipment, covers this region
  const score = (x) =>
    (x.is_available ? 4 : 0) + (x.specialties?.includes(f.asset_type) ? 2 : 0) + (f.region && x.regions?.includes(f.region) ? 1 : 0);
  const list = technicians.filter((x) => x.is_active).sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  const [techId, setTechId] = useState(f.technician_id || list[0]?.id || '');
  const [eta, setEta] = useState(f.eta_at ? toLocalInput(f.eta_at) : '');

  if (!list.length) return <p className="muted small">{t('No technicians yet — ask the admin to add them.')}</p>;
  const submit = (e) => {
    e.preventDefault();
    const patch = { technician_id: techId, eta_at: fromLocalInput(eta) };
    if (['reported', 'approved', 'on_hold'].includes(f.status)) patch.status = 'assigned';
    onSubmit(patch);
  };
  return (
    <form className="inline-form" onSubmit={submit}>
      <label className="field">
        <span>{t('Technician')}</span>
        <select value={techId} onChange={(e) => setTechId(e.target.value)} required>
          {list.map((x) => {
            const tags = [
              !x.is_available && t('off duty'),
              x.specialties?.includes(f.asset_type) && t('knows this'),
              f.region && x.regions?.includes(f.region) && f.region,
            ].filter(Boolean);
            return (
              <option key={x.id} value={x.id}>{x.name}{x.company ? ` (${x.company})` : ''}{tags.length ? ` — ${tags.join(', ')}` : ''}</option>
            );
          })}
        </select>
      </label>
      <label className="field">
        <span>{t('Arriving (optional)')}</span>
        <input type="datetime-local" value={eta} onChange={(e) => setEta(e.target.value)} />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy || !techId}>{t('Assign')}</button>
    </form>
  );
}

function EtaForm({ fault: f, busy, onSubmit }) {
  const [eta, setEta] = useState(toLocalInput(f.eta_at || new Date(Date.now() + 60 * 60 * 1000).toISOString()));
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); if (eta) onSubmit(fromLocalInput(eta)); }}>
      <label className="field">
        <span>{t("I'll arrive at")}</span>
        <input type="datetime-local" value={eta} onChange={(e) => setEta(e.target.value)} required />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy || !eta}>{t('Save ETA')}</button>
    </form>
  );
}

// Mark fixed: what was done, optional cost, optional photos of the repair
function FixForm({ fault: f, onDone }) {
  const [text, setText] = useState('');
  const [cost, setCost] = useState('');
  const [photos, setPhotos] = useState([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [err, setErr] = useState('');
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => () => releasePhotos(photosRef.current), []);

  const submit = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setErr('');
    try {
      const keys = await uploadPhotos(photos.map((p) => p.blob), (i, n) => setProgress(t('Uploading photo {i} of {n}…', { i, n })));
      setProgress('');
      await markFixed(f.id, { notes: text.trim(), cost: cost === '' ? null : Number(cost), photos: keys });
      await onDone();
    } catch (e2) {
      setErr(t(e2.message));
      setBusy(false);
      setProgress('');
    }
  };

  return (
    <form className="inline-form" onSubmit={submit}>
      <label className="field field-wide">
        <span>{t('What was done?')}</span>
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('e.g. Replaced compressor relay, fridge back to 3°C')} maxLength={1000} required />
      </label>
      <label className="field">
        <span>{t('Repair cost (RM, optional)')}</span>
        <input type="number" min="0" step="0.01" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
      </label>
      <PhotoPicker
        label={t('Photos of the repair')}
        hint={t('Optional, up to {n}.', { n: MAX_PHOTOS })}
        value={photos}
        onChange={setPhotos}
        disabled={busy}
      />
      <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>{busy ? progress || t('Sending…') : t('Mark fixed')}</button>
      <p className="muted small field-wide form-hint">{t("The outlet confirms it's working before the fault closes.")}</p>
      {err && <div className="error small field-wide">{err}</div>}
    </form>
  );
}

function TextForm({ label, placeholder, withCost, submitLabel, hint, busy, onSubmit }) {
  const [text, setText] = useState('');
  const [cost, setCost] = useState('');
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSubmit(text.trim(), cost === '' ? null : Number(cost));
      }}
    >
      <label className="field field-wide">
        <span>{label}</span>
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} maxLength={1000} required />
      </label>
      {withCost && (
        <label className="field">
          <span>{t('Repair cost (RM, optional)')}</span>
          <input type="number" min="0" step="0.01" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
        </label>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>{submitLabel}</button>
      {hint && <p className="muted small field-wide form-hint">{hint}</p>}
    </form>
  );
}

// ---------- timeline (fault_events) + add a note ----------
const EVENT_TEXT = {
  reported: () => t('Reported'),
  status_changed: (e) =>
    e.from_status === 'fixed' && e.to_status === 'assigned' ? t('Reopened — not fixed') :
    e.from_status === 'fixed' && e.to_status === 'resolved' ? (e.actor_name === 'Auto-close' ? t('Closed automatically: not confirmed in 3 days') : t('Fix confirmed')) :
    (STATUS[e.to_status] && t(STATUS[e.to_status].label).split(' · ')[0]) || e.to_status,
  urgency_changed: (e) => t('Urgency changed to {to}', { to: e.data?.to === 'urgent' ? t('Urgent') : e.data?.to === 'normal' ? t('Normal') : e.data?.to }),
  assigned: (e) =>
    e.data?.eta_only ? `${t('ETA')} ${when(e.data.eta)}` :
    e.data?.to ? `${t('Assigned to {name}', { name: e.data.technician || t('technician') })}${e.data.auto ? ` · ${t('automatic')}` : ''}${e.data.eta ? ` · ${t('ETA')} ${when(e.data.eta)}` : ''}` : t('Technician removed'),
  note: () => t('Note'),
  escalated: (e) => (e.data?.to ? t('Escalated to {to}', { to: e.data.to }) : t('Escalated')),
  // the chaser (worker/chase.js): technician pushes and the Central Kitchen notice
  notified: (e) => {
    const d = e.data || {};
    const miss = d.error ? ` · ${t(d.error)}` : d.reached === 0 ? ` · ${t('no phone with alerts on')}` : '';
    if (d.to === 'technician') {
      const what =
        d.kind === 'assigned' || d.kind === 'job' ? t('Technician alerted') :
        d.kind === 'reopened' ? t('Technician told: reopened') :
        d.kind === 'overdue' ? t('Technician reminded — past the fix-by time') :
        d.kind === 'not_arrived_late' ? t('Technician reminded — not arrived, past the fix-by time') :
        d.kind === 'hold' ? t('Technician reminded — still on hold') :
        t('Technician reminded — not arrived yet');
      return `${what}${d.technician ? ` (${d.technician})` : ''}${miss}`;
    }
    if (d.to === 'operations') {
      const what =
        d.kind === 'queue_waiting' ? t('Operations told: waiting over 24 hours') :
        d.kind === 'stale_urgent' ? t('Operations told: still open after 3 days') :
        d.kind === 'on_hold' ? t('Operations told: on hold over 4 hours') :
        t('Operations told: no technician available');
      return `${what}${miss}`;
    }
    if (d.to === 'central_kitchen') return `${d.kind === 'back_working' ? t('Central Kitchen told: back working') : t('Central Kitchen told: stock at risk')}${miss}`;
    if (d.to === 'outlet') return `${t('Outlet asked to confirm the fix')}${miss}`;
    return d.to ? t('Notified {to}', { to: d.to }) : t('Notified');
  },
  cost_updated: (e) => t('Repair cost {cost}', { cost: money(e.data?.to) }),
  photo: (e) =>
    `${e.data?.kind === 'after' ? t('Photo of the repair added') : t('Photo of the problem added')}${e.data?.count > 1 ? ` ×${e.data.count}` : ''}`,
};

export function Timeline({ faultId, readOnly = false }) {
  const [events, setEvents] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const [fresh, setFresh] = useState(() => new Set()); // ids that just arrived live (briefly highlighted)
  const load = () => loadEvents(faultId).then(setEvents).catch((e) => setErr(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [faultId]);

  // New entries by anyone (notes, stage changes, ETA…) appear straight away
  useEffect(
    () =>
      onNewHistory(faultId, (ev) => {
        setEvents((list) => (list && !list.some((x) => x.id === ev.id) ? [...list, ev].sort((a, b) => a.id - b.id) : list));
        setFresh((s) => new Set(s).add(ev.id));
        setTimeout(() => setFresh((s) => { const n = new Set(s); n.delete(ev.id); return n; }), 4000);
      }),
    [faultId]
  );

  const send = async (e) => {
    e.preventDefault();
    if (!note.trim()) return;
    setBusy(true);
    setErr('');
    try {
      await addNote(faultId, note.trim());
      setNote('');
      await load(); // the live feed would add it too; this makes it instant even if live is reconnecting
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="timeline-wrap">
      <h3>{t('History')}</h3>
      {!events ? (
        <p className="muted small">{t('Loading…')}</p>
      ) : (
        <ol className="timeline">
          {events.map((e) => (
            <li key={e.id} className={`ev ev-${e.event_type} ${fresh.has(e.id) ? 'ev-fresh' : ''}`}>
              <div className="ev-head">
                <strong>{(EVENT_TEXT[e.event_type] || (() => e.event_type))(e)}</strong>
                <span className="muted small">{when(e.created_at)}{e.actor_name ? ` · ${e.actor_name}` : e.actor_id ? '' : ` · ${t('system')}`}</span>
              </div>
              {e.note && <div className="ev-note">{e.note}</div>}
            </li>
          ))}
        </ol>
      )}
      {!readOnly && <form className="note-form" onSubmit={send}>
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('Add a note (seen by the outlet, technician and operations)')} aria-label={t('Add a note')} maxLength={1000} />
        <button type="submit" className="btn" disabled={busy || !note.trim()}>{busy ? t('Adding…') : t('Add note')}</button>
      </form>}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}
