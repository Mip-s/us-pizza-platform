import { useState } from 'react';
import { detectFile } from '../uploads/detect.js';
import { missingRanges, totalMissing, formatRanges } from '../uploads/gaps.js';
import { importReport, lastUploadDate, lastSalesDate, runNow, runSummaries, importSales, detectAll, notify, localDate } from '../uploads/api.js';
import ClearData from './ClearData.jsx';
import { useStickyValue } from '../sticky.js';
import { t } from '../i18n.js';

// Daily uploads in one place (6/11, operations only): drop the Codemax / FeedMe exports, each is recognised by its
// column headings (src/uploads/detect.js), shown as a preview, and only then saved on "Save and check":
//   Purchases Analysis General        -> GRN Chaser (import, gap check, chase, area manager summary)
//   Sales Summary Listing: Active     -> Exception Agent (import, check the days, send the ranked push)
//   Sales Summary Listing: Voided+Cancelled -> Exception Agent (voids)
// The modules no longer have upload pages (23/11): this is the only place to upload. ClearData (below the box) removes
// wrongly uploaded days.
const KIND = { purchases: 'Purchases', sales: 'Sales', voids: 'Voids' };
const GOES_TO = { purchases: 'GRN Chaser', sales: 'Exception Agent', voids: 'Exception Agent' };
const span = (r) => (r.from ? (r.from === r.to ? r.from : `${r.from} – ${r.to}`) : '');

export default function UploadDropzone() {
  // Collapsed to its title by default (9/12); open/closed is remembered per browser. The body is only hidden, not
  // unmounted, so closing it mid-upload keeps the files and progress.
  const [open, setOpen] = useStickyValue('hub', 'uploadsOpen', false);
  const [files, setFiles] = useState([]); // { name, type, key, result, error, done }
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState('');
  const [gap, setGap] = useState(null);
  const [summary, setSummary] = useState([]); // result lines after a save

  const add = async (list) => {
    list = list.filter((f) => /\.xlsx$/i.test(f.name));
    if (!list.length) return;
    setReading((n) => n + list.length);
    setSummary([]);
    // the Excel reader is only downloaded when someone actually drops a file
    const { default: readXlsxFile } = await import('read-excel-file/browser');
    const read = await Promise.all(list.map(async (file) => {
      try {
        const d = detectFile(await readXlsxFile(file));
        if (d.type === 'unknown') return { name: file.name, error: t("Not a Purchases Analysis General or Sales Summary Listing — skipped.") };
        if (d.type === 'mixed') return { name: file.name, error: t("This export mixes bill statuses, so sales and voids can't be told apart. Export it again with Status ticked: Active only (sales), or Voided + Cancelled only (voids).") };
        const r = d.result;
        const key = d.type === 'purchases' ? ['p', r.from, r.to, r.stats.rows, r.stats.pos, file.size].join('|') : [d.type, r.from, r.to, r.stats.rows, r.stats.outlets, file.size].join('|');
        return { name: file.name, type: d.type, key, result: r };
      } catch (err) {
        return { name: file.name, error: t("Couldn't read this file: {error}", { error: err.message }) };
      } finally {
        setReading((n) => n - 1);
      }
    }));
    setFiles((prev) => {
      const next = prev.filter((f) => !f.done);
      for (const f of read) {
        const same = f.key && next.find((x) => x.key === f.key);
        next.push(same ? { name: f.name, error: t('Same content as {name} — skipped.', { name: same.name }), skipped: true } : f);
      }
      return next;
    });
  };

  const remove = (i) => setFiles((prev) => prev.filter((_, j) => j !== i));
  const pending = (type) => files.filter((f) => f.type === type && !f.error && !f.done);
  const ready = files.some((f) => f.type && !f.error && !f.done);

  // Save: for purchases, first warn when days since the last upload are not covered
  const start = async () => {
    setBusy(true);
    setSummary([]);
    const pos = pending('purchases');
    const sales = pending('sales');
    const found = [];
    if (pos.length) {
      try {
        const last = await lastUploadDate();
        const ranges = missingRanges(pos.map((f) => f.result), last, localDate());
        if (ranges.length) found.push({ label: t('Purchases'), last, ranges });
      } catch (err) {
        console.error('upload gap check failed:', err.message); // never block an upload because the check failed
      }
    }
    if (sales.length) {
      try {
        const last = await lastSalesDate();
        const ranges = missingRanges(sales.map((f) => f.result), last, localDate());
        if (ranges.length) found.push({ label: t('Sales'), last, ranges });
      } catch (err) {
        console.error('sales gap check failed:', err.message);
      }
    }
    if (found.length) {
      setGap(found);
      setBusy(false);
      return;
    }
    save();
  };

  const save = async () => {
    setGap(null);
    setBusy(true);
    const out = [...files];
    const lines = [];
    const mark = (i, patch) => { out[i] = { ...out[i], ...patch }; setFiles([...out]); };
    const idx = (type) => out.map((f, i) => (f.type === type && !f.error && !f.done ? i : -1)).filter((i) => i >= 0);

    // --- Purchases -> GRN Chaser ---
    let anyPo = false;
    for (const i of idx('purchases')) {
      const f = out[i];
      try {
        setProgress(t('Uploading {name}…', { name: f.name }));
        const { from, to, period_from, purchase_orders } = f.result;
        mark(i, { done: await importReport({ file_name: f.name, from, to, period_from, purchase_orders }) });
        anyPo = true;
      } catch (err) {
        mark(i, { error: t('Upload failed: {error}', { error: err.message }) });
      }
    }
    if (anyPo) {
      const stale = out.filter((f) => f.done?.stale);
      let msg = stale.length
        ? t('Purchases uploaded, but some open POs are older than these files — see the warning under each file and upload again with earlier PO dates.')
        : t('Purchases uploaded. The GRN board is up to date.');
      try {
        setProgress(t('Chasing missing GRNs…'));
        const r = await runNow();
        msg = `${msg} ${t('Chased {chased} outlets, escalated {escalated} · {delivered}/{messages} messages reached a phone.', r)}`;
        if (r.remaining) msg = `${msg} ${t('{n} more will be sent with the next upload.', { n: r.remaining })}`;
        try {
          const s = await runSummaries();
          if (s.summaries) msg = `${msg} ${t('Summary sent to {n} area managers.', { n: s.summaries })}`;
        } catch (err) {
          console.error('area manager summaries failed:', err.message);
        }
      } catch (err) {
        msg = `${msg} ${t("Chasing didn't run: {error} — it runs again within 30 minutes.", { error: err.message })}`;
      }
      lines.push(msg);
    }

    // --- Sales, then voids (a void spike is judged against that day's sales) -> Exception Agent ---
    const days = new Set();
    let anySales = false;
    for (const i of [...idx('sales'), ...idx('voids')]) {
      const f = out[i];
      try {
        setProgress(t('Uploading {name}…', { name: f.name }));
        const r = await importSales({ kind: f.result.kind, file_name: f.name, date_from: f.result.from, date_to: f.result.to, rows: f.result.rows });
        r.detect_days.forEach((d) => days.add(d));
        mark(i, { done: r });
        anySales = true;
      } catch (err) {
        mark(i, { error: t('Upload failed: {error}', { error: err.message }) });
      }
    }
    if (anySales) {
      let msg = t('Sales uploaded.');
      if (days.size) {
        try {
          const list = [...days].sort().reverse();
          const r = await detectAll(list, (done, total) => setProgress(t('Checking sales… {done}/{total} days (the first check can take a minute)', { done, total })));
          msg = `${msg} ${t('{days} days checked: {n} exceptions ({sales} sales, {discounts} discount, {voids} void).', { days: list.length, n: r.flagged, sales: r.sales, discounts: r.discounts, voids: r.voids })}`;
          if (!r.voids_checked) msg = `${msg} ${t('Voids were not checked — no Voids export covers these days.')}`;
          if (r.partial_days.length) msg = `${msg} ${t('Some days look like a partial export (many outlets that sold last week are missing), so outlets without a row were not flagged as no sales: {days}. Upload the full file to check them.', { days: r.partial_days.sort().join(', ') })}`;
          setProgress(t('Sending alerts…'));
          const n = await notify();
          if (n.people) msg = `${msg} ${t('Alerts sent to {n} people.', { n: n.people })}`;
        } catch (err) {
          msg = `${msg} ${t("Checking didn't finish: {error}", { error: err.message })}`;
        }
      }
      lines.push(msg);
    }
    setProgress('');
    setSummary(lines);
    setFiles(out);
    setBusy(false);
  };

  return (
    <section className="card upload-card" aria-labelledby="upload-title">
      <div className="eyebrow">{t('Operations only')}</div>
      <h2 id="upload-title" className="att-head upload-head-row">
        <button type="button" className="att-toggle" aria-expanded={open} aria-controls="upload-body" onClick={() => setOpen((o) => !o)}>
          <span className="att-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
          {t('Daily uploads')}
          <span className="att-hint">{open ? t('Hide') : t('Show')}</span>
        </button>
      </h2>
      <div id="upload-body" hidden={!open}>
      <p className="muted small">{t('Drop the daily exports here in one go: Purchases Analysis General (GRN Chaser), and Sales Summary Listing for Active and for Voided + Cancelled (Exception Agent). Each file is recognised by itself; re-uploading the same days is safe.')}</p>

      <label
        className={`dropzone ${dragging ? 'is-dragging' : ''} ${busy ? 'is-busy' : ''}`}
        onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); if (!busy) add([...e.dataTransfer.files]); }}
      >
        <input type="file" accept=".xlsx" multiple hidden disabled={busy} onChange={(e) => { const l = [...e.target.files]; e.target.value = ''; add(l); }} />
        <strong>{reading > 0 ? t('Reading {n} file(s)…', { n: reading }) : t('Drop the .xlsx files here')}</strong>
        <span className="muted small">{t('or click to choose')}</span>
      </label>

      {files.length > 0 && (
        <ul className="upload-list">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className={f.skipped ? 'is-skipped' : f.error ? 'is-error' : f.done ? 'is-done' : ''}>
              <div className="upload-head">
                <strong>{f.name}</strong>
                {f.type && <span className={`kind-tag kind-${f.type}`}>{t(KIND[f.type])}</span>}
                {f.result?.from && <span className="muted small"> · {span(f.result)}</span>}
                {!f.done && !busy && <button type="button" className="link-button" onClick={() => remove(i)} aria-label={t('Remove')}>✕</button>}
              </div>
              {f.error && <div className={f.skipped ? 'muted small' : 'upload-error'}>{f.error}</div>}
              {!f.error && f.result && (
                <div className="small">
                  {f.type === 'purchases'
                    ? t('{pos} purchase orders · {received} received ({grns} GRNs) · {outlets} branches', { ...f.result.stats, outlets: f.result.branches.length })
                    : t('{rows} outlet-days · {outlets} outlets', f.result.stats)}
                  <span className="muted"> · {t('goes to {module}', { module: t(GOES_TO[f.type]) })}</span>
                </div>
              )}
              {f.done && f.type === 'purchases' && (
                <div className="small upload-ok">
                  {t('Uploaded: {n} purchase orders ({grns} GRNs) for {outlets} outlets.', { n: f.done.purchase_orders, grns: f.done.grns, outlets: f.done.outlets })}
                  {f.done.unmatched?.length > 0 && <span className="muted"> {t('Not on the hub (skipped): {list}', { list: f.done.unmatched.join(', ') })}</span>}
                </div>
              )}
              {f.done && f.type !== 'purchases' && (
                <div className="small upload-ok">
                  {t('Uploaded: {rows} outlet-days for {outlets} outlets.', { rows: f.done.rows, outlets: f.done.outlets })}
                  {f.done.unmatched?.length > 0 && (
                    <span className="upload-error"> {t('{n} names in the report match no outlet — open Exception Agent to link or ignore them, then upload the file again.', { n: f.done.unmatched.length })}</span>
                  )}
                </div>
              )}
              {f.done?.stale && (
                <div className="upload-error">
                  {t('⚠ This file starts on {from}, but {count} open POs at {outlets} are older. Their GRNs can only be updated by a file that includes them — export PO dates from {oldest} (or 30 days back) and upload again.', {
                    from: f.done.stale.from, count: f.done.stale.count, oldest: f.done.stale.oldest,
                    outlets: f.done.stale.outlets.slice(0, 8).join(', ') + (f.done.stale.outlets.length > 8 ? ' …' : ''),
                  })}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {progress && <p className="muted small" role="status">{progress}</p>}
      {summary.map((s, i) => <p key={i} className="small upload-ok" role="status">{s}</p>)}

      {gap && (
        <div className="upload-gap" role="alert">
          <strong>{t('⚠ Missing days since the last upload')}</strong>
          {gap.map((g) => (
            <p className="small" key={g.label}>
              <strong>{g.label}:</strong>{' '}
              {t('The last upload was on {last}. These {count} days are not in the file(s) you are about to upload: {days}.', { last: g.last, count: totalMissing(g.ranges), days: formatRanges(g.ranges) })}
            </p>
          ))}
          <p className="muted small">{t('Data from those days will not reach the board until a file covering them is uploaded. Export again with an earlier date from, or upload anyway.')}</p>
          <div className="upload-actions">
            <button type="button" className="login-button upload-btn" onClick={() => setGap(null)} autoFocus>{t('Cancel')}</button>
            <button type="button" className="ghost-button" onClick={save}>{t('Upload anyway')}</button>
          </div>
        </div>
      )}

      {ready && !gap && (
        <div className="upload-actions">
          <button type="button" className="login-button upload-btn" onClick={start} disabled={busy || reading > 0}>
            {busy ? t('Working…') : t('Save and check')}
          </button>
          <span className="muted small">{[...new Set(files.filter((f) => f.type && !f.error && !f.done).map((f) => t(GOES_TO[f.type])))].join(' · ')}</span>
        </div>
      )}

      <ClearData />
      </div>
    </section>
  );
}
