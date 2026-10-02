import { useState } from 'react';
import readXlsxFile from 'read-excel-file/browser';
import { readWorkbook } from './importers.js';
import { importReport, clearAllData, runNow } from './data.js';
import { t } from './i18n.js';

// Operations: drop the Codemax Report Center exports (.xlsx) here, any number, in any order. Each file is recognised
// by its column headings (src/importers.js readWorkbook), not its name:
//   Delivery Order Listing (By Delivery Date)   what the warehouse / kitchen sent each outlet, with item lines
//   Purchases Analysis General (Summary+Detail) the outlets' POs, with the GRN No. / GRN Date once keyed
//   GRN Report Summary                          optional — its GRNs are added to their POs too
// The files are read in the browser; only the rows we need go to the Worker (worker/import.js). POs and GRNs are
// sent first, delivery orders last, so the final re-check sees everything; then the chaser runs once.
const ORDER = { po: 0, grn: 1, do: 2 };
const KIND_NAME = { do: 'Delivery Order Listing', po: 'Purchases Analysis General', grn: 'GRN Report Summary' };
const ERROR = {
  unknown: 'Not a report the GRN board uses. Drop the Delivery Order Listing and the Purchases Analysis General.',
  no_po_detail: 'Purchases Analysis without its Detail sheet — export it again with both sheets (Summary + Detail).',
  movement_paused: 'Stock Movement Details — stock counts are paused, so this file is not needed.',
};

export default function Upload({ onImported }) {
  const [files, setFiles] = useState([]); // { name, key, kind, result, error, skipped, done }
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [clearing, setClearing] = useState(false); // confirm step open
  const [confirmText, setConfirmText] = useState('');
  const [clearErr, setClearErr] = useState('');

  const clearAll = async (e) => {
    e.preventDefault();
    setBusy(true);
    setClearErr('');
    try {
      const r = await clearAllData();
      setFiles([]);
      setClearing(false);
      setConfirmText('');
      await onImported(t('All data cleared: {deliveries} deliveries, {pos} purchase orders, {grns} GRNs, {checks} checks, {messages} messages, {uploads} uploads.', { pos: 0, ...(r || {}) }));
    } catch (err) {
      setClearErr(err.message);
    } finally {
      setBusy(false);
    }
  };

  const add = async (list) => {
    list = list.filter((f) => /\.xlsx$/i.test(f.name));
    if (!list.length) return;
    setReading((n) => n + list.length);
    const read = await Promise.all(
      list.map(async (file) => {
        try {
          const sheets = await readXlsxFile(file);
          const w = readWorkbook(sheets);
          if (w.error) {
            return { name: file.name, kind: w.kind, error: t(ERROR[w.error] || ERROR.unknown) };
          }
          const s = w.result.stats;
          const key = [w.kind, w.result.from, w.result.to, s.rows, s.deliveries ?? s.pos ?? s.grns, file.size].join('|');
          return { name: file.name, kind: w.kind, key, result: w.result };
        } catch (err) {
          return { name: file.name, error: t("Couldn't read this file: {error}", { error: err.message }) };
        } finally {
          setReading((n) => n - 1);
        }
      })
    );
    setFiles((prev) => {
      // add to what is already there; the same export twice (even under another name) is only uploaded once
      const next = prev.filter((f) => !f.done);
      for (const f of read) {
        const same = f.key && next.find((x) => x.key === f.key);
        next.push(same ? { name: f.name, kind: f.kind, error: t('Same content as {name} — skipped.', { name: same.name }), skipped: true } : f);
      }
      return next.sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9));
    });
  };

  const pick = (e) => {
    const list = [...e.target.files];
    e.target.value = '';
    add(list);
  };
  const drop = (e) => {
    e.preventDefault();
    setDragging(false);
    if (!busy) add([...e.dataTransfer.files]);
  };

  const remove = (i) => setFiles((prev) => prev.filter((_, j) => j !== i));

  const upload = async () => {
    setBusy(true);
    let any = false;
    const out = [];
    for (const f of files) {
      if (f.error || f.done) {
        out.push(f);
        continue;
      }
      try {
        const { from, to, branches, storages, deliveries, submissions, purchase_orders } = f.result;
        const r = await importReport({ file_name: f.name, kind: f.kind, from, to, branches, storages, deliveries, submissions, purchase_orders });
        out.push({ ...f, done: r });
        any = true;
      } catch (err) {
        out.push({ ...f, error: t('Upload failed: {error}', { error: err.message }) });
      }
      setFiles([...out, ...files.slice(out.length)]);
    }
    setFiles(out);
    if (!any) {
      setBusy(false);
      return;
    }
    // Chase straight away (not at the next 30-min run) — only now, after ALL files are in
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

  const ready = files.some((f) => !f.error && !f.done);
  const has = (kind) => files.some((f) => f.kind === kind && !f.error);

  return (
    <section className="card">
      <div className="card-head">
        <h2>{t('Upload Codemax reports')}</h2>
        <span className="muted small">{t('Operations only · re-uploading the same period is safe')}</span>
      </div>
      <p className="muted small">
        {t('Every day, export these two from Codemax Report Center and drop them below together — the board works out which file is which:')}
      </p>
      <ol className="upload-needed small">
        <li>
          <strong>{t('Delivery Order Listing (By Delivery Date)')}</strong> · {t('last 7 days')}
          {has('do') && <span className="ok-text"> ✓</span>}
        </li>
        <li>
          <strong>{t('Purchases Analysis General')}</strong> · {t('PO date from 30 days ago to today, both sheets (Summary + Detail)')}
          {has('po') && <span className="ok-text"> ✓</span>}
        </li>
      </ol>

      <label
        className={`dropzone ${dragging ? 'is-dragging' : ''} ${busy ? 'is-busy' : ''}`}
        onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <input type="file" accept=".xlsx" multiple onChange={pick} hidden disabled={busy} />
        <strong>{reading > 0 ? t('Reading {n} file(s)…', { n: reading }) : t('Drop the .xlsx files here')}</strong>
        <span className="muted small">{t('or click to choose · one file per Codemax company is fine (direct and JV outlets)')}</span>
      </label>

      {files.length > 0 && (
        <ul className="upload-list">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className={f.skipped ? 'is-skipped' : f.error ? 'is-error' : f.done ? 'is-done' : ''}>
              <div className="upload-head">
                {f.kind && KIND_NAME[f.kind] && <span className="kind-tag">{t(KIND_NAME[f.kind])}</span>}
                <strong>{f.name}</strong>
                {f.result?.from && <span className="muted small"> · {f.result.from === f.result.to ? f.result.from : `${f.result.from} – ${f.result.to}`}</span>}
                {!f.done && !busy && (
                  <button type="button" className="link-btn small" onClick={() => remove(i)} aria-label={t('Remove')}>✕</button>
                )}
              </div>
              {f.error && <div className={f.skipped ? 'muted small' : 'error small'}>{f.error}</div>}
              {!f.error && f.kind === 'do' && (
                <div className="small">
                  {t('{n} delivery orders to {outlets} outlets', { n: f.result.stats.deliveries, outlets: f.result.branches.length })}
                  {f.result.stats.internal > 0 && <span className="muted"> · {t('{n} warehouse ↔ kitchen transfers skipped', { n: f.result.stats.internal })}</span>}
                  <div className="muted">{t('From')}: {Object.entries(f.result.stats.sources || {}).map(([src, c]) => `${src} ${c}`).join(' · ')}</div>
                  <div className="muted">
                    {Object.entries(f.result.stats.statuses).map(([st, c]) => `${st} ${c}`).join(' · ')}
                    {' — '}{t('shipped and confirmed orders need a GRN')}
                  </div>
                </div>
              )}
              {!f.error && f.kind === 'po' && (
                <div className="small">
                  {t('{pos} purchase orders · {received} received ({grns} GRNs) · {outlets} branches', { ...f.result.stats, outlets: f.result.branches.length })}
                  {f.result.stats.cancelled > 0 && <span className="muted"> · {t('{n} cancelled', { n: f.result.stats.cancelled })}</span>}
                </div>
              )}
              {!f.error && f.kind === 'grn' && (
                <div className="small">{t('{grns} GRNs · {outlets} outlets', { grns: f.result.stats.grns, outlets: f.result.branches.length })} <span className="muted">· {t('optional — the Purchases Analysis already has the GRNs')}</span></div>
              )}
              {f.done && (
                <div className="small ok-text">
                  {f.kind === 'po'
                    ? t('Uploaded: {n} purchase orders ({grns} GRNs) for {outlets} outlets.', { n: f.done.purchase_orders, grns: f.done.grns, outlets: f.done.outlets })
                    : t('Uploaded: {n} rows for {outlets} outlets.', { n: f.done.submissions + f.done.deliveries, outlets: f.done.outlets })}
                  {f.done.linked > 0 && <span className="muted"> {t('{n} outlets now checked.', { n: f.done.linked })}</span>}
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

      {ready && has('do') && !has('po') && (
        <p className="small late-text">{t('No Purchases Analysis added — new deliveries stay "not keyed yet" until one is uploaded.')}</p>
      )}
      {ready && has('po') && !has('do') && (
        <p className="small muted">{t('No Delivery Order Listing added — only the POs and their GRNs are updated.')}</p>
      )}
      {ready && (
        <button type="button" className="btn btn-primary" onClick={upload} disabled={busy || reading > 0}>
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
              <strong>{t('This deletes every delivery order, purchase order, GRN, check, chase message and upload — for all outlets. It cannot be undone.')}</strong>{' '}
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
