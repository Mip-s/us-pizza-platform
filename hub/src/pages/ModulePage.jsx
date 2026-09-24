import { useEffect } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { findModule } from '../modules.jsx';

// /review, /maintenance, /grn ... : placeholder until the module is live.
// A live module's path (e.g. /uptime) redirects to its dashboard.
export default function ModulePage() {
  const { moduleKey } = useParams();
  const m = findModule(moduleKey);

  useEffect(() => {
    if (m?.url) window.location.replace(m.url);
    else if (m) document.title = `${m.name} · US Pizza Operations`;
  }, [m]);

  if (!m) return <Navigate to="/" replace />;
  if (m.url) return null;

  return (
    <div className="soon-page">
      <div className="icon">{m.icon}</div>
      <h2>{m.name}</h2>
      <p>This dashboard is still being built. {m.desc}</p>
      <Link className="back" to="/">
        ← Back to Operations
      </Link>
    </div>
  );
}
