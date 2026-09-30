import { useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import { detect, parseDeliveryOrders, parseGrn } from './importers.js';
import { importReport, clearAllData, runNow } from './data.js';
import { t } from './i18n.js';

// Operations: upload the two Codemax Report Center exports (.xlsx) the GRN check needs, side by side:
//   1. Delivery Order Listing (By Delivery Date) — what the warehouse sent to each outlet
//   2. GRN Report Summary — what each outlet keyed in as received (JV and direct outlets can be separate files)
// The files are read here in the browser; only the rows we need are sent to the Worker (worker/import.js).
// Delivery orders are sent first, then GRNs, so the last re-check sees both.
const SLOTS = [
  { kind: 'do', title: 'Delivery Order Listing', hint: 'Report Center → Delivery Order → Delivery Order Listing (By Delivery Date) — one file per source (warehouse, kitchen…) is fine' },
  { kind: 'grn', title: 'GRN Report Summary', hint: 'Report Center → GRN → GRN Report Summary (one file per company is fine)' },
];
const PARSE = { do: parseDeliveryOrders, grn: parseGrn };
const KIND_NAME = { do: 'Delivery Order Listing', grn: 'GRN Report Summary', movement: 'Stock Movement Details', balance: 'Stock Balance' };

export default function Upload({ onImported }) {
  const [files, setFiles] = useState({ do: [], grn: [] }); // per slot: { name, key, result, error, skipped, done }
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false); // confirm step open
  const [confirmText, setConfirmText] = useState('');
  const [clearErr, setClearErr] = useState('');

  const clearAll = async (e) => {
    e.preventDefault();
    setBusy(true);
    setClearErr('');
    try {
      const r = await clearAllData();
      setFiles({ do: [], grn: [] });
      setClearing(false);
      setConfirmText('');
      await onImported(t('All data cleared: {deliveries} deliveries, {grns} GRNs, {checks} checks, {messages} messages, {uploads} uploads.', r || {}));
    } catch (err) {
      setClearErr(err.message);
    } finally {
      setBusy(false);
    }
  };

  const pick = (slot) => async (e) => {
    const list = [...e.target.files];
    e.target.value = '';
    const read = await Promise.all(
      list.map(async (file) => {
        try {
          const rows = await readSheet(file);
          const kind = detect(rows);
          if (kind !== slot) {
            return {
              name: file.name,
              error: kind
                ? t('This is a {found}, not a {wanted} — put it in the other box.', { found: t(KIND_NAME[kind]), wanted: t(KIND_NAME[slot]) })
                : t('Not a {wanted} export.', { wanted: t(KIND_NAME[slot]) }),
            };
          }
          return { name: file.name, key: JSON.stringify(rows), result: PARSE[slot](rows) };
        } catch (err) {
          return { name: file.name, error: t("Couldn't read this file: {error}", { error: err.message }) };
        }
      })
    );
    setFiles((prev) => {
      // add to what is already in the box; the same export twice (even under another name) is only uploaded once
      const next = [...prev[slot].filter((f) => !f.done)];
      for (const f of read) {
        const same = f.key && next.find((x) => x.key === f.key);
        next.push(same ? { name: f.name, error: t('Same content as {name} — skipped.', { name: same.name }), skipped: true } : f);
      }
      return { ...prev, [slot]: next };
    });
  };

  const remove = (slot, i) => setFiles((prev) => ({ ...prev, [slot]: prev[slot].filter((_, j) => j !== i) }));

  const upload = async () => {
    setBusy(true);
    let any = false;
    const out = { do: [], grn: [] };
    for (const { kind } of SLOTS) {
      for (const f of files[kind]) {
        if (f.error || f.done) {
          out[kind].push(f);
          continue;
        }
        try {
          const { from, to, branches, storages, deliveries, submissions } = f.result;
          const r = await importReport({ file_name: f.name, kind, from, to, branches, storages, deliveries, submissions });
          out[kind].push({ ...f, done: r });
          any = true;
        } catch (err) {
          out[kind].push({ ...f, error: t('Upload failed: {error}', { error: err.message }) });
        }
      }
    }
    setFiles(out);
    if (!any) {
      setBusy(false);
      return;
    }
    // Chase straight away (not at the next 30-min run) — only now, after ALL files are in: chasing after the DO
    // file alone would flag every delivery before its GRNs arrive.
    let msg = t('Upload finished. The board is up to date.');
    try {
      const r = await runNow();
      msg = `${msg} ${t('Chased {chased} outlets, escalated {escalated} · {delivered}/{messages} messages reached a phone.', r)}`;
      if (r.summaries) msg = `${msg} ${t('Summary sent to {n} area managers.', { n: r.summaries })}`;
    } catch (err) {
      msg = `${msg} ${t("Chasing didn't run: {error} — it runs again within 30 minutes.", { error: err.message })}`;
    }
    setBusy(false);
    await onImported(msg);
  };

  const ready = SLOTS.some(({ kind }) => files[kind].some((f) => !f.error && !f.done));
  const hasDo = files.do.some((f) => !f.error);
  const hasGrn = files.grn.some((f) => !f.error);

  return (
    <section className="card">
      <div className="card-head">
        <h2>{t('Upload Codemax reports')}</h2>
        <span className="muted small">{t('Operations only · re-uploading the same period is safe')}</span>
      </div>
      <p className="muted small">
        {t('Deliveries from the warehouse are checked against the GRNs the outlets keyed in. Export both for the same period (e.g. this month so far) and upload them together.')}
      </p>

      <div className="upload-slots">
        {SLOTS.map(({ kind, title, hint }, n) => (
          <div key={kind} className="upload-slot">
            <div className="upload-slot-head">
              <strong>{n + 1}. {t(title)}</strong>
              <span className="muted small">{t(hint)}</span>
            </div>
            <label className="btn upload-pick">
              <input type="file" accept=".xlsx" multiple onChange={pick(kind)} hidden disabled={busy} />
              {t('Choose .xlsx…')}
            </label>
            {files[kind].length > 0 && (
              <ul className="upload-list">
                {files[kind].map((f, i) => (
                  <li key={`${f.name}-${i}`} className={f.skipped ? 'is-skipped' : f.error ? 'is-error' : f.done ? 'is-done' : ''}>
                    <div className="upload-head">
                      <strong>{f.name}</strong>
                      {f.result?.from && <span className="muted small"> · {f.result.from === f.result.to ? f.result.from : `${f.result.from} – ${f.result.to}`}</span>}
                      {!f.done && !busy && (
                        <button type="button" className="link-btn small" onClick={() => remove(kind, i)} aria-label={t('Remove')}>✕</button>
                      )}
                    </div>
                    {f.error && <div className={f.skipped ? 'muted small' : 'error small'}>{f.error}</div>}
                    {!f.error && kind === 'do' && (
                      <div className="small">
                        {t('{n} delivery orders to {outlets} outlets', { n: f.result.stats.deliveries, outlets: f.result.branches.length })}
                        {f.result.stats.internal > 0 && <span className="muted"> · {t('{n} warehouse ↔ kitchen transfers skipped', { n: f.result.stats.internal })}</span>}
                        <div className="muted">{t('From')}: {Object.entries(f.result.stats.sources || {}).map(([src, c]) => `${src} ${c}`).join(' · ')}</div>
                        <div className="muted">
                          {Object.entries(f.result.stats.statuses).map(([st, c]) => `${st} ${c}`).join(' · ')}
                          {' — '}{t('only shipped orders need a GRN')}
                        </div>
                      </div>
                    )}
                    {!f.error && kind === 'grn' && (
                      <div className="small">{t('{grns} GRNs · {outlets} outlets', { grns: f.result.stats.grns, outlets: f.result.branches.length })}</div>
                    )}
                    {f.done && (
                      <div className="small ok-text">
                        {t('Uploaded: {n} rows for {outlets} outlets.', { n: f.done.submissions + f.done.deliveries, outlets: f.done.outlets })}
                        {f.done.unknown_sources?.length > 0 && (
                          <div className="late-text">
                            {t('No GRN supplier set for {list} — matched against the default supplier. Set it in Supabase: grn_chaser.delivery_sources.', { list: f.done.unknown_sources.join(', ') })}
                          </div>
                        )}
                        {f.done.unmatched?.length > 0 && (
                          <span className="muted"> {t('Not on the hub (skipped): {list}', { list: f.done.unmatched.join(', ') })}</span>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>

      {ready && hasDo !== hasGrn && (
        <p className="small late-text">
          {hasDo ? t('No GRN report added — deliveries without a matching upload will show as missing.') : t('No delivery order listing added — GRNs alone are not checked.')}
        </p>
      )}
      {ready && (
        <button type="button" className="btn btn-primary" onClick={upload} disabled={busy}>
          {busy ? t('Uploading…') : t('Upload and chase')}
        </button>
      )}

      <div className="danger-zone">
        {!clearing ? (
          <button type="button" className="btn btn-danger" onClick={() => setClearing(true)} disabled={busy}>
            {t('Clear all uploaded data…')}
          </button>
        ) : (
          <form className="danger-confirm" onSubmit={clearAll}>
            <p className="small">
              <strong>{t('This deletes every delivery order, GRN, check, chase message and upload — for all outlets. It cannot be undone.')}</strong>{' '}
              {t('Rules and message wording are kept. Upload the reports again afterwards.')}
            </p>
            <label className="field"><span>{t('Type DELETE to confirm')}</span>
              <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" autoFocus />
            </label>
            <div className="danger-actions">
              <button type="submit" className="btn btn-danger" disabled={busy || confirmText.trim().toUpperCase() !== 'DELETE'}>
                {busy ? t('Deleting…') : t('Delete everything')}
              </button>
              <button type="button" className="link-btn" onClick={() => { setClearing(false); setConfirmText(''); setClearErr(''); }} disabled={busy}>{t('Cancel')}</button>
            </div>
            {clearErr && <div className="error small">{clearErr}</div>}
          </form>
        )}
      </div>
    </section>
  );
}
