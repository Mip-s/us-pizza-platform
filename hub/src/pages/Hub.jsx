import { useEffect } from 'react';
import { useAuth, HOD_ROLES, canSeeModule } from '../auth.jsx';
import { MODULES } from '../modules.jsx';
import ModuleCard from '../components/ModuleCard.jsx';
import HodPanel from '../components/HodPanel.jsx';
import { t } from '../i18n.js';

// Home: HOD Operations (outlet health) first, then one card per dashboard —
// both filtered by the signed-in user's role.
export default function Hub() {
  const { profile } = useAuth();
  const role = profile?.role;
  const modules = MODULES.filter((m) => canSeeModule(m, role));
  const showHod = HOD_ROLES.includes(role);

  useEffect(() => {
    document.title = `US Pizza ${t('Operations')}`;
  }, []);

  return (
    <>
      {showHod && <HodPanel scoped={role !== 'operations_team'} />}
      <section aria-labelledby="modules-title">
        <div className="section-head">
          <div>
            <div className="eyebrow">{t('Dashboards')}</div>
            <h2 id="modules-title">{t('Operations tools')}</h2>
          </div>
        </div>
        <div className="grid">
          {modules.map((m) => (
            <ModuleCard key={m.key} module={m} />
          ))}
        </div>
      </section>
    </>
  );
}
