import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../supabase.js';
import { useAuth } from '../auth.jsx';

const MIN_LENGTH = 8;

// Signed-in user changes their own password. The current password is checked first, so someone
// using an unlocked, signed-in phone can't take over the account. Same login for hub + uptime.
export default function ChangePassword() {
  const { user } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    document.title = 'Change password · US Pizza Operations';
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (next.length < MIN_LENGTH) return setError(`New password must be at least ${MIN_LENGTH} characters.`);
    if (next !== confirm) return setError("New passwords don't match.");
    if (next === current) return setError('New password must be different from the current one.');

    setBusy(true);
    // 1) Check the current password
    const { error: authErr } = await supabase.auth.signInWithPassword({ email: user.email, password: current });
    if (authErr) {
      setBusy(false);
      return setError(authErr.message === 'Invalid login credentials' ? 'Current password is wrong.' : authErr.message);
    }
    // 2) Set the new one
    const { error: updErr } = await supabase.auth.updateUser({ password: next });
    setBusy(false);
    if (updErr) return setError(updErr.message);
    setDone(true);
    setCurrent('');
    setNext('');
    setConfirm('');
  };

  return (
    <div className="account-wrap">
      <form className="login-card account-card" onSubmit={submit}>
        <div className="eyebrow">Account</div>
        <h1 className="login-title">Change password</h1>
        <p className="login-subtitle">{user?.email} · works for the hub and the POS Uptime Monitor.</p>

        {done && (
          <div className="form-success" role="status">
            Password changed. Use the new password next time you sign in.
          </div>
        )}
        {error && <div className="login-error" role="alert">{error}</div>}

        <label className="login-label" htmlFor="current">Current password</label>
        <input id="current" type="password" className="login-input" autoComplete="current-password" required
          value={current} onChange={(e) => setCurrent(e.target.value)} />

        <label className="login-label" htmlFor="new">New password</label>
        <input id="new" type="password" className="login-input" autoComplete="new-password" required minLength={MIN_LENGTH}
          value={next} onChange={(e) => setNext(e.target.value)} />
        <small className="field-hint">At least {MIN_LENGTH} characters.</small>

        <label className="login-label" htmlFor="confirm">Confirm new password</label>
        <input id="confirm" type="password" className="login-input" autoComplete="new-password" required
          value={confirm} onChange={(e) => setConfirm(e.target.value)} />

        <button type="submit" className="login-button" disabled={busy}>
          {busy ? 'Saving…' : 'Change password'}
        </button>
        <Link to="/" className="secondary-button as-link">← Back to Operations</Link>
      </form>
    </div>
  );
}
