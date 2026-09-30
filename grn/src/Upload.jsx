import { useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import { detect, parseGrn, parseMovement, parseBalance, movementTypes, defaultCountTypes } from './importers.js';
import { importReport } from './data.js';
import { t } from './i18n.js';

// Operations: upload Codemax Report Center exports (.xlsx). The file is read here in the browser;
// only the rows we need are sent to the Worker (worker/import.js).
const KIND_LABEL = {
  grn: 'GRN Report Summary',
  movement: 'Stock Movement Details',
  balance: 'Stock Balance',
};
const SAVED_TYPES = 'grn.countTypes'; // the movement types this browser last used as "stock count"

const savedTypes = () => {
  try {
    return JSON.parse(localStorage.getItem(SAVED_TYPES) || 'null');
  } catch {
    return null;
  }
};

function parse(kind, rows, countTypes) {
  if (kind === 'grn') return parseGrn(rows);
  if (kind === 'balance') return parseBalance(rows);
  return parseMovement(rows, countTypes);
}

export default function Upload({ onImported }) {
  const [files, setFiles] = useState([]); // { name, kind, rows, types, countTypes, result, error, done }
  const [busy, setBusy] = useState(false);

  const pick = async (e) => {
    const list = [...e.target.files];
    e.target.value = '';
    const read = await Promise.all(
      list.map(async (file) => {
        try {
          const rows = await readSheet(file);
          const kind = detect(rows);
          if (!kind) return { name: file.name, error: t('Not a report this board understands (GRN Report Summary, Stock Movement Details or Stock Balance).') };
          let types = null;
          let countTypes = [];
          if (kind === 'movement') {
            types = movementTypes(rows);
            const saved = (savedTypes() || []).filter((k) => k in types);
            countTypes = saved.length ? saved : defaultCountTypes(types);
          }
          return { name: file.name, kind, rows, types, countTypes, result: parse(kind, rows, countTypes) };
        } catch (err) {
          return { name: file.name, error: t("Couldn't read this file: {error}", { error: err.message }) };
        }
      })
    );
    // The same export picked twice (or saved under two names) is only uploaded once
    const seen = new Map();
    for (const f of read) {
      if (f.error) continue;
      const key = JSON.stringify(f.rows);
      if (seen.has(key)) {
        f.error = t('Same content as {name} — skipped.', { name: seen.get(key) });
        f.skipped = true;
      } else seen.set(key, f.name);
    }
    setFiles(read);
  };

  const toggleType = (i, type) =>
    setFiles((fs) =>
      fs.map((f, j) => {
        if (j !== i) return f;
        const countTypes = f.countTypes.includes(type) ? f.countTypes.filter((x) => x !== type) : [...f.countTypes, type];
        try {
          localStorage.setItem(SAVED_TYPES, JSON.stringify(countTypes));
        } catch {
          /* private mode */
        }
        return { ...f, countTypes, result: parse(f.kind, f.rows, countTypes) };
      })
    );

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
        const { kind, from, to, branches, storages, deliveries, submissions } = f.result;
        const r = await importReport({ file_name: f.name, kind, from, to, branches, storages, deliveries, submissions });
        out.push({ ...f, done: r });
        any = true;
      } catch (err) {
        out.push({ ...f, error: t('Upload failed: {error}', { error: err.message }) });
      }
    }
    setFiles(out);
    setBusy(false);
    if (any) await onImported(t('Upload finished. The board is up to date.'));
  };

  const ready = files.some((f) => !f.error && !f.done);

  return (
    <section className="card">
      <div className="card-head">
        <h2>{t('Upload Codemax reports')}</h2>
        <span className="muted small">{t('Operations only · re-uploading the same period is safe')}</span>
      </div>
      <p className="muted small">
        {t('Report Center → export to Excel: GRN Report Summary (goods receive), Stock Movement Details (Finished Goods, Semi FG and Raw Materials — stock counts) and Stock Balance (links Codemax branches to outlets). Several files at once is fine.')}
      </p>
      <label className="btn upload-pick">
        <input type="file" accept=".xlsx" multiple onChange={pick} hidden />
        {t('Choose .xlsx files…')}
      </label>

      {files.length > 0 && (
        <ul className="upload-list">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className={f.skipped ? 'is-skipped' : f.error ? 'is-error' : f.done ? 'is-done' : ''}>
              <div className="upload-head">
                <strong>{f.name}</strong>
                {f.kind && <span className="muted small"> · {t(KIND_LABEL[f.kind])}</span>}
                {f.result?.from && <span className="muted small"> · {f.result.from === f.result.to ? f.result.from : `${f.result.from} – ${f.result.to}`}</span>}
              </div>
              {f.error && <div className={f.skipped ? 'muted small' : 'error small'}>{f.error}</div>}
              {!f.error && f.result?.stats?.dupes > 0 && (
                <div className="small late-text">{t('{n} repeated rows in this file ignored.', { n: f.result.stats.dupes })}</div>
              )}
              {!f.error && f.kind === 'grn' && (
                <div className="small">{t('{grns} GRNs for {deliveries} deliveries · {outlets} outlets', { grns: f.result.stats.grns, deliveries: f.result.stats.deliveries, outlets: f.result.branches.length })}</div>
              )}
              {!f.error && f.kind === 'balance' && (
                <div className="small">{t('Links {n} Codemax branches to outlets (the balances themselves are not checked).', { n: f.result.branches.length })}</div>
              )}
              {!f.error && f.kind === 'movement' && (
                <>
                  <div className="small">
                    {t('Which movement types are stock counts?')}{' '}
                    <span className="muted">{t('(ticked = counted; your choice is remembered)')}</span>
                  </div>
                  <div className="chip-set">
                    {Object.entries(f.types)
                      .sort((a, b) => b[1] - a[1])
                      .map(([type, n]) => (
                        <label key={type} className={`chip-toggle ${f.countTypes.includes(type) ? 'on' : ''}`}>
                          <input type="checkbox" checked={f.countTypes.includes(type)} onChange={() => toggleType(i, type)} disabled={busy || Boolean(f.done)} />
                          {type} <span className="muted">({n})</span>
                        </label>
                      ))}
                  </div>
                  <div className="small">
                    {f.result.submissions.length
                      ? t('{n} stock counts found across {outlets} outlets', { n: f.result.submissions.length, outlets: f.result.storages.length })
                      : <span className="late-text">{t('No stock counts in this file with the ticked types — tick the type Codemax uses for a stock take.')}</span>}
                  </div>
                </>
              )}
              {f.done && (
                <div className="small ok-text">
                  {t('Uploaded: {n} rows for {outlets} outlets.', { n: f.done.submissions + f.done.deliveries, outlets: f.done.outlets })}
                  {f.done.unmatched?.length > 0 && (
                    <span className="late-text"> {t('Not linked to an outlet (skipped): {list}', { list: f.done.unmatched.join(', ') })}</span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {ready && (
        <button type="button" className="btn btn-primary" onClick={upload} disabled={busy}>
          {busy ? t('Uploading…') : t('Upload')}
        </button>
      )}
    </section>
  );
}
