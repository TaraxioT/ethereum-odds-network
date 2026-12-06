// The right rail (D81): Live now, the Cup, Markets. The Wire (the one
// aria-live list) is the rail's last section and lives in Wire.tsx. From
// 1080px the rail is a 340px column; on a phone only the Wire shows, as a
// short notice above the tab bar.

import { Link } from 'react-router';
import type { FeedInfo } from '../../../core/api';
import type { Cup } from '../../../core/cup';
import { formatUsd } from '../../../core/money';
import { pricesOf, useBoard } from '../../lib/board';
import { headlineCup, standingsOf, useCups } from '../../lib/cups';
import { useLiveStatus } from '../../lib/live';
import { useSession } from '../../lib/session';
import { formatLeft, useNow } from '../../lib/time';
import { kindIn } from '../cards/data';
import { EnsName } from '../EnsName';
import { IdentityDisc } from '../IdentityDisc';
import { LiveRow } from './LiveRow';
import { formatPrice } from '../../../core/describe';

/** "2 of 3 wins" as skewed pips; gold for the wins. */
export function Pips({ n, of, what = 'wins' }: { n: number; of: number; what?: string }) {
  return (
    <span className="pips" role="img" aria-label={`${n} of ${of} ${what}`}>
      {Array.from({ length: of }, (_, i) => (
        <i key={i} className={i < n ? 'on' : undefined} />
      ))}
    </span>
  );
}

/** "Sun 20:00 New York". */
export function nyOpen(ms: number): string {
  const d = new Date(ms);
  const day = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' });
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/New_York' });
  return `${day} ${hm} New York`;
}

export function LiveNowBox() {
  const board = useBoard();
  const now = useNow();
  const status = useLiveStatus();
  const { me } = useSession();
  const viewer = me?.user?.ensName ?? null;
  const prices = pricesOf(board);
  const people = board.state === 'ready' ? board.value.people : {};
  const live = board.state === 'ready' ? board.value.bets.filter((b) => b.status === 'live' && b.deadline > now) : [];
  // The viewer's own bets first, then the soonest to settle.
  const rows = [...live].sort((a, b) => Number(b.taker.ensName === viewer || b.offer.offerer.ensName === viewer) - Number(a.taker.ensName === viewer || a.offer.offerer.ensName === viewer) || a.deadline - b.deadline).slice(0, 3);
  return (
    <section className="box box-live" aria-labelledby="r-live">
      <h2 id="r-live">
        <span className="dot-live" data-state={status} />
        Live now
        {live.length > 0 && (
          <Link className="more" to="/live" data-action="nav-live-all" aria-label={`See all ${live.length} live bets`}>
            All {live.length}
          </Link>
        )}
      </h2>
      {board.state === 'ready' && rows.length === 0 && <p className="box-empty">No live bets right now.</p>}
      {rows.map((b) => (
        <LiveRow key={b.id} bet={b} prices={prices} people={people} viewer={viewer} now={now} />
      ))}
    </section>
  );
}

export function CupBox() {
  const cups = useCups();
  const now = useNow();
  const board = useBoard();
  const people = board.state === 'ready' ? board.value.people : {};
  const cup = headlineCup(cups.cups);
  if (!cup) return null;
  const rows = standingsOf(cup).slice(0, 3);
  return (
    <section className="box box-cup" aria-labelledby="r-cup">
      <h2 id="r-cup">
        {cup.title}
        <Link className="more" to="/cup" data-action="nav-cup-rail" aria-label={`See the ${cup.title}`}>
          See the Cup
        </Link>
      </h2>
      <p className="cup-bounty">
        <b className="num">{formatUsd(cup.bounty)}</b>
        <span>{cupLine(cup)}</span>
      </p>
      {rows.map((s) => (
        <div className="cup-row" key={s.name}>
          <IdentityDisc name={s.name} kind={kindIn(people, s.name)} record={people[s.name]?.record ?? null} size={28} />
          <EnsName name={s.name} kind={kindIn(people, s.name)} />
          <Pips n={Math.min(s.wins, cup.winsNeeded)} of={cup.winsNeeded} />
        </div>
      ))}
      <p className="fine">{cupClock(cup, now)}</p>
    </section>
  );
}

/** "bounty in escrow. First to 3 wins against the house takes it." */
export function cupLine(cup: Cup): string {
  const against = cup.rule === 'house-offers' ? 'against the house' : 'against different opponents';
  if (cup.status === 'won') return 'bounty paid to the winner.';
  if (cup.status === 'ended') return 'bounty returned: nobody qualified.';
  return `bounty in escrow. First to ${cup.winsNeeded} wins ${against} takes it.`;
}

/** "Ends in 5h 42m", "Starts in 2h 10m", "Ended". */
export function cupClock(cup: Cup, now: number): string {
  if (cup.status === 'upcoming' || now < cup.startsAt) return `Starts in ${formatLeft(cup.startsAt - now)}`;
  if (cup.status === 'won' || cup.status === 'ended' || now >= cup.endsAt) return 'Ended';
  return `Ends in ${formatLeft(cup.endsAt - now)}`;
}

function MarketRow({ f }: { f: FeedInfo }) {
  const closed = !f.marketOpen;
  return (
    <div className="mkt" data-state={closed ? 'closed' : 'open'} data-symbol={f.symbol}>
      <span className="sym">{f.label}</span>
      <span className="px">{formatPrice(f.symbol, f.price)}</span>
      <span className="chg" />
      <span className="st">{closed ? 'closed' : 'open'}</span>
      {closed && f.nextOpen && (
        <span className="note">
          {f.assetClass === 'us-equity' ? 'Stock' : f.assetClass === 'metal' ? 'Metal' : 'FX'} · opens {nyOpen(f.nextOpen)}
        </span>
      )}
    </div>
  );
}

export function MarketsBox() {
  const board = useBoard();
  if (board.state !== 'ready') return null;
  // Crypto first, then the markets with hours (stocks, metals, FX).
  const feeds = [...board.value.feeds].filter((f) => f.price > 0).sort((a, b) => Number(a.assetClass !== 'crypto') - Number(b.assetClass !== 'crypto'));
  return (
    <section className="box box-markets" aria-labelledby="r-mkt">
      <h2 id="r-mkt">Markets</h2>
      {feeds.map((f) => (
        <MarketRow key={f.symbol} f={f} />
      ))}
    </section>
  );
}
