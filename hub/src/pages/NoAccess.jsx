import { useAuth } from '../auth.jsx';
import { MODULES } from '../modules.jsx';

// Signed in, but not operations team (e.g. outlet / area manager).
// Point them to the uptime monitor, which they can use directly.
export default function NoAccess() {
  const { user, signOut } = useAuth();
  const uptime = MODULES.find((m) => m.key === 'uptime');

  return (
    <div className="login-shell">
      <div className="login-card">
        <img src="/logo.jpeg" alt="US Pizza" className="login-logo" />
        <div className="eyebrow">Operations Hub</div>
        <h1 className="login-title">No access</h1>
        <p className="login-subtitle">
          {user?.email} isn't an operations team account. The Operations Hub is for the operations team only.
        </p>
        {uptime?.url && (
          <a className="login-button as-link" href={uptime.url}>
            Go to POS Uptime Monitor
          </a>
        )}
        <button type="button" className="secondary-button" onClick={signOut}>
          Sign out
        </button>
      </div>
    </div>
  );
}
