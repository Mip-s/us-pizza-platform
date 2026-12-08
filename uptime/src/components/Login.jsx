import React, { useState } from 'react';
import logo from '../logo.jpeg';
import { t, setLang } from '../i18n';
import LangSelect from './LangSelect';

// Login screen shown when there is no active session
export default function Login({ onLogin, loading, errorMessage }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const handleSubmit = (e) => {
    e.preventDefault();
    onLogin(email, password);
  };

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={handleSubmit}>
        <LangSelect onChange={setLang} />
        <img src={logo} alt="US Pizza" className="login-logo" />
        <div className="eyebrow"><span className="live-dot" /> {t('Live operations')}</div>
        <h1 className="login-title">US Pizza <span>{t('Operations')}</span></h1>
        <p className="login-subtitle">{t('Sign in with your admin or manager account.')}</p>

        {errorMessage && <div className="login-error">{errorMessage}</div>}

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

        <button type="submit" className="login-button" disabled={loading}>
          {loading ? t('Signing in…') : t('Sign in')}
        </button>
      </form>
    </div>
  );
}
