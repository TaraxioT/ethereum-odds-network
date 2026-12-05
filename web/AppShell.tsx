import { NavLink, Outlet } from 'react-router';
import { ANNOUNCER_ID } from './announce';

export function AppShell() {
  return (
    <div className="shell">
      <header className="shell-header">
        <NavLink to="/" className="brand" aria-label="Go to the board">
          Ethereum Odds Network
        </NavLink>
        <nav aria-label="Main">
          <NavLink to="/" end data-action="nav-board" aria-label="Show the board">
            Board
          </NavLink>
          <NavLink to="/design" data-action="nav-design" aria-label="Show the design system">
            Design
          </NavLink>
        </nav>
      </header>
      <main className="shell-main">
        <Outlet />
      </main>
      <div id={ANNOUNCER_ID} className="visually-hidden" aria-live="polite" aria-atomic="true" />
    </div>
  );
}
