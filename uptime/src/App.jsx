import React, { useState, useEffect, useCallback, useRef } from 'react';
import './App.css';
import { t, useLang, syncLangFromProfile } from './i18n';
import { supabase, hubHome } from './lib/env';
import { clearCache } from './sticky';
import Login from './components/Login';
import Dashboard from './components/Dashboard';
import RedirectToHub from './components/RedirectToHub';

// Fetch the signed-in user's role (and outlet assignments, if any) from the DB.
const loadProfile = async (userId) => {
  const { data, error } = await supabase
    .from('profiles')
    .select('role, full_name, preferred_language')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    console.error('Error loading profile:', error);
    return { profile: null, status: 'error' };
  }
  syncLangFromProfile(data?.preferred_language); // same language as the hub
  return { profile: data, status: data ? 'ok' : 'none' };
};

// Top-level App: manages the auth session and the signed-in user's profile/role,
// showing the Login screen until both are available.
export default function App() {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  // 'loading' | 'ok' | 'none' (signed in but no profile row, e.g. the admin account) | 'error' (lookup failed)
  const [profileStatus, setProfileStatus] = useState('loading');
  const [authLoading, setAuthLoading] = useState(true);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState('');
  useLang(); // re-render everything when the language changes

  const loadedFor = useRef(null); // user id whose profile is loaded (or loading)
  const applyProfile = useCallback(async (userId) => {
    loadedFor.current = userId;
    setProfileStatus('loading');
    const r = await loadProfile(userId);
    if (loadedFor.current !== userId) return; // signed out / switched user meanwhile
    setProfile(r.profile);
    setProfileStatus(r.status);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      setSession(session);
      if (session?.user) await applyProfile(session.user.id);
      setAuthLoading(false);
    });

    // No awaited Supabase calls inside this callback: it runs while supabase-js holds its auth lock, and a query
    // here waits for that same lock (can hang on "Loading your access profile…"). Defer the lookup instead, and
    // skip it when only the token was refreshed for the same user.
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
      const userId = newSession?.user?.id || null;
      if (!userId) {
        loadedFor.current = null;
        setProfile(null);
        setProfileStatus('loading');
      } else if (userId !== loadedFor.current) {
        setTimeout(() => applyProfile(userId), 0);
      }
    });

    return () => {
      authListener.subscription.unsubscribe();
    };
  }, [applyProfile]);

  const handleLogin = async (email, password) => {
    setLoginLoading(true);
    setLoginError('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setLoginError(error.message);
    }
    setLoginLoading(false);
  };

  const handleLogout = async () => {
    // 12/10: also take THIS device off the signed-out person's alerts (shared outlet phones): delete its row in
    // push_subscriptions while still signed in. The browser subscription stays, so the next person to sign in is
    // linked to it by the hub. Best effort, never holds up signing out for more than ~3 s.
    try {
      const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
      const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await Promise.race([
          supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      }
    } catch (err) {
      console.warn('alerts cleanup on sign-out failed:', err.message);
    }
    clearCache(); // this device's saved page data (9/12)
    await supabase.auth.signOut({ scope: 'local' }); // this device only
  };

  if (authLoading) {
    return (
      <div className="dashboard-shell">
        <div className="empty-state" style={{ marginTop: 80 }}>
          <div className="loading-spinner" />
          <div>{t('Checking session…')}</div>
        </div>
      </div>
    );
  }

  if (!session) {
    return <Login onLogin={handleLogin} loading={loginLoading} errorMessage={loginError} />;
  }

  // Signed in but no profile row here (the admin account, or a user not set up yet): the hub decides what to show
  // (admin -> user management, no role -> its own "no access" page). The hub never sends anyone back to a module
  // they can't open, so this can't loop. Plain link as a fallback if the redirect is blocked.
  if (profileStatus === 'none') {
    return <RedirectToHub hubHome={hubHome} />;
  }

  if (profileStatus === 'error') {
    return (
      <div className="dashboard-shell">
        <div className="empty-state" style={{ marginTop: 80 }}>
          <div>
            {t('Could not load your access profile. Check your connection and try again.')}
          </div>
          <div style={{ marginTop: 16 }}>
            <button className="logout-button" onClick={() => applyProfile(session.user.id)}>
              {t('Try again')}
            </button>
            <button className="logout-button" onClick={handleLogout}>
              {t('Sign out')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="dashboard-shell">
        <div className="empty-state" style={{ marginTop: 80 }}>
          <div className="loading-spinner" />
          <div>{t('Loading your access profile…')}</div>
        </div>
      </div>
    );
  }

  return <Dashboard session={session} profile={profile} onLogout={handleLogout} />;
}
