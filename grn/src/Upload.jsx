import { useState } from 'react';
import readXlsxFile from 'read-excel-file/browser';
import { readWorkbook } from './importers.js';
import { importReport, clearAllData, runNow, runSummaries, lastUploadDate, localDate } from './data.js';
import { missingRanges, totalMissing, formatRanges } from './gaps.js';
import { t } from './i18n.js';

// Operations: drop the Codemax Purchases Analysis General export(s) (.xlsx) here — one per Codemax company (direct /
// JV) is fine. Each file is recognised by its column headings (src/importers.js readWorkbook), read in the browser;
// only the POs go to the Worker (worker/import.js). Then the chaser runs once.
const NOT_PO = 'Not a Purchases Analysis General — skipped.';

export default function Upload({ onImported }) {
  const [files, setFiles] = useState([]); // { name, key, result, error, skipped, done }
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [clearing, setClearing] = useState(false); // confirm step open
  const [confirmText, setConfirmText] = useState('');
  const [clearErr, setClearErr] = useState('');
  const [gap, setGap] = useState(null); // { last, ranges } while the missing-days warning is open

  const clearAll = async (e) => {
    e.preventDefault();
    setBusy(true);
    setClearErr('');
    try {
      const r = await clearAllData();
      setFiles([]);
      setClearing(false);
      setConfirmText('');
      await onImported(t('All data cleared: {pos} purchase orders, {grns} GRNs, {checks} checks, {messages} messages, {uploads} uploads.', { pos: 0, grns: 0, checks: 0, messages: 0, uploads: 0, ...(r || {}) }));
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
          if (w.error) return { name: file.name, error: t(NOT_PO) };
          const s = w.result.stats;
          const key = [w.result.from, w.result.to, s.rows, s.pos, file.size].join('|');
          return { name: file.name, key, result: w.result };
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
        next.push(same ? { name: f.name, error: t('Same content as {name} — skipped.', { name: same.name }), skipped: true } : f);
      }
      return next;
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

  // Before uploading: do the files cover every day since the last upload? If not, warn and let operations decide.
  const checkGap = async () => {
    setBusy(true);
    try {
      const last = await lastUploadDate();
      const ranges = missingRanges(files.filter((f) => f.result && !f.error && !f.done).map((f) => f.result), last, localDate());
      if (ranges.length) {
        setGap({ last, ranges });
        setBusy(false);
        return;
      }
    } catch (err) {
      console.error('upload gap check failed:', err.message); // never block an upload because the check failed
    }
    setBusy(false);
    upload();
  };

  const upload = async () => {
    setGap(null);
    setBusy(true);
    let any = false;
    const out = [];
    for (const f of files) {
      if (f.error || f.done) {
        out.push(f);
        continue;
      }
      try {
        const { from, to, period_from, purchase_orders } = f.result;
        const r = await importReport({ file_name: f.name, from, to, period_from, purchase_orders });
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
    const stale = out.filter((f) => f.done?.stale);
    let msg = stale.length
      ? t('Upload finished, but some open POs are older than these files — see the warning under each file and upload again with earlier PO dates.')
      : t('Upload finished. The board is up to date.');
    try {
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
    setBusy(false);
    await onImported(msg);
  };

  const ready = files.some((f) => !f.error && !f.done);
  const has = files.some((f) => f.result && !f.error);

  return (
    <section className="card">
      <div className="card-head">
        <h2>{t('Upload Purchases Analysis')}</h2>
        <span className="muted small">{t('Operations only · re-uploading the same period is safe')}</span>
      </div>
      <p className="muted small">
        {t('Every day, export this from Codemax Report Center and drop it below:')}
      </p>
      <ol className="upload-needed small">
        <li>
          <strong>{t('Purchases Analysis General')}</strong> · {t('PO date from 30 days ago to today')}
          {has && <span className="ok-text"> ✓</span>}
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
                <strong>{f.name}</strong>
                {f.result?.from && <span className="muted small"> · {f.result.from === f.result.to ? f.result.from : `${f.result.from} – ${f.result.to}`}</span>}
                {!f.done && !busy && (
                  <button type="button" className="link-btn small" onClick={() => remove(i)} aria-label={t('Remove')}>✕</button>
                )}
              </div>
              {f.error && <div className={f.skipped ? 'muted small' : 'error small'}>{f.error}</div>}
              {!f.error && f.result && (
                <div className="small">
                  {t('{pos} purchase orders · {received} received ({grns} GRNs) · {outlets} branches', { ...f.result.stats, outlets: f.result.branches.length })}
                  {f.result.stats.cancelled > 0 && <span className="muted"> · {t('{n} cancelled', { n: f.result.stats.cancelled })}</span>}
                </div>
              )}
              {f.done && (
                <div className="small ok-text">
                  {t('Uploaded: {n} purchase orders ({grns} GRNs) for {outlets} outlets.', { n: f.done.purchase_orders, grns: f.done.grns, outlets: f.done.outlets })}
                  {f.done.linked > 0 && <span className="muted"> {t('{n} outlets now checked.', { n: f.done.linked })}</span>}
                  {f.done.unmatched?.length > 0 && (
                    <span className="muted"> {t('Not on the hub (skipped): {list}', { list: f.done.unmatched.join(', ') })}</span>
                  )}
                </div>
              )}
              {f.done?.stale && (
                <div className="error small">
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

      {ready && (
        <button type="button" className="btn btn-primary" onClick={checkGap} disabled={busy || reading > 0}>
          {busy ? t('Uploading…') : t('Upload and chase')}
        </button>
      )}

      {gap && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="gap-title">
            <h3 id="gap-title">{t('⚠ Missing days since the last upload')}</h3>
            <p className="small">
              {t('The last upload was on {last}. These {count} days are not in the file(s) you are about to upload: {days}.', {
                last: gap.last, count: totalMissing(gap.ranges), days: formatRanges(gap.ranges),
              })}
            </p>
            <p className="muted small">{t('POs and GRNs from those days will not reach the board until a file covering them is uploaded. Export the Purchases Analysis again with an earlier PO date from, or upload anyway.')}</p>
            <div className="danger-actions">
              <button type="button" className="btn btn-primary" onClick={() => setGap(null)} autoFocus>{t('Cancel')}</button>
              <button type="button" className="btn" onClick={upload}>{t('Upload anyway')}</button>
            </div>
          </div>
        </div>
      )}

      <div className="danger-zone">
        {!clearing ? (
          <button type="button" className="btn btn-danger" onClick={() => setClearing(true)} disabled={busy}>
            {t('Clear all uploaded data…')}
          </button>
        ) : (
          <form className="danger-confirm" onSubmit={clearAll}>
            <p className="small">
              <strong>{t('This deletes every purchase order, GRN, check, chase message and upload — for all outlets. It cannot be undone.')}</strong>{' '}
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
