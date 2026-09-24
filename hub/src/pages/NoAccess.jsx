import { useAuth } from '../auth.jsx';

// Signed in, but the account has no (known) role in profiles.
export default function NoAccess() {
  const { user, signOut } = useAuth();

  return (
    <div className="login-shell">
      <div className="login-card">
        <img src="/logo.jpeg" alt="US Pizza" className="login-logo" />
        <div className="eyebrow">Operations Hub</div>
        <h1 className="login-title">No access</h1>
        <p className="login-subtitle">
          {user?.email} doesn't have a role yet. Ask the operations team to set up your account.
        </p>
        <button type="button" className="secondary-button" onClick={signOut}>
          Sign out
        </button>
      </div>
    </div>
  );
}
