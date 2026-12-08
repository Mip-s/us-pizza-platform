import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { supabase, signOutHere } from './supabase.js';
import { setLang, syncLangFromProfile } from './i18n.js';

// Roles that can sign in to the hub. What each role SEES is decided per section:
//   - dashboard cards: `allowedRoles` in modules.jsx
//   - HOD outlet health: HOD_ROLES below (and HOD_ROLES in worker/hod.js)
export const HUB_ROLES = ['operations_team', 'area_manager', 'outlet_manager', 'customer_service', 'technician', 'central_kitchen'];
// HOD outlet health (the main hub view) is for the HOD / operations team only.
export const HOD_ROLES = ['operations_team'];

// The fixed admin account: signs in like everyone else, but only manages users (no profile row needed).
// Keep in sync with ADMIN_EMAILS in worker/admin.js
export const ADMIN_EMAILS = ['admin@uspizza.com'];
export const isAdminEmail = (email) => ADMIN_EMAILS.includes(String(email || '').toLowerCase());

// No allowedRoles = nobody (fail closed), so a new role never sees cards by accident.
export const canSeeModule = (module, role) => Boolean(module.allowedRoles?.includes(role));

export const ROLE_LABELS = {
  operations_team: 'Operations Team',
  area_manager: 'Area Manager',
  outlet_manager: 'Outlet Manager',
  customer_service: 'Customer Service',
  technician: 'Technician',
  central_kitchen: 'Central Kitchen',
  admin: 'Administrator',
};

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

// status: 'loading' | 'signed_out' | 'denied' | 'ready'
export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null, profile: null });

  const loadProfile = useCallback(async (session) => {
    if (!session) {
      setState({ status: 'signed_out', user: null, profile: null });
      return;
    }
    if (isAdminEmail(session.user.email)) {
      setState({ status: 'ready', user: session.user, profile: { full_name: 'Admin', role: 'admin' } });
      return;
    }
    const { data, error } = await supabase
      .from('profiles')
      .select('full_name, role, preferred_language')
      .eq('user_id', session.user.id)
      .maybeSingle();
    if (error) console.error('profile load failed:', error.message);
    const profile = data || null;
    syncLangFromProfile(profile?.preferred_language); // screens follow the saved setting on every device
    setState({
      status: profile && HUB_ROLES.includes(profile.role) ? 'ready' : 'denied',
      user: session.user,
      profile,
    });
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => loadProfile(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      // Token refreshes don't change who is signed in; skip re-checking the profile.
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
        // Defer: Supabase recommends not awaiting other calls inside this callback.
        setTimeout(() => loadProfile(session), 0);
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [loadProfile]);

  const signIn = (email, password) => supabase.auth.signInWithPassword({ email, password });
  // 'local' = this device only (the default would end the session on every device, incl. phones)
  const signOut = () => signOutHere(); // also takes this device off their alerts (12/10)
  // Language for the screens (hub + every module, via i18n.js) and for messages the user receives
  // (e.g. GRN chases). Saved with a database function: users can't edit their profile directly.
  const setLanguage = async (lang) => {
    setLang(lang); // switch the screens straight away
    const { error } = await supabase.rpc('set_my_language', { p_language: lang || null });
    if (error) throw new Error(error.message);
    setState((s) => ({ ...s, profile: s.profile ? { ...s.profile, preferred_language: lang || null } : s.profile }));
  };

  return <AuthContext.Provider value={{ ...state, signIn, signOut, setLanguage }}>{children}</AuthContext.Provider>;
}
