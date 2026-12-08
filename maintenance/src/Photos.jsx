// Fault photos: the picker used when reporting / marking fixed, and the before / after gallery on a fault.
import { useEffect, useRef, useState } from 'react';
import { compressPhoto, photoUrl, MAX_PHOTOS } from './photos.js';
import { loadPhotos, onNewHistory } from './data.js';
import { t } from './i18n.js';

let seq = 0;

// Pick 1–5 photos (camera or gallery). Each is shrunk straight away, so a bad file shows up before "Send".
// value = [{ id, blob, preview }]
export function PhotoPicker({ label, hint, value, onChange, disabled }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const room = MAX_PHOTOS - value.length;

  const add = async (e) => {
    const files = [...(e.target.files || [])].slice(0, room);
    e.target.value = '';
    if (!files.length) return;
    setBusy(true);
    setErr('');
    const added = [];
    for (const file of files) {
      try {
        const blob = await compressPhoto(file);
        added.push({ id: ++seq, blob, preview: URL.createObjectURL(blob) });
      } catch (e2) {
        setErr(t(e2.message));
      }
    }
    onChange([...value, ...added]);
    setBusy(false);
  };
  const remove = (id) => {
    const p = value.find((x) => x.id === id);
    if (p) URL.revokeObjectURL(p.preview);
    onChange(value.filter((x) => x.id !== id));
  };

  return (
    <div className="field field-wide photo-picker">
      <span>{label}</span>
      <div className="thumbs">
        {value.map((p) => (
          <div key={p.id} className="thumb">
            <img src={p.preview} alt="" />
            <button type="button" className="thumb-x" onClick={() => remove(p.id)} disabled={disabled} aria-label={t('Remove photo')}>×</button>
          </div>
        ))}
        {room > 0 && (
          <button type="button" className="thumb thumb-add" onClick={() => input.current?.click()} disabled={disabled || busy}>
            <span aria-hidden="true">{busy ? '…' : '+'}</span>
            <span className="small">{busy ? t('Preparing photo…') : t('Add photo')}</span>
          </button>
        )}
      </div>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={add} />
      {hint && <span className="muted small photo-hint">{hint}</span>}
      {err && <span className="error small">{err}</span>}
    </div>
  );
}

// Free the previews when a form closes
export const releasePhotos = (list) => list.forEach((p) => URL.revokeObjectURL(p.preview));

// Before / after photos on a fault. refreshKey: reload when the fault changes (e.g. marked fixed).
export function FaultPhotos({ faultId, refreshKey }) {
  const [photos, setPhotos] = useState(null);
  const [err, setErr] = useState('');
  const [big, setBig] = useState(null); // key shown full size

  const load = () => loadPhotos(faultId).then(setPhotos).catch((e) => setErr(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [faultId, refreshKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onNewHistory(faultId, (ev) => ev.event_type === 'photo' && load()), [faultId]);

  if (err) return <div className="error small">{err}</div>;
  if (!photos) return <p className="muted small">{t('Loading…')}</p>;

  const before = photos.filter((p) => p.kind === 'before');
  const rounds = [...new Set(photos.filter((p) => p.kind === 'after').map((p) => p.round))].sort((a, b) => b - a);
  const groups = [
    ...rounds.map((r) => ({
      key: `after-${r}`,
      title: rounds.length > 1 || r > 0 ? t('After (fix {n})', { n: r + 1 }) : t('After'),
      items: photos.filter((p) => p.kind === 'after' && p.round === r),
    })),
    { key: 'before', title: t('Before'), items: before },
  ].filter((g) => g.items.length);

  return (
    <div className="photos">
      <h3>{t('Photos')}</h3>
      {!groups.length ? (
        <p className="muted small">{t('No photos')}</p>
      ) : (
        groups.map((g) => (
          <div key={g.key} className="photo-group">
            <div className="photo-group-title small">{g.title}</div>
            <div className="thumbs">
              {g.items.map((p) => (
                <Thumb key={p.id} photoKey={p.r2_key} title={p.uploader_name} onOpen={() => setBig(p.r2_key)} />
              ))}
            </div>
          </div>
        ))
      )}
      {big && <Lightbox photoKey={big} onClose={() => setBig(null)} />}
    </div>
  );
}

function usePhoto(key) {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    photoUrl(key).then((u) => live && setSrc(u)).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [key]);
  return { src, failed };
}

function Thumb({ photoKey, title, onOpen }) {
  const { src, failed } = usePhoto(photoKey);
  return (
    <button type="button" className="thumb" onClick={onOpen} disabled={!src} title={title || ''} aria-label={t('Open photo')}>
      {src ? <img src={src} alt="" loading="lazy" /> : <span className="muted small">{failed ? t('Photo not available') : '…'}</span>}
    </button>
  );
}

function Lightbox({ photoKey, onClose }) {
  const { src } = usePhoto(photoKey);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      {src && <img src={src} alt="" onClick={(e) => e.stopPropagation()} />}
      <button type="button" className="lightbox-x" onClick={onClose} aria-label={t('Close photo')}>×</button>
    </div>
  );
}
