import { useEffect, useState } from 'react';
import { addNote, loadEvents, onNewHistory, updateFault } from './data.js';
import { STATUS, SOURCE, duration, hoursSince, slaState, when, money, shortName, toLocalInput, fromLocalInput } from './format.js';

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
            <span className="pill pill-red"><span className="pill-icon" aria-hidden="true">!</span>Urgent</span>
          ) : (
            <span className="pill pill-grey"><span className="pill-icon" aria-hidden="true">–</span>Normal</span>
          )}
          <span className={`status ${st.cls}`}>{st.label}</span>
          <span className={`sla sla-text-${sla.cls}`}>{sla.text}</span>
          {f.reopened_count > 0 && <span className="tag-reopened">Reopened{f.reopened_count > 1 ? ` ×${f.reopened_count}` : ''}</span>}
          <span className="fault-no muted small">#{f.fault_no}</span>
        </div>
        <div className="fault-title">
          <strong>{f.asset_label || f.asset_type_label}</strong>
          <span className="muted"> · {where}</span>
        </div>
        <div className="fault-desc">{f.description}</div>
        <div className="muted small">
          Reported {duration(hoursSince(f.reported_at, now))} ago
          {f.technician_name && !isMine && <> · Technician: <strong>{f.technician_name}</strong></>}
          {f.eta_at && f.status === 'assigned' && <> · ETA {when(f.eta_at)}</>}
        </div>
        <span className="chevron" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>

      {open && (
        <div className="fault-body">
          <dl className="facts">
            <div><dt>Equipment</dt><dd>{f.asset_label ? `${f.asset_label} (${f.asset_type_label})` : f.asset_type_label}</dd></div>
            <div><dt>Outlet</dt><dd>{where}{f.region ? ` · ${f.region}` : ''}</dd></div>
            <div><dt>Reported</dt><dd>{when(f.reported_at)}{f.reporter_name ? ` by ${f.reporter_name}` : ''} · via {SOURCE[f.source] || f.source}</dd></div>
            <div><dt>Fix by</dt><dd>{when(f.sla_due_at)}{type ? ` (${type.sla_hours} h target)` : ''}</dd></div>
            {f.technician_name && (
              <div><dt>Technician</dt><dd>{f.technician_name}{f.technician_phone && <> · <a href={`tel:${f.technician_phone}`}>{f.technician_phone}</a></>}</dd></div>
            )}
            {f.eta_at && <div><dt>ETA</dt><dd>{when(f.eta_at)}</dd></div>}
            {f.fixed_at && <div><dt>Fixed</dt><dd>{when(f.fixed_at)}{f.repair_cost != null ? ` · ${money(f.repair_cost)}` : ''}</dd></div>}
            {f.resolution_notes && <div className="facts-wide"><dt>Work done</dt><dd>{f.resolution_notes}</dd></div>}
          </dl>

          {viewer.role === 'operations_team' && <OpsActions fault={f} type={type} technicians={technicians} onChanged={onChanged} />}
          {isMine && <TechnicianActions fault={f} onChanged={onChanged} />}
          {['outlet_manager', 'area_manager'].includes(viewer.role) && <ManagerActions fault={f} role={viewer.role} onChanged={onChanged} />}
          <Timeline faultId={f.id} onChanged={onChanged} />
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
      if (note) await addNote(f.id, note);
      if (patch) await updateFault(f.id, patch);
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

// ---------- operations team: approve, assign, urgency, cancel (does not do the repair) ----------
function OpsActions({ fault: f, type, technicians, onChanged }) {
  const [mode, setMode] = useState(null); // 'assign' | 'fixed' | 'cancel' | 'reopen'
  const { busy, err, run } = useRunner(f, onChanged, () => setMode(null));
  const s = f.status;
  const canAssign = ['reported', 'approved', 'assigned', 'on_hold'].includes(s);
  const toggle = (m) => setMode(mode === m ? null : m);

  return (
    <div className="actions">
      <div className="actions-title">Operations</div>
      <div className="buttons">
        {s === 'reported' && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run({ status: 'approved' })}>Approve repair</button>
        )}
        {canAssign && (
          <button type="button" className={`btn ${s === 'approved' ? 'btn-primary' : ''}`} disabled={busy} onClick={() => toggle('assign')}>
            {f.technician_id ? 'Change technician' : s === 'reported' ? 'Approve + assign technician' : 'Assign technician'}
          </button>
        )}
        {s === 'fixed' && (
          <>
            <button type="button" className="btn btn-good" disabled={busy} onClick={() => run({ status: 'resolved' })} title="Close it without waiting for the outlet">
              Close as fixed
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => toggle('reopen')}>Not fixed — reopen</button>
          </>
        )}
        {['assigned', 'in_progress', 'on_hold'].includes(s) && (
          <button type="button" className="btn" disabled={busy} onClick={() => toggle('fixed')} title="For technicians without a login: record the repair for them">
            Record fix for technician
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
        <button type="button" className="btn btn-danger-quiet" disabled={busy} onClick={() => toggle('cancel')}>Cancel fault</button>
      </div>

      {mode === 'assign' && <AssignForm fault={f} technicians={technicians} busy={busy} onSubmit={run} />}
      {mode === 'fixed' && (
        <FixForm busy={busy} onSubmit={(text, cost) => run({ status: 'fixed', resolution_notes: text, repair_cost: cost })} />
      )}
      {mode === 'reopen' && (
        <TextForm label="What's still wrong?" placeholder="e.g. Still not cooling below 8°C" submitLabel="Reopen" busy={busy}
          onSubmit={(text) => run({ status: 'assigned' }, `Reopened: ${text}`)} />
      )}
      {mode === 'cancel' && (
        <TextForm label="Why cancel?" placeholder="e.g. Duplicate of #12 / fixed by staff" submitLabel="Cancel fault" busy={busy}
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
    return s === 'fixed' ? <p className="muted small actions-note">You marked this fixed. Waiting for the outlet to confirm.</p> : null;
  }

  return (
    <div className="actions">
      <div className="actions-title">Your job</div>
      <div className="buttons">
        {(s === 'assigned' || s === 'on_hold') && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run({ status: 'in_progress' })}>
            {s === 'on_hold' ? 'Back on it' : "I've arrived"}
          </button>
        )}
        {s === 'assigned' && (
          <button type="button" className="btn" disabled={busy} onClick={() => toggle('eta')}>{f.eta_at ? 'Change ETA' : 'Set ETA'}</button>
        )}
        <button type="button" className="btn btn-good" disabled={busy} onClick={() => toggle('fixed')}>Mark fixed</button>
        {s !== 'on_hold' && (
          <button type="button" className="btn" disabled={busy} onClick={() => toggle('hold')}>On hold</button>
        )}
      </div>
      {mode === 'eta' && <EtaForm fault={f} busy={busy} onSubmit={(eta) => run({ eta_at: eta })} />}
      {mode === 'hold' && (
        <TextForm label="Why on hold?" placeholder="e.g. Waiting for spare part, ETA Friday" submitLabel="Put on hold" busy={busy}
          onSubmit={(text) => run({ status: 'on_hold' }, `On hold: ${text}`)} />
      )}
      {mode === 'fixed' && (
        <FixForm busy={busy} onSubmit={(text, cost) => run({ status: 'fixed', resolution_notes: text, repair_cost: cost })} />
      )}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}

// ---------- outlet / area manager: confirm the fix, area manager approves normal faults ----------
function ManagerActions({ fault: f, role, onChanged }) {
  const [reopening, setReopening] = useState(false);
  const { busy, err, run } = useRunner(f, onChanged, () => setReopening(false));
  const canApprove = role === 'area_manager' && f.status === 'reported' && f.urgency === 'normal';
  if (f.status !== 'fixed' && !canApprove) return null;

  return (
    <div className={`actions ${f.status === 'fixed' ? 'actions-confirm' : ''}`}>
      {f.status === 'fixed' && (
        <>
          <div className="actions-title">Is it really fixed?</div>
          <div className="buttons">
            <button type="button" className="btn btn-good" disabled={busy} onClick={() => run({ status: 'resolved' })}>Yes, confirm fixed</button>
            <button type="button" className="btn" disabled={busy} onClick={() => setReopening((v) => !v)}>No, still broken</button>
          </div>
          {reopening && (
            <TextForm label="What's still wrong?" placeholder="e.g. Still not cooling below 8°C" submitLabel="Send back to technician" busy={busy}
              onSubmit={(text) => run({ status: 'assigned' }, `Reopened: ${text}`)} />
          )}
        </>
      )}
      {canApprove && (
        <>
          <div className="actions-title">Area manager</div>
          <div className="buttons">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run({ status: 'approved' })}>Approve repair</button>
          </div>
          <p className="muted small">Operations will assign a technician.</p>
        </>
      )}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}

// ---------- small forms ----------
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

function EtaForm({ fault: f, busy, onSubmit }) {
  const [eta, setEta] = useState(toLocalInput(f.eta_at || new Date(Date.now() + 60 * 60 * 1000).toISOString()));
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); if (eta) onSubmit(fromLocalInput(eta)); }}>
      <label className="field">
        <span>I'll arrive at</span>
        <input type="datetime-local" value={eta} onChange={(e) => setEta(e.target.value)} required />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy || !eta}>Save ETA</button>
    </form>
  );
}

function FixForm({ busy, onSubmit }) {
  return (
    <TextForm
      label="What was done?"
      placeholder="e.g. Replaced compressor relay, fridge back to 3°C"
      withCost
      submitLabel="Mark fixed"
      hint="The outlet confirms it's working before the fault closes."
      busy={busy}
      onSubmit={onSubmit}
    />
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
          <span>Repair cost (RM, optional)</span>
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
  reported: () => 'Reported',
  status_changed: (e) =>
    e.from_status === 'fixed' && e.to_status === 'assigned' ? 'Reopened — not fixed' :
    e.from_status === 'fixed' && e.to_status === 'resolved' ? 'Fix confirmed' :
    STATUS[e.to_status]?.label.split(' · ')[0] || e.to_status,
  urgency_changed: (e) => `Urgency changed to ${e.data?.to}`,
  assigned: (e) =>
    e.data?.eta_only ? `ETA ${when(e.data.eta)}` :
    e.data?.to ? `Assigned to ${e.data.technician || 'technician'}${e.data.eta ? ` · ETA ${when(e.data.eta)}` : ''}` : 'Technician removed',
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
      <h3>History</h3>
      {!events ? (
        <p className="muted small">Loading…</p>
      ) : (
        <ol className="timeline">
          {events.map((e) => (
            <li key={e.id} className={`ev ev-${e.event_type} ${fresh.has(e.id) ? 'ev-fresh' : ''}`}>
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
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (seen by the outlet, technician and operations)" aria-label="Add a note" maxLength={1000} />
        <button type="submit" className="btn" disabled={busy || !note.trim()}>{busy ? 'Adding…' : 'Add note'}</button>
      </form>
      {err && <div className="error small">{err}</div>}
    </div>
  );
}
