import { useEffect, useState } from 'react';
import { addNote, loadEvents, updateFault } from './data.js';
import { STATUS, SOURCE, duration, hoursSince, slaState, when, money, shortName, toLocalInput, fromLocalInput } from './format.js';

// One open fault: summary line, then (expanded) details, timeline and the actions for its stage.
export default function FaultCard({ fault: f, type, outlet, technicians, isOps, now, session, onChanged }) {
  const [open, setOpen] = useState(false);
  const sla = slaState(f, type?.sla_hours, now);
  const st = STATUS[f.status] || { label: f.status, cls: '' };

  return (
    <li className={`fault ${f.urgency === 'urgent' ? 'fault-urgent' : ''} sla-${sla.cls}`}>
      <button type="button" className="fault-summary" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <div className="fault-top">
          {f.urgency === 'urgent' ? (
            <span className="pill pill-red"><span className="pill-icon" aria-hidden="true">!</span>Urgent</span>
          ) : (
            <span className="pill pill-grey"><span className="pill-icon" aria-hidden="true">–</span>Normal</span>
          )}
          <span className={`status ${st.cls}`}>{st.label}</span>
          <span className={`sla sla-text-${sla.cls}`}>{sla.text}</span>
          <span className="fault-no muted small">#{f.fault_no}</span>
        </div>
        <div className="fault-title">
          <strong>{f.asset_label || f.asset_type_label}</strong>
          <span className="muted"> · {outlet ? `${outlet.code} ${shortName(outlet.name)}` : f.outlet_name}</span>
        </div>
        <div className="fault-desc">{f.description}</div>
        <div className="muted small">
          Reported {duration(hoursSince(f.reported_at, now))} ago
          {f.technician_name && <> · Technician: <strong>{f.technician_name}</strong>{f.eta_at && <> · ETA {when(f.eta_at)}</>}</>}
        </div>
        <span className="chevron" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>

      {open && (
        <div className="fault-body">
          <dl className="facts">
            <div><dt>Equipment</dt><dd>{f.asset_label ? `${f.asset_label} (${f.asset_type_label})` : f.asset_type_label}</dd></div>
            <div><dt>Reported</dt><dd>{when(f.reported_at)} · via {SOURCE[f.source] || f.source}</dd></div>
            <div><dt>Fix by</dt><dd>{when(f.sla_due_at)}{type ? ` (${type.sla_hours} h target)` : ''}</dd></div>
            {f.technician_name && (
              <div><dt>Technician</dt><dd>{f.technician_name}{f.technician_phone && <> · <a href={`tel:${f.technician_phone}`}>{f.technician_phone}</a></>}</dd></div>
            )}
            {f.region && <div><dt>Region</dt><dd>{f.region}</dd></div>}
          </dl>

          {isOps && <OpsActions fault={f} type={type} technicians={technicians} onChanged={onChanged} />}
          <Timeline faultId={f.id} session={session} onChanged={onChanged} />
        </div>
      )}
    </li>
  );
}

// ---------- operations team: move the fault along ----------
function OpsActions({ fault: f, type, technicians, onChanged }) {
  const [mode, setMode] = useState(null); // 'assign' | 'resolve' | 'cancel' | 'hold'
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const run = async (patch, note) => {
    setBusy(true);
    setErr('');
    try {
      if (note) await addNote(f.id, note);
      await updateFault(f.id, patch);
      setMode(null);
      await onChanged();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const s = f.status;
  const canAssign = ['reported', 'approved', 'assigned', 'on_hold'].includes(s);
  return (
    <div className="actions">
      <div className="buttons">
        {s === 'reported' && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run({ status: 'approved' })}>
            Approve repair
          </button>
        )}
        {canAssign && (
          <button type="button" className={`btn ${s === 'approved' ? 'btn-primary' : ''}`} disabled={busy} onClick={() => setMode(mode === 'assign' ? null : 'assign')}>
            {f.technician_id ? 'Change technician' : s === 'reported' ? 'Approve + assign technician' : 'Assign technician'}
          </button>
        )}
        {(s === 'assigned' || s === 'on_hold') && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run({ status: 'in_progress' })}>
            Technician arrived
          </button>
        )}
        {['approved', 'assigned', 'in_progress', 'on_hold'].includes(s) && (
          <button type="button" className="btn btn-good" disabled={busy} onClick={() => setMode(mode === 'resolve' ? null : 'resolve')}>
            Mark fixed
          </button>
        )}
        {['assigned', 'in_progress'].includes(s) && (
          <button type="button" className="btn" disabled={busy} onClick={() => setMode(mode === 'hold' ? null : 'hold')}>
            On hold
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => run({ urgency: f.urgency === 'urgent' ? 'normal' : 'urgent' })}
          title={f.urgency_source === 'manual' ? 'Urgency was set by hand' : `Set automatically from the equipment type${type?.is_urgent ? ' (urgent type)' : ''}`}
        >
          {f.urgency === 'urgent' ? 'Make normal' : 'Make urgent'}
        </button>
        <button type="button" className="btn btn-danger-quiet" disabled={busy} onClick={() => setMode(mode === 'cancel' ? null : 'cancel')}>
          Cancel fault
        </button>
      </div>

      {mode === 'assign' && <AssignForm fault={f} technicians={technicians} busy={busy} onSubmit={run} />}
      {mode === 'resolve' && (
        <TextForm
          label="What was done?"
          placeholder="e.g. Replaced compressor relay, fridge back to 3°C"
          withCost
          submitLabel="Mark fixed"
          busy={busy}
          onSubmit={(text, cost) => run({ status: 'resolved', resolution_notes: text, repair_cost: cost })}
        />
      )}
      {mode === 'hold' && (
        <TextForm label="Why on hold?" placeholder="e.g. Waiting for spare part, ETA Friday" submitLabel="Put on hold" busy={busy}
          onSubmit={(text) => run({ status: 'on_hold' }, `On hold: ${text}`)} />
      )}
      {mode === 'cancel' && (
        <TextForm label="Why cancel?" placeholder="e.g. Duplicate of #12 / fixed by staff" submitLabel="Cancel fault" busy={busy}
          onSubmit={(text) => run({ status: 'cancelled', cancelled_reason: text })} />
      )}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}

function AssignForm({ fault: f, technicians, busy, onSubmit }) {
  // Best matches first: available, knows this equipment, covers this region
  const score = (t) =>
    (t.is_available ? 4 : 0) + (t.specialties?.includes(f.asset_type) ? 2 : 0) + (f.region && t.regions?.includes(f.region) ? 1 : 0);
  const list = technicians.filter((t) => t.is_active).sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  const [techId, setTechId] = useState(f.technician_id || list[0]?.id || '');
  const [eta, setEta] = useState(f.eta_at ? toLocalInput(f.eta_at) : '');

  if (!list.length) return <p className="muted small">No technicians yet — add them under Technicians below.</p>;
  const submit = (e) => {
    e.preventDefault();
    const patch = { technician_id: techId, eta_at: fromLocalInput(eta) };
    if (['reported', 'approved', 'on_hold'].includes(f.status)) patch.status = 'assigned';
    if (!f.approved_at) patch.approved_at = new Date().toISOString(); // assigning = the OK to dispatch
    onSubmit(patch);
  };
  return (
    <form className="inline-form" onSubmit={submit}>
      <label className="field">
        <span>Technician</span>
        <select value={techId} onChange={(e) => setTechId(e.target.value)} required>
          {list.map((t) => {
            const tags = [
              !t.is_available && 'busy',
              t.specialties?.includes(f.asset_type) && 'knows this',
              f.region && t.regions?.includes(f.region) && f.region,
            ].filter(Boolean);
            return (
              <option key={t.id} value={t.id}>{t.name}{t.company ? ` (${t.company})` : ''}{tags.length ? ` — ${tags.join(', ')}` : ''}</option>
            );
          })}
        </select>
      </label>
      <label className="field">
        <span>Arriving (optional)</span>
        <input type="datetime-local" value={eta} onChange={(e) => setEta(e.target.value)} />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy || !techId}>Assign</button>
    </form>
  );
}

function TextForm({ label, placeholder, withCost, submitLabel, busy, onSubmit }) {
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
          <span>Repair cost (RM, optional)</span>
          <input type="number" min="0" step="0.01" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
        </label>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>{submitLabel}</button>
    </form>
  );
}

// ---------- timeline (fault_events) + add a note ----------
const EVENT_TEXT = {
  reported: () => 'Reported',
  status_changed: (e) => STATUS[e.to_status]?.label || e.to_status,
  urgency_changed: (e) => `Urgency changed to ${e.data?.to}`,
  assigned: (e) => (e.data?.to ? `Assigned to ${e.data.technician || 'technician'}${e.data.eta ? ` · ETA ${when(e.data.eta)}` : ''}` : 'Technician removed'),
  note: () => 'Note',
  escalated: (e) => `Escalated${e.data?.to ? ` to ${e.data.to}` : ''}`,
  notified: (e) => `Notified ${e.data?.to || ''}`.trim(),
  cost_updated: (e) => `Repair cost ${money(e.data?.to)}`,
};

export function Timeline({ faultId, onChanged }) {
  const [events, setEvents] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = () => loadEvents(faultId).then(setEvents).catch((e) => setErr(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [faultId]);

  const send = async (e) => {
    e.preventDefault();
    if (!note.trim()) return;
    setBusy(true);
    setErr('');
    try {
      await addNote(faultId, note.trim());
      setNote('');
      await load();
      onChanged?.();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="timeline-wrap">
      <h3>History</h3>
      {!events ? (
        <p className="muted small">Loading…</p>
      ) : (
        <ol className="timeline">
          {events.map((e) => (
            <li key={e.id} className={`ev ev-${e.event_type}`}>
              <div className="ev-head">
                <strong>{(EVENT_TEXT[e.event_type] || (() => e.event_type))(e)}</strong>
                <span className="muted small">{when(e.created_at)}{e.actor_name ? ` · ${e.actor_name}` : e.actor_id ? '' : ' · system'}</span>
              </div>
              {e.note && <div className="ev-note">{e.note}</div>}
            </li>
          ))}
        </ol>
      )}
      <form className="note-form" onSubmit={send}>
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (visible to the outlet and operations)" aria-label="Add a note" maxLength={1000} />
        <button type="submit" className="btn" disabled={busy || !note.trim()}>{busy ? 'Adding…' : 'Add note'}</button>
      </form>
      {err && <div className="error small">{err}</div>}
    </div>
  );
}
