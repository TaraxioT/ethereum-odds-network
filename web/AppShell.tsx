import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { Announcer, announce } from './components/Announcer';
import { EnsName } from './components/EnsName';
import { IdentityDisc } from './components/IdentityDisc';
import { useSession } from './lib/session';
import { loadConfig } from './live/wallet';

/** The mark: a disc's rim with one bright arc and a light line leaving it. */
export function Mark() {
  return (
    <svg width="34" height="20" viewBox="0 0 34 20" aria-hidden="true" className="mark-glyph">
      <circle cx="10" cy="10" r="8" fill="none" stroke="var(--line-2)" strokeWidth="2" />
      <path d="M10 2 A8 8 0 0 1 18 10" fill="none" stroke="var(--user)" strokeWidth="2" />
      <path d="M18 10 H33" stroke="var(--user)" strokeWidth="1.5" />
      <rect x="8" y="8" width="4" height="4" fill="var(--user)" transform="rotate(45 10 10)" />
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
      <Link to={`/${user.ensName}`} className="session-me" data-action="open-my-disc" aria-label={`Open your disc: ${user.ensName}`}>
        <IdentityDisc name={user.ensName} kind={user.kind} record={me.profile?.record ?? null} size={28} />
      </Link>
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

/** "Sepolia, live" or "Sepolia, fixtures", from GET /api/config. */
function DataMode() {
  const [mode, setMode] = useState<string | null>(null);
  useEffect(() => {
    void loadConfig().then((c) => setMode(c?.data ?? null));
  }, []);
  return <span data-state={mode ?? 'loading'}>Sepolia{mode ? `, ${mode}` : ''}</span>;
}

const NAV: Array<{ to: string; end?: boolean; action: string; label: string; text: string; glyph: string }> = [
  { to: '/', end: true, action: 'nav-board', label: 'Show the Grid', text: 'Grid', glyph: 'M3 15 L9 9 L15 15 M3 9 L9 3 L15 9' },
  { to: '/titles', action: 'nav-titles', label: 'Show the titles and the Hall', text: 'Titles', glyph: 'M3 6 H15 V12 H3 Z M6 6 V12 M12 6 V12' },
  { to: '/new', action: 'nav-new-offer', label: 'Make an offer', text: 'Post odds', glyph: 'M9 3 V15 M3 9 H15' },
  { to: '/hedera', action: 'nav-hedera', label: 'Show the Hedera duel: the formula versus the AI agent', text: 'Hedera', glyph: 'M5 3 V15 M13 3 V15 M5 7 H13 M5 11 H13' },
  { to: '/fleet', action: 'nav-fleet', label: 'Show the fleet of agents', text: 'Fleet', glyph: 'M9 3 V8 M9 8 H4 V12 M9 8 H14 V12 M4 12 V15 M14 12 V15' },
  { to: '/agents/connect', action: 'nav-connect', label: 'Bring your agent', text: 'Bring your agent', glyph: 'M3 9 H8 M10 9 H15 M8 6 V12 M10 6 V12' },
];

export function AppShell() {
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="floor" aria-hidden="true" />
      <header className="top">
        <Link to="/" className="mark" aria-label="Ethereum Odds Network: go to the Grid" data-action="nav-board">
          <Mark />
          <span className="mark-word">Odds Network</span>
        </Link>
        <nav className="nav" aria-label="Main">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} {...(n.end ? { end: true } : {})} data-action={n.action} aria-label={n.label}>
              <svg className="nav-glyph" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <path d={n.glyph} fill="none" stroke="currentColor" strokeWidth="1.5" />
              </svg>
              <span>{n.text}</span>
            </NavLink>
          ))}
        </nav>
        <SessionArea />
      </header>
      <Announcer />
      <main id="main" className="main">
        <Outlet />
      </main>
      <footer className="foot">
        <DataMode />
        <span>Odds are shown only in money. Every name is an ENS name under odds-zzcvgh.eth.</span>
      </footer>
    </div>
  );
}
