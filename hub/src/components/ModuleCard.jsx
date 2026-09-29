import { Link } from 'react-router-dom';
import { t } from '../i18n.js';

// One dashboard button. Live modules open their own site; others open the placeholder page.
// Later: a small stats line (e.g. "3 outlets down") can be passed in as `children`.
export default function ModuleCard({ module, children }) {
  const live = Boolean(module.url);
  const body = (
    <>
      <div className="card-top">
        <div className="icon">{module.icon}</div>
        <span className={`badge ${live ? 'live' : 'soon'}`}>{live ? t('Live') : t('Coming soon')}</span>
      </div>
      <h2>{t(module.name)}</h2>
      <p>{t(module.desc)}</p>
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
