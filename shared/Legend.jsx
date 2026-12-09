// "What do these mean?" (9/12): a small fold-out that explains an app's colours and words in plain language.
// Copied into each app by scripts/sync-shared.mjs: edit this file, never the copies.
// items: [{ color: 'red' | 'amber' | 'green' | 'blue' | 'grey', label, text }] — label/text already translated by the
// app (so its own strings.js holds them); note: an optional line under the list.
import { t } from './i18n.js';

const COLORS = { red: '#d64545', amber: '#e08a00', green: '#2e9e5b', blue: '#3b7dd8', grey: '#9aa0a6' };

export default function Legend({ items, note, className = '' }) {
  return (
    <details className={`ops-legend ${className}`} style={{ margin: '8px 0 12px', fontSize: '0.9em' }}>
      <summary style={{ cursor: 'pointer', opacity: 0.8, width: 'fit-content' }}>ⓘ {t('What do these mean?')}</summary>
      <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'grid', gap: 6 }}>
        {items.map((it) => (
          <li key={it.label} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
            {it.color && (
              <span aria-hidden="true" style={{ flex: '0 0 auto', width: 10, height: 10, borderRadius: '50%', background: COLORS[it.color] || it.color, display: 'inline-block' }} />
            )}
            <span>
              <strong>{it.label}</strong> · {it.text}
            </span>
          </li>
        ))}
      </ul>
      {note && <p style={{ margin: '8px 0 0', opacity: 0.8 }}>{note}</p>}
    </details>
  );
}
