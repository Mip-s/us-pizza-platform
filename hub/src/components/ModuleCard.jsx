import { Link } from 'react-router-dom';
import { t } from '../i18n.js';

// One dashboard button. Live modules open their own site; others open the placeholder page.
// stat: the live line under the description ({ level, text } from cardStats.js), e.g. "2 urgent faults".
export default function ModuleCard({ module, stat, children }) {
  const live = Boolean(module.url);
  const body = (
    <>
      <div className="card-top">
        <div className="icon">{module.icon}</div>
        {/* 12/10: no "Live" badge any more (every card is live) — the badge now only flags a card that needs you */}
        {!live ? (
          <span className="badge soon">{t('Coming soon')}</span>
        ) : stat?.level === 'red' ? (
          <span className="badge attn">{t('Needs attention')}</span>
        ) : stat?.level === 'amber' ? (
          <span className="badge warn">{t('Warning')}</span>
        ) : null}
      </div>
      <h2>{t(module.name)}</h2>
      <p>{t(module.desc)}</p>
      {stat && (
        <div className={`card-stat stat-${stat.level}`}>
          <span className={`dot dot-${stat.level}`} aria-hidden="true" />
          <span>{stat.text}</span>
        </div>
      )}
      {children}
      <span className="open">{live ? t('Open dashboard →') : t('Preview →')}</span>
    </>
  );

  return live ? (
    <a className="card" href={module.url}>
      {body}
    </a>
  ) : (
    <Link className="card is-soon" to={`/${module.key}`}>
      {body}
    </Link>
  );
}
