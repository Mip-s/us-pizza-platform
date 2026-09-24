import { useEffect } from 'react';
import { MODULES } from '../modules.jsx';
import ModuleCard from '../components/ModuleCard.jsx';

// Home: one card per dashboard.
// Later: a metrics row (live outlet status, uptime %, recent alerts) goes above the grid,
// and MODULES gets filtered by the signed-in user's role (module.allowedRoles).
export default function Hub() {
  useEffect(() => {
    document.title = 'US Pizza Operations';
  }, []);

  return (
    <div className="grid">
      {MODULES.map((m) => (
        <ModuleCard key={m.key} module={m} />
      ))}
    </div>
  );
}
