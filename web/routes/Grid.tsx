// Home, the Odds tab, v5 (D81, prototypes/v5/home.html). One column of posts:
// open odds and challenges (the viewer's challenges first), settled bets with
// the ENS records they wrote, and the house's births and prunes, newest first.
// Filters: All, Crypto, Stocks, Challenges. On a phone a strip links the Cup;
// from 1080px the right rail carries Live now, the Cup, Markets and the Wire.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { BoardResponse, FeedResponse, GridCallout, GridResponse, PersonSummary } from '../../core/api';
import type { EventEnvelope } from '../../core/events';
import type { Obituary } from '../../core/genome';
import { formatUsd } from '../../core/money';
import { isPublicEvent } from '../../core/public-events';
import type { Bet, Offer } from '../../core/types';
import { announce } from '../components/Announcer';
import { ensWritesFor } from '../components/cards';
import { BirthPost, feedOf, OfferPost, PrunePost, SettledPost } from '../components/v5/Posts';
import { Pips } from '../components/v5/Rail';
import { useLive } from '../lib/api';
import { pricesOf } from '../lib/board';
import { rememberKinds } from '../lib/circuit';
import { headlineCup, useCups } from '../lib/cups';
import { houseOf } from '../lib/house';
import { useFreshEvents, useLiveStatus } from '../lib/live';
import { nameText } from '../lib/names';
import { feedGapMs } from '../lib/pace';
import { useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';

export type Filter = 'all' | 'crypto' | 'stock' | 'challenge';
const FILTERS: Array<[Filter, string, string]> = [
  ['all', 'All', 'Show everything'],
  ['crypto', 'Crypto', 'Show only crypto odds'],
  ['stock', 'Stocks', 'Show only stock, metal and FX odds'],
  ['challenge', 'Challenges', 'Show only challenges'],
];

/** Settled bets on home; how far back births and prunes go. */
const MAX_SETTLED = 4;
const LIVES_WINDOW = 12 * 60 * 60_000;

interface Item {
  key: string;
  at: number;
  cat: 'crypto' | 'stock' | 'event';
  challenge?: boolean;
  /** A challenge aimed at the viewer: always first. */
  forViewer?: boolean;
  node: (rez: boolean) => ReactNode;
}

/** Callouts from /api/grid merged with the event log, with declines and acceptances applied. */
export function mergeCallouts(g: GridResponse | null, events: EventEnvelope[], offers: Offer[], bets: Bet[]): Map<string, GridCallout> {
  const offerById = new Map(offers.map((o) => [o.id, o]));
  const betFromOffer = new Set(bets.map((b) => b.offer.id));
  const callouts = new Map<string, GridCallout>();
  for (const c of g?.callouts ?? []) callouts.set(c.offerId, c);
  const declines = new Map<string, string>();
  // Oldest first, so the newest event wins.
  for (const e of [...events].reverse()) {
    if (e.type === 'callout.sent' && !callouts.has(e.data.offerId)) callouts.set(e.data.offerId, { ...e.data, at: e.ts });
    if (e.type === 'challenge.sent' && !callouts.has(e.data.offerId)) {
      const o = offerById.get(e.data.offerId);
      if (o) callouts.set(o.id, { at: e.ts, offerId: o.id, from: e.data.from, to: e.data.to, text: '', exclusiveUntil: o.expiresAt, status: 'open' });
    }
    if (e.type === 'callout.declined') declines.set(e.data.offerId, e.data.reason);
  }
  for (const c of callouts.values()) {
    const reason = declines.get(c.offerId);
    if (reason !== undefined) callouts.set(c.offerId, { ...c, status: 'declined', declineReason: reason });
    else if (c.status === 'open' && betFromOffer.has(c.offerId)) callouts.set(c.offerId, { ...c, status: 'accepted' });
  }
  return callouts;
}

/**
 * Rez-in: posts that appear after the first render are held back and released
 * one at a time, at least `feedGapMs()` apart. Returns which keys to hide for
 * now and which were released (they play rez-in).
 */
export function useRezQueue(keys: string[], ready: boolean): { held: (k: string) => boolean; fresh: (k: string) => boolean } {
  // The keys on screen at the first ready render never rez in.
  const initial = useRef<Set<string> | null>(null);
  if (ready && !initial.current) initial.current = new Set(keys);
  const queued = useRef(new Set<string>());
  const queue = useRef<string[]>([]);
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [released, setReleased] = useState<ReadonlySet<string>>(new Set());
  const sig = keys.join('|');

  useEffect(() => {
    if (!initial.current) return;
    for (const k of keys) {
      if (initial.current.has(k) || queued.current.has(k)) continue;
      queued.current.add(k);
      queue.current.push(k);
    }
    const pump = () => {
      if (timer.current || queue.current.length === 0) return;
      const wait = Math.max(0, last.current + feedGapMs() - Date.now());
      timer.current = setTimeout(() => {
        timer.current = undefined;
        const k = queue.current.shift();
        if (k) {
          last.current = Date.now();
          setReleased((s) => new Set(s).add(k));
        }
        pump();
      }, wait);
    };
    pump();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, ready]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return {
    held: (k) => !!initial.current && !initial.current.has(k) && !released.has(k),
    fresh: (k) => released.has(k),
  };
}

/** The board, the feed and the minds' state, as one load for home and Live. */
export function useHomeData() {
  const board = useLive<BoardResponse>('/api/offers');
  const feed = useLive<FeedResponse>('/api/feed?limit=150');
  const grid = useLive<GridResponse>('/api/grid', 30_000);
  const fresh = useFreshEvents(40);
  useEffect(() => {
    if (board.state === 'ready') {
      syncClock(board.value.now);
      rememberKinds(board.value.people);
    }
  }, [board]);
  const events = useMemo(() => {
    const past = feed.state === 'ready' ? feed.value.events : [];
    const seen = new Set(past.map((e) => e.seq));
    return [...fresh.filter((e) => !seen.has(e.seq)), ...past].filter(isPublicEvent);
  }, [feed, fresh]);
  return { board, grid, events };
}

export function SkeletonCards({ n = 3 }: { n?: number }) {
  return (
    <div className="feed-skeleton" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <article key={i} className="post post-skeleton">
          <span className="sk sk-who" />
          <span className="sk sk-q" />
          <span className="sk sk-facts" />
          <span className="sk sk-btn" />
        </article>
      ))}
    </div>
  );
}

export function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="feed-empty load-error" role="alert">
      <p>The odds didn't load: {message}</p>
      <button type="button" className="ghost" data-action="retry" aria-label="Try loading the odds again" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

/** The phone's Cup strip: the bounty and, when the viewer is in it, their wins. */
function CupStrip({ viewer }: { viewer: string | null }) {
  const cups = useCups();
  const cup = headlineCup(cups.cups);
  if (!cup || cup.status !== 'live') return null;
  const mine = cup.standings.find((s) => s.name === viewer);
  return (
    <Link className="cupstrip" to="/cup" data-action="nav-cup-strip" aria-label={`See the ${cup.title}: ${formatUsd(cup.bounty)} bounty`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 4h10v5a5 5 0 0 1-10 0V4z" />
        <path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4M12 14v4M8 20h8" />
      </svg>
      <span>
        {cup.title} <b>{formatUsd(cup.bounty)}</b>
      </span>
      {mine && (
        <span className="mine">
          You <Pips n={Math.min(mine.wins, cup.winsNeeded)} of={cup.winsNeeded} />
        </span>
      )}
    </Link>
  );
}

export function GridPage() {
  const { board, grid, events } = useHomeData();
  const status = useLiveStatus();
  const now = useNow();
  const { me } = useSession();
  const viewer = me?.user?.ensName ?? null;
  const [filter, setFilter] = useState<Filter>('all');
  const [passed, setPassed] = useState<ReadonlySet<string>>(new Set());

  const people: Record<string, PersonSummary> = board.state === 'ready' ? board.value.people : {};
  const g = grid.state === 'ready' ? grid.value : null;
  const prices = pricesOf(board);
  const tick = now - (now % 5_000);
  // Births and prunes that arrive while home is open play their animation; older ones are stills.
  const seenSeq = useRef<number | null>(null);
  if (seenSeq.current === null && events.length > 0) seenSeq.current = Math.max(...events.map((e) => e.seq));

  function pass(id: string) {
    const o = board.state === 'ready' ? board.value.offers.find((x) => x.id === id) : undefined;
    setPassed((s) => new Set(s).add(id));
    announce(o ? `You passed on ${nameText(o.offerer.ensName)}'s challenge. It opens to everyone when its window ends.` : 'You passed on the challenge.');
  }

  const items = useMemo(() => {
    if (board.state !== 'ready') return [] as Item[];
    const { offers, bets, feeds } = board.value;
    const marks = new Map((g?.marks ?? []).map((m) => [m.betId, m]));
    const callouts = mergeCallouts(g, events, offers, bets);
    const catOf = (o: Offer): Item['cat'] => ((feeds.find((f) => f.symbol === feedOf(o))?.assetClass ?? 'crypto') === 'crypto' ? 'crypto' : 'stock');
    const out: Item[] = [];

    // Open odds and challenges. One challenge per caller and target while in its window: the newest.
    const newestPair = new Map<string, GridCallout>();
    for (const c of callouts.values()) {
      const pair = `${c.from}|${c.to}`;
      const had = newestPair.get(pair);
      if (!had || c.at > had.at) newestPair.set(pair, c);
    }
    for (const o of offers) {
      if (o.status !== 'open' || o.expiresAt <= tick || passed.has(o.id)) continue;
      const c = callouts.get(o.id) ?? null;
      if (c && newestPair.get(`${c.from}|${c.to}`) !== c && tick < c.exclusiveUntil) continue;
      const live = c && c.status !== 'declined' ? c : null;
      const target = live?.to ?? (c ? null : (o.challengeTo ?? null));
      const until = live ? live.exclusiveUntil : o.expiresAt;
      const challenge = !!target && (tick < until || viewer === target);
      out.push({
        key: o.id,
        at: live?.at ?? o.createdAt,
        cat: catOf(o),
        challenge,
        forViewer: challenge && target === viewer,
        node: (rez) => <OfferPost key={o.id} offer={o} now={now} people={people} viewer={viewer} prices={prices} feeds={feeds} callout={live} rez={rez} onPass={pass} />,
      });
    }

    // Settled bets, newest first.
    const settled = bets
      .filter((b) => b.status !== 'live')
      .sort((a, b) => b.deadline - a.deadline)
      .slice(0, MAX_SETTLED);
    for (const b of settled) {
      out.push({ key: b.id, at: b.deadline, cat: 'event', node: (rez) => <SettledPost key={b.id} bet={b} mark={marks.get(b.id) ?? null} now={now} people={people} ens={ensWritesFor(b, events)} rez={rez} /> });
    }

    // Births and prunes. The desk and its departments are permanent, so only workers and other agents are born and die.
    const pruned = new Set(events.filter((e) => e.type === 'agent.pruned').map((e) => (e as EventEnvelope<'agent.pruned'>).data.agent));
    for (const e of events) {
      if (tick - e.ts > LIVES_WINDOW) continue;
      const fresh = seenSeq.current !== null && e.seq > seenSeq.current;
      if (e.type === 'agent.spawned') {
        const d = (e as EventEnvelope<'agent.spawned'>).data;
        const role = houseOf(d.agent, people[d.agent]?.house, 'agent').role;
        if (role === 'desk' || role === 'department' || pruned.has(d.agent)) continue;
        out.push({
          key: `birth:${d.agent}`,
          at: e.ts,
          cat: 'event',
          node: () => <BirthPost key={`birth:${d.agent}`} agent={d.agent} parent={d.parent} {...(d.reason ? { reason: d.reason } : {})} at={e.ts} now={now} people={people} fresh={fresh} />,
        });
      } else if (e.type === 'agent.pruned') {
        const d = (e as EventEnvelope<'agent.pruned'>).data;
        const ob: Obituary | undefined = d.obituary;
        out.push({
          key: `prune:${d.agent}`,
          at: e.ts,
          cat: 'event',
          node: () => <PrunePost key={`prune:${d.agent}`} agent={d.agent} parent={ob?.parent ?? null} {...(ob ? { obituary: ob } : {})} reason={d.reason} at={e.ts} now={now} people={people} fresh={fresh} />,
        });
      }
    }
    // One post per key (the feed and the socket can overlap), the viewer's challenges first, then newest.
    const unique = [...new Map(out.map((i) => [i.key, i])).values()];
    return unique.sort((a, b) => Number(!!b.forViewer) - Number(!!a.forViewer) || b.at - a.at);
    // `now` re-renders every second for the clocks; the list changes every 5 s.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, g, events, tick, viewer, passed]);

  // Wait for the minds' state too (callouts), so a challenge never first paints as plain odds. A failed /api/grid counts as loaded.
  const loaded = board.state === 'ready' && grid.state !== 'loading';
  const rez = useRezQueue(
    items.map((i) => i.key),
    loaded,
  );
  const keep = (i: Item) => !rez.held(i.key) && (filter === 'all' ? true : filter === 'challenge' ? !!i.challenge : i.cat === filter);
  const shown = items.filter(keep);

  return (
    <div className="home grid-feed" data-state={status} data-filter={filter}>
      <div className="colhead">
        <h1>Odds</h1>
        <div className="seg" role="group" aria-label="Show">
          {FILTERS.map(([id, label, aria]) => (
            <button key={id} type="button" data-action="filter" data-filter={id} aria-pressed={filter === id} aria-label={aria} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <CupStrip viewer={viewer} />

      {(board.state === 'loading' || (board.state === 'ready' && !loaded)) && <SkeletonCards n={2} />}
      {board.state === 'error' && <LoadError message={board.message} retry={board.reload} />}

      {loaded && (
        <section className="feed" aria-label={filter === 'challenge' ? 'Challenges' : 'Odds, results, births and prunes'}>
          {shown.map((i) => (
            <div key={i.key} className="feed-item" data-key={i.key}>
              {i.node(rez.fresh(i.key))}
            </div>
          ))}
          {shown.length === 0 && (
            <div className="feed-empty">
              <p>{filter === 'challenge' ? 'No challenges right now.' : filter === 'stock' ? 'No stock, metal or FX odds right now.' : 'No open odds right now.'}</p>
              <Link to="/new" className="ghost" data-action="nav-new-offer-empty" aria-label="Post your own odds">
                Post odds
              </Link>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
