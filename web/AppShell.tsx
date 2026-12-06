// The shell, v5 (D81, prototypes/v5): X-style. From 1080px a left nav (Odds,
// Live, Cup, Titles, Agents, You, and POST ODDS), a 600px feed and a 340px
// right rail (Live now, the Cup, Markets, the Wire). On a phone one column, a
// top bar (wordmark, Cup, Agents, your disc) and the bottom tab bar: Odds,
// Live, Post, Titles, You; the rail's Wire shows as a notice above the tabs.
// Each nav button is drawn once (the left nav or the tab bar, never both), so
// every data-action is unique on the page.

import { useEffect, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { formatUsd } from '../core/money';
import type { PeopleResponse } from '../core/api';
import { EnsName } from './components/EnsName';
import { IdentityDisc } from './components/IdentityDisc';
import { CupBox, LiveNowBox, MarketsBox } from './components/v5/Rail';
import { Wire } from './components/Wire';
import { getJson } from './lib/api';
import { BoardProvider } from './lib/board';
import { rememberKinds } from './lib/circuit';
import { useMedia, WIDE } from './lib/media';
import { useSession } from './lib/session';

/** The mark (D81): a cyan ring around a white ring, as in the prototypes. */
export function Mark() {
  return <span className="mark" aria-hidden="true" />;
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const ICONS: Record<string, ReactNode> = {
  odds: (
    <>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
  live: <path d="M2 12h4l3-7 5 14 3-7h5" />,
  cup: (
    <>
      <path d="M7 4h10v5a5 5 0 0 1-10 0V4z" />
      <path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4M12 14v4M8 20h8" />
    </>
  ),
  titles: (
    <>
      <rect x="2" y="9" width="20" height="6" rx="1" />
      <circle cx="12" cy="12" r="5" fill="var(--void)" />
      <circle cx="12" cy="12" r="1.6" />
    </>
  ),
  agents: (
    <>
      <circle cx="12" cy="5" r="2.5" />
      <circle cx="5" cy="19" r="2.5" />
      <circle cx="19" cy="19" r="2.5" />
      <path d="M12 7.5V12M12 12H5v4.5M12 12h7v4.5" />
    </>
  ),
  you: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  post: <path d="M12 5v14M5 12h14" />,
};

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      {ICONS[name]}
    </svg>
  );
}

interface NavItem {
  to: string;
  end?: boolean;
  action: string;
  label: string;
  text: string;
  icon: keyof typeof ICONS;
}

const NAV: NavItem[] = [
  { to: '/', end: true, action: 'nav-board', label: 'Show open odds', text: 'Odds', icon: 'odds' },
  { to: '/live', action: 'nav-live', label: 'Show live bets', text: 'Live', icon: 'live' },
  { to: '/cup', action: 'nav-cup', label: 'Show the Agentic Markets Cup', text: 'Cup', icon: 'cup' },
  { to: '/titles', action: 'nav-titles', label: 'Show the titles and the Hall: beat the desk', text: 'Titles', icon: 'titles' },
  { to: '/agents', action: 'nav-fleet', label: "Show the desk's agents: departments, workers and the pruned", text: 'Agents', icon: 'agents' },
  { to: '/you', action: 'nav-you', label: 'Show your page', text: 'You', icon: 'you' },
];
const TABS = ['nav-board', 'nav-live', 'nav-titles', 'nav-you'];

/** The signed-in person (disc, name, balance), or SIGN IN. */
function Me({ compact }: { compact?: boolean }) {
  const { me, loading } = useSession();
  const loc = useLocation();
  if (loading) return <span className="me" data-state="loading" />;
  if (!me?.user) {
    return (
      <span className="me" data-state="signed-out">
        <Link className="btn btn-small" to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} data-action="open-sign-in" aria-label="Sign in">
          Sign in
        </Link>
      </span>
    );
  }
  const user = me.user;
  const usdc = me.balances?.usdc;
  return (
    <span className="me" data-state="signed-in">
      <Link to={`/${user.ensName}`} data-action="open-my-disc" aria-label={`Open your disc: ${user.ensName}`}>
        <IdentityDisc name={user.ensName} kind={user.kind} record={me.profile?.record ?? null} size={compact ? 32 : 40} />
      </Link>
      {!compact && (
        <span className="me-text">
          <EnsName name={user.ensName} kind={user.kind} />
          {usdc !== undefined ? (
            <span className="me-balance" aria-label={`Your balance: ${formatUsd(usdc)} USDC`} data-balance={usdc}>
              {formatUsd(usdc)} USDC
            </span>
          ) : (
            <span>{me.data === 'fixtures' ? 'Sepolia · fixtures' : 'Sepolia'}</span>
          )}
        </span>
      )}
    </span>
  );
}

function LeftNav() {
  return (
    <header className="nav">
      <Link to="/" className="wordmark" aria-label="Odds Desk: go to the odds" data-action="nav-home">
        <Mark />
        <b>ODDS DESK</b>
      </Link>
      <nav className="nav-list" aria-label="Main">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} {...(n.end ? { end: true } : {})} data-action={n.action} aria-label={n.label}>
            <Icon name={n.icon} />
            <span>{n.text}</span>
          </NavLink>
        ))}
      </nav>
      <Link className="cta btn-post" to="/new" data-action="nav-new-offer" aria-label="Post odds: offer your own odds for anyone to take">
        <Icon name="post" />
        <span>POST ODDS</span>
      </Link>
      <Me />
    </header>
  );
}

function TopBar() {
  return (
    <div className="topbar">
      <Link to="/" className="wordmark" aria-label="Odds Desk: go to the odds" data-action="nav-home">
        <Mark />
        <b>ODDS DESK</b>
      </Link>
      <NavLink className="mini" to="/cup" data-action="nav-cup" aria-label="Show the Agentic Markets Cup">
        <Icon name="cup" />
        Cup
      </NavLink>
      <NavLink className="mini" to="/agents" data-action="nav-fleet" aria-label="Show the desk's agents: departments, workers and the pruned">
        <Icon name="agents" />
        Agents
      </NavLink>
      <Me compact />
    </div>
  );
}

function TabBar() {
  const items = TABS.map((a) => NAV.find((n) => n.action === a)!);
  const tab = (n: NavItem) => (
    <NavLink key={n.to} to={n.to} {...(n.end ? { end: true } : {})} data-action={n.action} aria-label={n.label}>
      <Icon name={n.icon} />
      {n.text}
    </NavLink>
  );
  return (
    <nav className="tabs" aria-label="Main, phone">
      {tab(items[0]!)}
      {tab(items[1]!)}
      <NavLink className="tab-post" to="/new" data-action="nav-new-offer" aria-label="Post odds: offer your own odds for anyone to take">
        <span className="orb">
          <Icon name="post" />
        </span>
      </NavLink>
      {tab(items[2]!)}
      {tab(items[3]!)}
    </nav>
  );
}

/** Pages drawn edge to edge in the v5 column; every other page gets the column's gutters. */
const V5_PAGES = /^\/(live|cup|titles|agents|fleet)?$/;

export function AppShell() {
  const loc = useLocation();
  const wide = useMedia(WIDE);
  // Learn who is an agent once, so every ENS name can wear its identity colour.
  useEffect(() => {
    void getJson<PeopleResponse>('/api/people')
      .then((r) => rememberKinds(r.people))
      .catch(() => undefined);
  }, []);
  const v5 = V5_PAGES.test(loc.pathname);
  return (
    <BoardProvider>
      <a className="skip" href="#main">
        Skip to the main column
      </a>
      <div className="shell">
        {wide && <LeftNav />}
        <main className="col" id="main">
          {!wide && <TopBar />}
          {v5 ? <Outlet /> : <div className="main-pad">{<Outlet />}</div>}
        </main>
        <aside className="rail" aria-label="Live now, the Cup, markets and the Wire">
          {/* a page's own rail box (the Agents page's ENS records) */}
          {wide && <div className="rail-page" id="rail-page" />}
          {wide && (
            <>
              <LiveNowBox />
              <CupBox />
              <MarketsBox />
            </>
          )}
          <Wire />
        </aside>
      </div>
      {!wide && <TabBar />}
    </BoardProvider>
  );
}
