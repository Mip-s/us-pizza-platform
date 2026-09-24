import { Link, Outlet } from 'react-router-dom';
import { useAuth, ROLE_LABELS } from '../auth.jsx';

// Page frame: brand header (with signed-in user + sign out) and footer.
export default function Layout() {
  const { user, profile, signOut } = useAuth();
  const name = profile?.full_name || user?.email || '';

  return (
    <div className="wrap">
      <header className="hub-header">
        <div className="brand">
          <Link to="/">
            <img src="/logo.jpeg" alt="US Pizza" />
          </Link>
          <div>
            <div className="eyebrow">Operations Hub</div>
            <h1>
              US Pizza <span>Operations</span>
            </h1>
          </div>
        </div>
        <div className="user-badge">
          <div className="user-avatar" aria-hidden="true">{name.charAt(0).toUpperCase() || '?'}</div>
          <div className="user-text">
            <strong>{name}</strong>
            <small>{ROLE_LABELS[profile?.role] || ''}</small>
          </div>
          <Link to="/account/password" className="logout-button account-link" title="Change password">
            Change password
          </Link>
          <button type="button" className="logout-button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>
      <main>
        <Outlet />
      </main>
      <footer>US Pizza Operations</footer>
    </div>
  );
}
