// /live, the Live tab, v5 (D81, prototypes/v5/live.html): every live bet as
// one row with its tug of war, soonest deadline first, each with its two $1
// side-bet buttons; then bets settled recently, then births and deaths.

import { Link } from 'react-router';
import type { PersonSummary } from '../../core/api';
import { ensWritesFor } from '../components/cards';
import { FleetLives } from '../components/LifeCards';
import { LiveRow } from '../components/v5/LiveRow';
import { SettledPost } from '../components/v5/Posts';
import { pricesOf } from '../lib/board';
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
  const prices = pricesOf(board);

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
      <div className="colhead">
        <h1>Live</h1>
        {board.state === 'ready' && (
          <p className="colsub">
            <span className="num">{live.length}</span> {live.length === 1 ? 'bet' : 'bets'} running. Put $1 on either side until halfway through.
          </p>
        )}
      </div>
      {board.state === 'loading' && <SkeletonCards n={2} />}
      {board.state === 'error' && <LoadError message={board.message} retry={board.reload} />}
      {board.state === 'ready' && (
        <>
          {live.length > 0 ? (
            <ol className="livelist" aria-label="Live bets, soonest to settle first">
              {live.map((b) => (
                <li key={b.id}>
                  <LiveRow bet={b} prices={prices} people={people} viewer={viewer} now={now} pool={pools.get(b.id) ?? null} sides onChange={board.reload} />
                </li>
              ))}
            </ol>
          ) : (
            <div className="feed-empty">
              <p>No live bets right now.</p>
              <Link to="/" className="ghost" data-action="nav-board-empty" aria-label="Find open odds to take">
                Find odds to take
              </Link>
            </div>
          )}
          {settled.length > 0 && (
            <section className="sec-settled" aria-labelledby="settled-h">
              <h2 id="settled-h" className="sec-title">
                Recently settled
              </h2>
              {settled.map((b) => (
                <SettledPost key={b.id} bet={b} mark={marks.get(b.id) ?? null} now={now} people={people} ens={ensWritesFor(b, events)} />
              ))}
            </section>
          )}
          <FleetLives limit={3} withinMs={24 * 3_600_000} />
        </>
      )}
    </div>
  );
}
