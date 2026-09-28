import { useMemo, useState } from 'react';
import { reportFault } from './data.js';
import { shortName } from './format.js';

// "Report a fault" form. Outlet managers: their outlet is preselected.
// Picking a registered asset fills in the type; "Something else" lets them pick a type instead.
export default function ReportFault({ data, session, defaultOutlet, onDone, onCancel }) {
  const { outlets, assets, types, profile } = data;
  const [outletId, setOutletId] = useState(defaultOutlet || (outlets.length === 1 ? outlets[0].outlet_id : ''));
  const [assetId, setAssetId] = useState('');
  const [otherType, setOtherType] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const typeOf = useMemo(() => Object.fromEntries(types.map((t) => [t.asset_type, t])), [types]);
  const outletAssets = assets.filter((a) => a.outlet_id === outletId);
  // group the outlet's assets by type, in asset-type order
  const groups = types
    .map((t) => ({ type: t, items: outletAssets.filter((a) => a.asset_type === t.asset_type) }))
    .filter((g) => g.items.length);

  const isOther = assetId === 'other';
  const chosenType = isOther ? typeOf[otherType] : typeOf[outletAssets.find((a) => a.id === assetId)?.asset_type];

  const submit = async (e) => {
    e.preventDefault();
    if (!outletId || !chosenType || !description.trim()) {
      setErr('Choose the outlet and the equipment, and describe the problem.');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const row = await reportFault({
        outlet_id: outletId,
        asset_id: isOther ? null : assetId,
        asset_type: chosenType.asset_type,
        description: description.trim(),
        reported_by: session.user.id,
        reporter_name: profile?.full_name || session.user.email,
        source: profile?.role === 'operations_team' ? 'manual' : 'outlet_form',
      });
      onDone(row.fault_no);
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card report" onSubmit={submit}>
      <div className="card-head">
        <h2>Report a fault</h2>
        <button type="button" className="link-btn" onClick={onCancel}>Close</button>
      </div>

      <div className="form-grid">
        {outlets.length > 1 && (
          <label className="field">
            <span>Outlet</span>
            <select value={outletId} onChange={(e) => { setOutletId(e.target.value); setAssetId(''); }} required>
              <option value="">Choose outlet…</option>
              {outlets.map((o) => (
                <option key={o.outlet_id} value={o.outlet_id}>{o.code} · {shortName(o.name)}</option>
              ))}
            </select>
          </label>
        )}

        <label className="field">
          <span>Equipment</span>
          <select value={assetId} onChange={(e) => setAssetId(e.target.value)} disabled={!outletId} required>
            <option value="">{outletId ? 'Choose equipment…' : 'Choose the outlet first'}</option>
            {groups.map((g) => (
              <optgroup key={g.type.asset_type} label={g.type.label}>
                {g.items.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}{a.brand ? ` · ${a.brand}` : ''}</option>
                ))}
              </optgroup>
            ))}
            <option value="other">Something else (not listed)…</option>
          </select>
        </label>

        {isOther && (
          <label className="field">
            <span>What kind of equipment?</span>
            <select value={otherType} onChange={(e) => setOtherType(e.target.value)} required>
              <option value="">Choose type…</option>
              {['kitchen', 'it', 'facility'].map((cat) => (
                <optgroup key={cat} label={{ kitchen: 'Kitchen', it: 'IT / devices', facility: 'Building' }[cat]}>
                  {types.filter((t) => t.category === cat).map((t) => (
                    <option key={t.asset_type} value={t.asset_type}>{t.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        )}

        <label className="field field-wide">
          <span>What's wrong?</span>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Fridge 1 not cooling since this morning, temperature 12°C"
            maxLength={1000}
            required
          />
        </label>
      </div>

      {chosenType && (
        <p className={`urgency-preview ${chosenType.is_urgent ? 'is-urgent' : ''}`}>
          {chosenType.is_urgent ? (
            <><strong>Urgent</strong> — {chosenType.label.toLowerCase()} faults stop sales. Target: fixed within {chosenType.sla_hours} h.</>
          ) : (
            <>Normal priority. Target: fixed within {chosenType.sla_hours} h.</>
          )}
        </p>
      )}
      {err && <div className="error">{err}</div>}
      <div className="buttons">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Report fault'}</button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}
