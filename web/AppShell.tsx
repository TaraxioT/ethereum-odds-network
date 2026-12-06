// The shell (D59): one centred column (max 460px) that works on a phone and a
// desktop alike, with one 320px right rail (the Wire) from 1080px. A top bar
// (wordmark, the signed-in person's USDC balance, their disc) and a bottom tab
// bar inside the column at every width: Odds, Live, Post, Titles, You.

import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { formatUsd } from '../core/money';
import { IdentityDisc } from './components/IdentityDisc';
import { NowBlock } from './components/Now';
import { Wire } from './components/Wire';
import type { PeopleResponse } from '../core/api';
import { getJson } from './lib/api';
import { rememberKinds } from './lib/circuit';
import { useSession } from './lib/session';
import { loadConfig } from './live/wallet';

/** The mark (D69): the identity disc, the same drawing as /favicon.svg. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="mark-glyph">
      <circle cx="16" cy="16" r="10.5" fill="none" stroke="var(--surface-3)" strokeWidth="3" />
      <path d="M16 5.5a10.5 10.5 0 1 1-9.09 5.25" fill="none" stroke="var(--cta)" strokeWidth="3" />
      <path d="M16 11l5 5-5 5-5-5z" fill="var(--cta)" />
    </svg>
  );
}

function SessionArea() {
  const { me, loading } = useSession();
  const loc = useLocation();
  if (loading) return <span className="top-session" data-state="loading" />;
  if (!me?.user) {
    return (
      <Link className="btn btn-small" data-tone="primary" to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} data-action="open-sign-in" aria-label="Sign in">
        Sign in
      </Link>
    );
  }
  const user = me.user;
  const usdc = me.balances?.usdc;
  return (
    <span className="top-session" data-state="signed-in">
      {usdc !== undefined && (
        <span className="top-balance num" aria-label={`Your balance: ${formatUsd(usdc)} USDC`} data-balance={usdc}>
          {formatUsd(usdc)}
          <small>USDC</small>
        </span>
      )}
      <Link to={`/${user.ensName}`} className="top-me" data-action="open-my-disc" aria-label={`Open your disc: ${user.ensName}`}>
        <IdentityDisc name={user.ensName} kind={user.kind} record={me.profile?.record ?? null} size={32} />
      </Link>
    </span>
  );
}

/** "Sepolia · live" or "Sepolia · fixtures", from GET /api/config. */
function DataMode() {
  const [mode, setMode] = useState<string | null>(null);
  useEffect(() => {
    void loadConfig().then((c) => setMode(c?.data ?? null));
  }, []);
  return (
    <span className="top-mode" data-state={mode ?? 'loading'}>
      Sepolia{mode ? ` · ${mode}` : ''}
    </span>
  );
}

const TABS: Array<{ to: string; end?: boolean; action: string; label: string; text: string; glyph: string; post?: boolean }> = [
  { to: '/', end: true, action: 'nav-board', label: 'Show open odds', text: 'Odds', glyph: 'M3 15 L9 9 L15 15 M3 9 L9 3 L15 9' },
  { to: '/live', action: 'nav-live', label: 'Show live bets', text: 'Live', glyph: 'M2 9 H5 L7 4 L11 14 L13 9 H16' },
  { to: '/new', action: 'nav-new-offer', label: 'Post odds', text: 'Post', glyph: 'M9 3 V15 M3 9 H15', post: true },
  { to: '/titles', action: 'nav-titles', label: 'Show the titles, the Hall and the family', text: 'Titles', glyph: 'M3 6 H15 V12 H3 Z M6 6 V12 M12 6 V12' },
  { to: '/you', action: 'nav-you', label: 'Show your page', text: 'You', glyph: 'M9 9 m-3 0 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 M3 16 C4 12 14 12 15 16' },
];

export function AppShell() {
  const loc = useLocation();
  // Learn who is an agent once, so every ENS name can wear its identity colour.
  useEffect(() => {
    void getJson<PeopleResponse>('/api/people')
      .then((r) => rememberKinds(r.people))
      .catch(() => undefined);
  }, []);
  const floor = loc.pathname.startsWith('/bet/') || loc.pathname === '/titles' || loc.pathname === '/fleet';
  return (
    <div className="shell" data-floor={floor ? 'true' : undefined}>
      <div className="page-floor" aria-hidden="true">
        <i />
      </div>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="col">
        <header className="top">
          <Link to="/" className="mark" aria-label="Ethereum Odds Desk: go to the odds" data-action="nav-home">
            <Mark />
            <span className="mark-word">Odds Desk</span>
          </Link>
          <DataMode />
          <SessionArea />
        </header>
        <main id="main" className="main">
          <Outlet />
        </main>
        <nav className="tabs" aria-label="Main">
          {TABS.map((n) => (
            <NavLink key={n.to} to={n.to} {...(n.end ? { end: true } : {})} data-action={n.action} aria-label={n.label} className={n.post ? 'tab-post' : undefined}>
              <svg className="tab-glyph" width="20" height="20" viewBox="0 0 18 18" aria-hidden="true">
                <path d={n.glyph} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{n.text}</span>
            </NavLink>
          ))}
        </nav>
      </div>
      <Wire top={<NowBlock />} />
    </div>
  );
}
