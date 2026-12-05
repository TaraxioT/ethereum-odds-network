import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { Announcer, announce } from './components/Announcer';
import { EnsName } from './components/EnsName';
import { IdentityDisc } from './components/IdentityDisc';
import { useSession } from './lib/session';
import { loadConfig } from './live/wallet';

export function Mark() {
  return (
    <svg width="30" height="14" viewBox="0 0 30 14" aria-hidden="true" className="mark-glyph">
      <path d="M0 7h18" stroke="var(--offer)" strokeWidth="2" />
      <path d="M19 7h11" stroke="var(--other)" strokeWidth="2" />
      <path d="M18.5 0v14" stroke="var(--text-1)" />
    </svg>
  );
}

function SessionArea() {
  const { me, loading, signOut } = useSession();
  const loc = useLocation();
  if (loading) return <span className="session" data-state="loading" />;
  if (!me?.user) {
    return (
      <Link className="session-signin" to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} data-action="open-sign-in" aria-label="Sign in">
        Sign in
      </Link>
    );
  }
  const user = me.user;
  return (
    <span className="session" data-state="signed-in">
      <IdentityDisc name={user.ensName} kind={user.kind} record={me.profile?.record ?? null} size={26} />
      <EnsName name={user.ensName} />
      <button
        type="button"
        className="link-button"
        data-action="sign-out"
        aria-label={`Sign out ${user.ensName}`}
        onClick={async () => {
          await signOut();
          announce(`Signed out ${user.ensName}`);
        }}
      >
        Sign out
      </button>
    </span>
  );
}

/** "Sepolia · live" or "Sepolia · fixtures", from GET /api/config. */
function DataMode() {
  const [mode, setMode] = useState<string | null>(null);
  useEffect(() => {
    void loadConfig().then((c) => setMode(c?.data ?? null));
  }, []);
  return <span data-state={mode ?? 'loading'}>Sepolia{mode ? ` · ${mode}` : ''}</span>;
}

export function AppShell() {
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <Link to="/" className="mark" aria-label="Ethereum Odds Network: go to the board" data-action="nav-board">
          <Mark />
          <span>Ethereum Odds Network</span>
        </Link>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end data-action="nav-board" aria-label="Show the board">
            Board
          </NavLink>
          <NavLink to="/new" data-action="nav-new-offer" aria-label="Make an offer">
            New offer
          </NavLink>
          <NavLink to="/fleet" data-action="nav-fleet" aria-label="Show the fleet of agents">
            Fleet
          </NavLink>
          <NavLink to="/agents/connect" data-action="nav-connect" aria-label="Bring your agent">
            Bring your agent
          </NavLink>
          <NavLink to="/design" data-action="nav-design" aria-label="Show the design system">
            Design
          </NavLink>
        </nav>
        <SessionArea />
      </header>
      <main id="main" className="main">
        <Outlet />
      </main>
      <footer className="foot">
        <DataMode />
        <span>Odds are shown only in money. Every name is an ENS name under odds-zzcvgh.eth.</span>
      </footer>
      <Announcer />
    </div>
  );
}
