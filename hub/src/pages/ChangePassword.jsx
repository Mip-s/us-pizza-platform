import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../supabase.js';
import { useAuth } from '../auth.jsx';
import { t } from '../i18n.js';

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
    document.title = `${t('Change password')} · US Pizza ${t('Operations')}`;
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (next.length < MIN_LENGTH) return setError(t('New password must be at least {n} characters.', { n: MIN_LENGTH }));
    if (next !== confirm) return setError(t("New passwords don't match."));
    if (next === current) return setError(t('New password must be different from the current one.'));

    setBusy(true);
    // 1) Check the current password
    const { error: authErr } = await supabase.auth.signInWithPassword({ email: user.email, password: current });
    if (authErr) {
      setBusy(false);
      return setError(authErr.message === 'Invalid login credentials' ? t('Current password is wrong.') : authErr.message);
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
        <div className="eyebrow">{t('Account')}</div>
        <h1 className="login-title">{t('Change password')}</h1>
        <p className="login-subtitle">{t('{email} · works for the hub and the POS Uptime Monitor.', { email: user?.email })}</p>

        {done && (
          <div className="form-success" role="status">
            {t('Password changed. Use the new password next time you sign in.')}
          </div>
        )}
        {error && <div className="login-error" role="alert">{error}</div>}

        <label className="login-label" htmlFor="current">{t('Current password')}</label>
        <input id="current" type="password" className="login-input" autoComplete="current-password" required
          value={current} onChange={(e) => setCurrent(e.target.value)} />

        <label className="login-label" htmlFor="new">{t('New password')}</label>
        <input id="new" type="password" className="login-input" autoComplete="new-password" required minLength={MIN_LENGTH}
          value={next} onChange={(e) => setNext(e.target.value)} />
        <small className="field-hint">{t('At least {n} characters.', { n: MIN_LENGTH })}</small>

        <label className="login-label" htmlFor="confirm">{t('Confirm new password')}</label>
        <input id="confirm" type="password" className="login-input" autoComplete="new-password" required
          value={confirm} onChange={(e) => setConfirm(e.target.value)} />

        <button type="submit" className="login-button" disabled={busy}>
          {busy ? t('Saving…') : t('Change password')}
        </button>
        <Link to="/" className="secondary-button as-link">{t('← Back to Operations')}</Link>
      </form>
    </div>
  );
}
