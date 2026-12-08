import { useEffect, useState } from 'react';
import { deleteSales, clearPoRange, clearAllGrn, listOutlets, localDate } from '../uploads/api.js';
import { t } from '../i18n.js';

// Operations: clear specific uploaded data, under the upload box. Pick what (sales, voids, or the Purchases
// Analysis), the days, and one outlet or all, then confirm. Sales/voids go through the Exception Worker's
// /api/delete; Purchases Analysis through grn_chaser.clear_po_range. "Everything" (GRN only) is the old
// "Clear all uploaded data" reset and needs DELETE typed.
const WHAT = { sales: 'Sales', voids: 'Voids', both: 'Sales + Voids', grn: 'Purchases Analysis (GRN)' };

export default function ClearData() {
  const [open, setOpen] = useState(false);
  const [outlets, setOutlets] = useState([]);
  const [what, setWhat] = useState('sales');
  const [outlet, setOutlet] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(localDate());
  const [all, setAll] = useState(false); // GRN: everything, all dates and outlets
  const [confirmText, setConfirmText] = useState('');
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (open && !outlets.length) listOutlets().then(setOutlets).catch(() => {}); // the outlet picker is optional
  }, [open]);

  const isGrn = what === 'grn';
  const everything = isGrn && all;
  const valid = everything ? confirmText.trim().toUpperCase() === 'DELETE' : from && to && from <= to;
  const reset = () => { setSure(false); setConfirmText(''); setErr(''); };
  const days = from && to && from <= to ? Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1 : 0;
  const outletName = outlet ? (outlets.find((o) => o.outlet_id === outlet)?.name || outlet) : t('all outlets');

  const run = async () => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      if (everything) {
        const r = await clearAllGrn();
        setMsg(t('All GRN data cleared: {pos} purchase orders, {checks} checks, {messages} messages.', { pos: r?.pos ?? 0, checks: r?.checks ?? 0, messages: r?.messages ?? 0 }));
      } else if (isGrn) {
        const r = await clearPoRange(from, to, outlet);
        setMsg(t('Deleted {pos} purchase orders, {checks} checks and {messages} chase messages ({from} – {to}, {outlet}).', { pos: r?.pos ?? 0, checks: r?.checks ?? 0, messages: r?.messages ?? 0, from, to, outlet: outletName }));
      } else {
        const r = await deleteSales(from, to, what, outlet);
        setMsg(t('Deleted {sales} outlet-days of sales, {voids} of voids and {exceptions} open exceptions ({from} – {to}, {outlet}).', { sales: r.sales, voids: r.voids, exceptions: r.exceptions, from, to, outlet: outletName }));
      }
      reset();
      setOpen(false);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div className="clear-data">
        {msg && <p className="small upload-ok" role="status">{msg}</p>}
        <button type="button" className="link-button small" onClick={() => setOpen(true)}>{t('Clear uploaded data…')}</button>
      </div>
    );
  }
  return (
    <div className="clear-data danger-zone">
      <h3>{t('Clear uploaded data')}</h3>
      <p className="muted small">{t('Use this when a wrong file was uploaded: remove just those days (and one outlet if you like), then upload the right file again. Notes on exceptions marked looking into / resolved are kept.')}</p>
      <div className="clear-row">
        <label>{t('Data')}{' '}
          <select value={what} onChange={(e) => { setWhat(e.target.value); reset(); }}>
            {Object.entries(WHAT).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
          </select>
        </label>
        {!everything && (
          <label>{t('Outlet')}{' '}
            <select value={outlet} onChange={(e) => { setOutlet(e.target.value); reset(); }}>
              <option value="">{t('All outlets')}</option>
              {outlets.map((o) => <option key={o.outlet_id} value={o.outlet_id}>{o.code} {o.name}</option>)}
            </select>
          </label>
        )}
      </div>
      {isGrn && (
        <label className="small"><input type="checkbox" checked={all} onChange={(e) => { setAll(e.target.checked); reset(); }} /> {t('Everything: all days and outlets (resets the GRN board)')}</label>
      )}
      {!everything && (
        <div className="clear-row">
          <label>{t(isGrn ? 'Due from' : 'From')} <input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); reset(); }} /></label>
          <label>{t('To')} <input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); reset(); }} /></label>
        </div>
      )}
      {everything && sure && (
        <label className="small">{t('Type DELETE to confirm')} <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" autoFocus /></label>
      )}
      <div className="clear-row">
        {!sure ? (
          <button type="button" className="danger-button" disabled={busy || (!everything && !valid)} onClick={() => setSure(true)}>{t('Delete…')}</button>
        ) : (
          <button type="button" className="danger-button solid" disabled={busy || !valid} onClick={run}>
            {busy ? t('Working…') : everything ? t('Delete everything') : t('Yes, delete {n} days for {outlet}', { n: days, outlet: outletName })}
          </button>
        )}
        <button type="button" className="link-button small" disabled={busy} onClick={() => { setOpen(false); reset(); }}>{t('Cancel')}</button>
      </div>
      {err && <div className="upload-error">{err}</div>}
    </div>
  );
}
