import { useAuth } from '../auth.jsx';
import { t } from '../i18n.js';

// Signed in, but the account has no (known) role in profiles.
export default function NoAccess() {
  const { user, signOut } = useAuth();

  return (
    <div className="login-shell">
      <div className="login-card">
        <img src="/logo.jpeg" alt="US Pizza" className="login-logo" />
        <div className="eyebrow">{t('Operations Hub')}</div>
        <h1 className="login-title">{t('No access')}</h1>
        <p className="login-subtitle">
          {t("{email} doesn't have a role yet. Ask the operations team to set up your account.", { email: user?.email })}
        </p>
        <button type="button" className="secondary-button" onClick={signOut}>
          {t('Sign out')}
        </button>
      </div>
    </div>
  );
}
