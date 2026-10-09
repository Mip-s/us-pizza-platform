import { useEffect, useMemo, useRef, useState } from 'react';
import { reportFault } from './data.js';
import { PhotoPicker, releasePhotos } from './Photos.jsx';
import { uploadPhotos, MAX_PHOTOS } from './photos.js';
import { shortName } from './format.js';
import { t } from './i18n.js';

// "Report a fault" form. Outlet managers: their outlet is preselected.
// Picking a registered asset fills in the type; "Something else" lets them pick a type instead.
// At least one photo of the problem is required (9/10) — also enforced by the database.
export default function ReportFault({ data, session, defaultOutlet, onDone, onCancel }) {
  const { outlets, assets, types, open = [] } = data;
  const [outletId, setOutletId] = useState(defaultOutlet || (outlets.length === 1 ? outlets[0].outlet_id : ''));
  const [assetId, setAssetId] = useState('');
  const [otherType, setOtherType] = useState('');
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [err, setErr] = useState('');
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => () => releasePhotos(photosRef.current), []);

  const typeOf = useMemo(() => Object.fromEntries(types.map((t) => [t.asset_type, t])), [types]);
  const outletAssets = assets.filter((a) => a.outlet_id === outletId);
  // group the outlet's assets by type, in asset-type order
  const groups = types
    .map((t) => ({ type: t, items: outletAssets.filter((a) => a.asset_type === t.asset_type) }))
    .filter((g) => g.items.length);

  const isOther = assetId === 'other';
  const chosenType = isOther ? typeOf[otherType] : typeOf[outletAssets.find((a) => a.id === assetId)?.asset_type];
  // already reported and still open? (avoids two technicians for one broken fridge)
  const already = open.filter((x) => x.outlet_id === outletId && (isOther ? !x.asset_id && x.asset_type === otherType : assetId && x.asset_id === assetId));

  const submit = async (e) => {
    e.preventDefault();
    if (!outletId || !chosenType || !description.trim()) {
      setErr(t('Choose the outlet and the equipment, and describe the problem.'));
      return;
    }
    if (!photos.length) {
      setErr(t('Add at least one photo of the problem.'));
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const keys = await uploadPhotos(photos.map((p) => p.blob), (i, n) => setProgress(t('Uploading photo {i} of {n}…', { i, n })));
      setProgress('');
      // everything else (reporter, urgency, fix-by time, technician) is set by the database
      const faultNo = await reportFault({
        outlet_id: outletId,
        asset_id: isOther ? null : assetId,
        asset_type: chosenType.asset_type,
        description: description.trim(),
        photos: keys,
      });
      onDone(faultNo);
    } catch (e2) {
      setErr(t(e2.message));
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  return (
    <form className="card report" onSubmit={submit}>
      <div className="card-head">
        <h2>{t('Report a fault')}</h2>
        <button type="button" className="link-btn" onClick={onCancel}>{t('Close')}</button>
      </div>

      <div className="form-grid">
        {outlets.length > 1 && (
          <label className="field">
            <span>{t('Outlet')}</span>
            <select value={outletId} onChange={(e) => { setOutletId(e.target.value); setAssetId(''); }} required>
              <option value="">{t('Choose outlet…')}</option>
              {outlets.map((o) => (
                <option key={o.outlet_id} value={o.outlet_id}>{o.code} · {shortName(o.name)}</option>
              ))}
            </select>
          </label>
        )}

        <label className="field">
          <span>{t('Equipment')}</span>
          <select value={assetId} onChange={(e) => setAssetId(e.target.value)} disabled={!outletId} required>
            <option value="">{outletId ? t('Choose equipment…') : t('Choose the outlet first')}</option>
            {groups.map((g) => (
              <optgroup key={g.type.asset_type} label={g.type.label}>
                {g.items.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}{a.brand ? ` · ${a.brand}` : ''}</option>
                ))}
              </optgroup>
            ))}
            <option value="other">{t('Something else (not listed)…')}</option>
          </select>
        </label>

        {isOther && (
          <label className="field">
            <span>{t('What kind of equipment?')}</span>
            <select value={otherType} onChange={(e) => setOtherType(e.target.value)} required>
              <option value="">{t('Choose type…')}</option>
              {['kitchen', 'it', 'facility'].map((cat) => (
                <optgroup key={cat} label={t({ kitchen: 'Kitchen', it: 'IT / devices', facility: 'Building' }[cat])}>
                  {types.filter((ty) => ty.category === cat).map((ty) => (
                    <option key={ty.asset_type} value={ty.asset_type}>{ty.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        )}

        <label className="field field-wide">
          <span>{t("What's wrong?")}</span>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('e.g. Fridge 1 not cooling since this morning, temperature 12°C')}
            maxLength={1000}
            required
          />
        </label>

        <PhotoPicker
          label={t('Photos of the problem')}
          hint={t('At least 1 photo, up to {n}. Take it with the camera or pick from the gallery.', { n: MAX_PHOTOS })}
          value={photos}
          onChange={setPhotos}
          disabled={busy}
        />
      </div>

      {chosenType && (
        <p className={`urgency-preview ${chosenType.is_urgent ? 'is-urgent' : ''}`}>
          {chosenType.is_urgent ? (
            <><strong>{t('Urgent')}</strong> — {t('{type} faults stop sales. Target: fixed within {n} h.', { type: chosenType.label, n: chosenType.sla_hours })}</>
          ) : (
            <>{t('Normal priority — no fix-by time. The next free technician is assigned automatically.')}</>
          )}
        </p>
      )}
      {already.length > 0 && (
        <p className="urgency-preview">
          {t('Already reported and still open: {list}. Only report again if it is a different problem — otherwise add a note to that fault.', {
            list: already.map((x) => `#${x.fault_no}`).join(', '),
          })}
        </p>
      )}
      {err && <div className="error">{err}</div>}
      <div className="buttons">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? progress || t('Sending…') : t('Report fault')}</button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>{t('Cancel')}</button>
      </div>
    </form>
  );
}
