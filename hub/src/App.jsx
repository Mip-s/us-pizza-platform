import { Routes, Route } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import { useLang } from './i18n.js';
import Users from './pages/Users.jsx';
import Layout from './components/Layout.jsx';
import Hub from './pages/Hub.jsx';
import ModulePage from './pages/ModulePage.jsx';
import Login from './pages/Login.jsx';
import NoAccess from './pages/NoAccess.jsx';
import ChangePassword from './pages/ChangePassword.jsx';
import Notifications from './pages/Notifications.jsx';

// Whole hub is behind login. What each role sees: HUB_ROLES / HOD_ROLES (auth.jsx), allowedRoles (modules.jsx).
export default function App() {
  const { status, profile } = useAuth();
  useLang(); // re-render everything when the language changes

  if (status === 'loading') return <div className="boot" aria-busy="true" />;
  if (status === 'signed_out') return <Login />;
  if (status === 'denied') return <NoAccess />;

  // The admin account only manages users
  if (profile?.role === 'admin') {
    return (
      <Routes>
        <Route element={<Layout />}>
          <Route path="account/password" element={<ChangePassword />} />
          <Route path="*" element={<Users />} />
        </Route>
      </Routes>
    );
  }

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Hub />} />
        <Route path="account/password" element={<ChangePassword />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path=":moduleKey" element={<ModulePage />} />
      </Route>
    </Routes>
  );
}
