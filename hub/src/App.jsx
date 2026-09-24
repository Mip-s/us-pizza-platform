import { Routes, Route } from 'react-router-dom';
import Layout from './components/Layout.jsx';
import Hub from './pages/Hub.jsx';
import ModulePage from './pages/ModulePage.jsx';

// Later: wrap these routes in an auth guard (Supabase login) and add a /login route.
export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Hub />} />
        <Route path=":moduleKey" element={<ModulePage />} />
      </Route>
    </Routes>
  );
}
