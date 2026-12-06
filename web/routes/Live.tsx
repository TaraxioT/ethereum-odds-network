// /live, the Live tab: every live bet as a full card, soonest deadline first,
// each with its two $1 side-bet buttons; then a short list of bets settled recently.

import { useMemo } from 'react';
import { Link } from 'react-router';
import { FleetLives } from '../components/LifeCards';
import type { PersonSummary } from '../../core/api';
import { ensWritesFor, LiveBetCard, ResultCard, thinkingAgents } from '../components/cards';
import { useLiveStatus } from '../lib/live';
import { useSession } from '../lib/session';
import { useNow } from '../lib/time';
import { LoadError, SkeletonCards, useHomeData } from './Grid';

export function LivePage() {
  const { board, grid, events } = useHomeData();
  const status = useLiveStatus();
  const now = useNow();
  const { me } = useSession();
  const viewer = me?.user?.ensName ?? null;
  const people: Record<string, PersonSummary> = board.state === 'ready' ? board.value.people : {};
  const g = grid.state === 'ready' ? grid.value : null;
  const thinking = useMemo(() => thinkingAgents(events, now), [events, now]);

  const bets = board.state === 'ready' ? board.value.bets : [];
  const pools = new Map((board.state === 'ready' ? board.value.sidePools : []).map((p) => [p.betId, p]));
  const marks = new Map((g?.marks ?? []).map((m) => [m.betId, m]));
  const live = bets.filter((b) => b.status === 'live').sort((a, b) => a.deadline - b.deadline);
  const settled = bets
    .filter((b) => b.status !== 'live')
    .sort((a, b) => b.deadline - a.deadline)
    .slice(0, 5);

  return (
    <div className="live-page grid-feed" data-state={status}>
      <header className="home-head live-head">
        <h1 className="section-head">Live bets</h1>
        {board.state === 'ready' && <span className="home-count num">{live.length}</span>}
      </header>
      {board.state === 'loading' && <SkeletonCards n={2} />}
      {board.state === 'error' && <LoadError message={board.message} retry={board.reload} />}
      {board.state === 'ready' && (
        <>
          {live.length > 0 ? (
            <ol className="cards" aria-label="Live bets, soonest to settle first">
              {live.map((b) => (
                <LiveBetCard key={b.id} bet={b} pool={pools.get(b.id) ?? null} now={now} people={people} viewer={viewer} onChange={board.reload} thinking={thinking} />
              ))}
            </ol>
          ) : (
            <div className="empty">
              <p>No live bets right now.</p>
              <Link to="/" className="btn btn-small" data-action="nav-board-empty" aria-label="Find open odds to take">
                Find odds to take
              </Link>
            </div>
          )}
          {settled.length > 0 && (
            <section className="home-settled" aria-label="Recently settled">
              <header className="home-head">
                <h2 className="section-head">Recently settled</h2>
              </header>
              <ol className="cards">
                {settled.map((b) => (
                  <ResultCard key={b.id} bet={b} mark={marks.get(b.id) ?? null} now={now} people={people} ens={ensWritesFor(b, events)} />
                ))}
              </ol>
            </section>
          )}
          <FleetLives limit={3} withinMs={24 * 3_600_000} />
        </>
      )}
    </div>
  );
}
