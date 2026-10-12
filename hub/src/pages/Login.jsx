import { useEffect, useState } from 'react';
import { useAuth } from '../auth.jsx';
import { setLang, t } from '../i18n.js';
import LangSelect from '../components/LangSelect.jsx';

export default function Login() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [forgot, setForgot] = useState(false);

  useEffect(() => {
    document.title = `${t('Sign in')} · US Pizza ${t('Operations')}`;
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const { error: err } = await signIn(email.trim(), password);
    if (err) {
      setError(err.message === 'Invalid login credentials' ? t('Wrong email or password.') : err.message);
      setBusy(false);
    }
    // On success the AuthProvider switches the app to the hub.
  };

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={submit}>
        <LangSelect onChange={setLang} className="lang-select login-lang" />
        <img src="/logo.jpeg" alt="US Pizza" className="login-logo" />
        <div className="eyebrow">{t('Operations Hub')}</div>
        <h1 className="login-title">
          US Pizza <span>{t('Operations')}</span>
        </h1>
        <p className="login-subtitle">{t('Sign in with your operations team account.')}</p>

        {error && <div className="login-error" role="alert">{error}</div>}

        <label className="login-label" htmlFor="email">{t('Email')}</label>
        <input
          id="email"
          type="email"
          className="login-input"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          required
        />

        <label className="login-label" htmlFor="password">{t('Password')}</label>
        <input
          id="password"
          type="password"
          className="login-input"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />

        <button type="submit" className="login-button" disabled={busy}>
          {busy ? t('Signing in…') : t('Sign in')}
        </button>

        {/* 12/10: no self-service reset (the @uspizza.com logins aren't necessarily real mailboxes) — the admin
            sets a new password on the Users page, then the person can change it themselves. */}
        <button type="button" className="login-forgot" aria-expanded={forgot} onClick={() => setForgot((v) => !v)}>
          {t('Forgot password?')}
        </button>
        {forgot && (
          <p className="login-forgot-help" role="status">
            {t('Ask the operations team to set a new password for you. Once you are signed in, you can change it under "Change password".')}
          </p>
        )}
      </form>
    </div>
  );
}
