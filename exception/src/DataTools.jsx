import { useState } from 'react';
import { linkName } from './data.js';
import { t } from './i18n.js';

// Operations: maintenance tools for the uploaded sales. Files are no longer uploaded here: all daily exports are
// dropped on the hub home page (hub: UploadDropzone), which calls this Worker's /api/import. What stays here is
// fixing the outlet names from the latest uploads that matched no outlet. Clearing wrongly uploaded days is on the hub too
// (under the upload box; it calls this Worker's /api/delete).
export default function DataTools({ outlets, uploads }) {
  // names the latest sales file and the latest voids file could not match to an outlet
  const latest = ['sales', 'voids'].map((k) => (uploads || []).find((u) => u.kind === k)).filter(Boolean);
  const names = [...new Set(latest.flatMap((u) => u.unmatched || []))].sort();
  return (
    <section className="card">
      <div className="card-head">
        <h2>{t('Sales data tools')}</h2>
        <span className="muted small">{t('Operations only')}</span>
      </div>
      <p className="muted small">{t('Daily Sales Summary files are uploaded, and wrong days cleared, on the hub home page, not here.')} <a href="/">{t('Open the hub')}</a></p>
      {names.length > 0 && <Unmatched names={names} outlets={outlets} />}
    </section>
  );
}

// Outlet names in the report that match no hub outlet: link each once (or ignore it for good), then upload the file again on the hub
const IGNORE = '__ignore';
function Unmatched({ names, outlets }) {
  const [picked, setPicked] = useState({});
  const [saved, setSaved] = useState({});
  const [err, setErr] = useState('');
  const save = async (name) => {
    try {
      const ignore = picked[name] === IGNORE;
      await linkName(name, ignore ? null : picked[name]);
      setSaved((s) => ({ ...s, [name]: ignore ? 'ignored' : 'linked' }));
      setErr('');
    } catch (e) {
      setErr(e.message);
    }
  };
  return (
    <div className="unmatched small">
      <div className="late-text">{t('These names in the report match no outlet. Link or ignore them, then upload the file again:')}</div>
      {names.map((n) => (
        <div key={n} className="unmatched-row">
          <span>{n}</span>
          {saved[n] ? (
            <span className={saved[n] === 'ignored' ? 'muted' : 'ok-text'}>{saved[n] === 'ignored' ? t('Ignored ✓') : t('Linked ✓')}</span>
          ) : (
            <>
              <select value={picked[n] || ''} onChange={(e) => setPicked((p) => ({ ...p, [n]: e.target.value }))}>
                <option value="">{t('Choose outlet…')}</option>
                <option value={IGNORE}>{t("Ignore — don't check this name")}</option>
                {outlets.map((o) => <option key={o.outlet_id} value={o.outlet_id}>{o.code} {o.name}</option>)}
              </select>
              <button type="button" className="link-btn" disabled={!picked[n]} onClick={() => save(n)}>{t('Link')}</button>
            </>
          )}
        </div>
      ))}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}
