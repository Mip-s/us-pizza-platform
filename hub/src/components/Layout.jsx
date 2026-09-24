import { Link, Outlet } from 'react-router-dom';

// Page frame: brand header + footer. Later: user name + sign-out button go in the header.
export default function Layout() {
  return (
    <div className="wrap">
      <header className="hub-header">
        <Link to="/">
          <img src="/logo.jpeg" alt="US Pizza" />
        </Link>
        <div>
          <div className="eyebrow">Operations Hub</div>
          <h1>
            US Pizza <span>Operations</span>
          </h1>
        </div>
      </header>
      <main>
        <Outlet />
      </main>
      <footer>US Pizza Operations</footer>
    </div>
  );
}
