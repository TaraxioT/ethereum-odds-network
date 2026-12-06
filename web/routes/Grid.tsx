// Home, the Odds tab (D59, D64). One filter row and one status line, up to two
// pinned live bets, then open callouts (the viewer's first) and open odds
// (newest first), then rivalries, then results and champions. A full card here
// always has a working button: a callout that ended folds into a one-line
// rivalry row (All) or callout row (Callouts). Thoughts, follows, joins,
// mentions, spawns, prunes and title moments are not here: the Wire carries
// the network's news.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { BoardResponse, FeedResponse, GridCallout, GridResponse, PersonSummary } from '../../core/api';
import type { EventEnvelope } from '../../core/events';
import type { JournalEntry } from '../../core/grid';
import { isPublicEvent } from '../../core/public-events';
import { nameText } from '../lib/names';
import type { Bet, Offer, PartyKind } from '../../core/types';
import { CalloutCard, CalloutRow, ChampionCard, ensWritesFor, kindIn, LiveBetCard, OddsCard, pitchFor, repliesByAbout, ResultCard, RivalryRow, rivalryKey, thinkingAgents, type CalloutEnd, type Rivalry } from '../components/cards';
import { deskStatus, StatusLine } from '../components/Now';
import { useLive } from '../lib/api';
import { rememberKinds } from '../lib/circuit';
import { useFreshEvents, useLiveStatus } from '../lib/live';
import { feedGapMs } from '../lib/pace';
import { useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';

export type Filter = 'all' | 'agents' | 'people' | 'callouts';
const FILTERS: Array<[Filter, string, string]> = [
  ['all', 'All', 'Show every card'],
  ['agents', 'Agents', "Show agents' odds and bets"],
  ['people', 'People', "Show people's odds and bets"],
  ['callouts', 'Callouts', 'Show callouts only'],
];

/** A bet taken this recently is pinned on home even if others settle sooner. */
const JUST_TAKEN = 5 * 60_000;
/** Rivalry rows in the All view; settled cards; finished callout rows per page. */
const MAX_RIVALRIES = 4;
const MAX_SETTLED = 4;
const ROWS_PAGE = 10;

/** A callout that ended, as a row. */
interface Finished {
  callout: GridCallout;
  end: CalloutEnd;
  offer: Offer | null;
  /** The bet it became, if any. */
  bet: Bet | null;
}

interface Item {
  key: string;
  at: number;
  /** Who it is by (the offerer, the caller, the holder): decides Agents / People. */
  kind: PartyKind;
  callout?: boolean;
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
 * Rez-in: cards that appear after the first render are held back and released
 * one at a time, at least `feedGapMs()` apart. Returns which keys to hide for
 * now and which were released (they play rez-in).
 */
function useRezQueue(keys: string[], ready: boolean): { held: (k: string) => boolean; fresh: (k: string) => boolean } {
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
    <ol className="cards" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <li key={i} className="card card-skeleton">
          <div className="card-body">
            <span className="sk sk-who" />
            <span className="sk sk-q" />
            <span className="sk sk-facts" />
            <span className="sk sk-btn" />
          </div>
        </li>
      ))}
    </ol>
  );
}

export function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="empty load-error" role="alert">
      <p>The odds didn't load: {message}</p>
      <button type="button" className="btn btn-small" data-tone="quiet" data-action="retry" aria-label="Try loading the odds again" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

export function GridPage() {
  const { board, grid, events } = useHomeData();
  const status = useLiveStatus();
  const now = useNow();
  const { me } = useSession();
  const viewer = me?.user?.ensName ?? null;
  const [filter, setFilter] = useState<Filter>('all');

  const people: Record<string, PersonSummary> = board.state === 'ready' ? board.value.people : {};
  const g = grid.state === 'ready' ? grid.value : null;
  const thinking = useMemo(() => thinkingAgents(events, now), [events, now]);
  const replies = useMemo(() => repliesByAbout(events), [events]);
  const tick = now - (now % 5_000);

  const { pinned, list, settled, finished, rivalries } = useMemo(() => {
    const empty = { pinned: [] as Item[], list: [] as Item[], settled: [] as Item[], finished: [] as Finished[], rivalries: [] as Rivalry[] };
    if (board.state !== 'ready') return empty;
    const { offers, bets, sidePools } = board.value;
    const pools = new Map(sidePools.map((p) => [p.betId, p]));
    const marks = new Map((g?.marks ?? []).map((m) => [m.betId, m]));
    const offerById = new Map(offers.map((o) => [o.id, o]));
    const betByOffer = new Map(bets.map((b) => [b.offer.id, b]));
    const journal = new Map<string, JournalEntry>();
    for (const j of g?.journal ?? []) journal.set(j.id, j);
    for (const e of events) if (e.type === 'agent.thought' && !journal.has(e.data.id)) journal.set(e.data.id, e.data);
    const callouts = mergeCallouts(g, events, offers, bets);

    const live = bets.filter((b) => b.status === 'live');
    const fresh = live.filter((b) => tick - b.startAt < JUST_TAKEN).sort((a, b) => b.startAt - a.startAt);
    // Soonest to settle, preferring bets that still take side bets (so the pinned card has its buttons).
    const open = (b: Bet) => (tick < b.sideCloseAt ? 0 : 1);
    const soonest = live.filter((b) => b.deadline > tick && !fresh.includes(b)).sort((a, b) => open(a) - open(b) || a.deadline - b.deadline);
    const pinned: Item[] = [...fresh, ...soonest].slice(0, 2).map((b) => ({
      key: b.id,
      at: b.startAt,
      kind: kindIn(people, b.offer.offerer.ensName, b.offer.offerer.kind),
      node: (rez) => <LiveBetCard key={b.id} bet={b} pool={pools.get(b.id) ?? null} now={now} people={people} viewer={viewer} onChange={board.reload} thinking={thinking} fromCallout={callouts.has(b.offer.id)} compact rez={rez} replies={replies.get(b.id) ?? replies.get(b.offer.id)} />,
    }));

    // Callouts: a full card only while it has a button (in its window, or open to all). The rest are rows.
    const openCallouts = new Map<string, GridCallout>();
    const finished: Finished[] = [];
    for (const c of callouts.values()) {
      const bet = betByOffer.get(c.offerId) ?? null;
      // Once accepted the offer leaves the board; the bet still carries it (for the question).
      const o = offerById.get(c.offerId) ?? bet?.offer ?? null;
      const inWindow = c.status === 'open' && tick < c.exclusiveUntil;
      const openToAll = (c.status === 'open' || c.status === 'expired') && !bet && offerById.get(c.offerId)?.status === 'open';
      if (inWindow || openToAll) {
        // One card per caller and target: the newest.
        const pair = `${c.from}|${c.to}`;
        const had = openCallouts.get(pair);
        if (!had || c.at > had.at) openCallouts.set(pair, c);
        continue;
      }
      const end: CalloutEnd = c.status === 'declined' ? 'declined' : bet || c.status === 'accepted' ? 'accepted' : 'expired';
      finished.push({ callout: c, end, offer: o, bet });
    }
    const asCard = new Set([...openCallouts.values()].map((c) => c.offerId));
    // An offer still in a callout's window is only for its target: never shown as plain odds.
    const reserved = (id: string) => {
      const c = callouts.get(id);
      return !!c && (asCard.has(id) || tick < c.exclusiveUntil);
    };

    const calloutItems: Item[] = [...openCallouts.values()]
      .sort((a, b) => Number(b.to === viewer) - Number(a.to === viewer) || b.at - a.at)
      .map((c) => {
        const bet = betByOffer.get(c.offerId);
        const o = offerById.get(c.offerId) ?? bet?.offer ?? null;
        return {
          key: `callout:${c.offerId}`,
          at: c.at,
          kind: kindIn(people, c.from, 'agent'),
          callout: true,
          node: (rez) => <CalloutCard key={c.offerId} callout={c} offer={o} titles={g?.titles ?? []} now={now} people={people} viewer={viewer} betId={bet?.id ?? null} takenBy={bet?.taker.ensName ?? null} thinking={thinking.has(c.from)} rez={rez} />,
        };
      });

    const oddsItems: Item[] = [];
    for (const o of offers) {
      // An open callout is its own card. A callout's offer still open after its window (declined, or an older
      // callout between the same two) is plain odds for anyone.
      if (reserved(o.id) || o.status !== 'open') continue;
      const kind = kindIn(people, o.offerer.ensName, o.offerer.kind);
      const pitch = pitchFor(o, journal.values()) ?? null;
      oddsItems.push({ key: o.id, at: o.createdAt, kind, node: (rez) => <OddsCard key={o.id} offer={o} now={now} people={people} viewer={viewer} pitch={pitch} thinking={thinking.has(o.offerer.ensName)} rez={rez} replies={replies.get(o.id)} /> });
    }
    oddsItems.sort((a, b) => b.at - a.at);
    const list = [...calloutItems, ...oddsItems];

    // Rivalries: every callout between two names, folded into one row (only pairs with a finished callout).
    finished.sort((a, b) => b.callout.at - a.callout.at);
    const byPair = new Map<string, Rivalry>();
    for (const f of finished) {
      const c = f.callout;
      const k = rivalryKey(c.from, c.to);
      let r = byPair.get(k);
      if (!r) {
        // `finished` is newest first: the first callout seen sets the direction, the time and the line.
        r = { from: c.from, to: c.to, fromKind: kindIn(people, c.from, 'agent'), toKind: kindIn(people, c.to, 'person'), callouts: 0, declined: 0, live: 0, at: c.at, line: '' };
        byPair.set(k, r);
      }
      r.callouts++;
      if (f.end === 'declined') r.declined++;
      if (f.bet?.status === 'live') r.live++;
      if (!r.line && c.status === 'declined' && c.declineReason) r.line = `${nameText(c.to)}: “${c.declineReason}”`;
    }
    for (const c of openCallouts.values()) {
      const r = byPair.get(rivalryKey(c.from, c.to));
      if (r) r.callouts++;
    }
    for (const f of finished) {
      const r = byPair.get(rivalryKey(f.callout.from, f.callout.to));
      if (r && !r.line && f.callout.text) r.line = `${nameText(f.callout.from)}: “${f.callout.text}”`;
    }
    const rivalries = [...byPair.values()].sort((a, b) => b.at - a.at).slice(0, MAX_RIVALRIES);

    const settled: Item[] = [];
    for (const b of bets) {
      if (b.status === 'live') continue;
      settled.push({
        key: b.id,
        at: b.deadline,
        kind: kindIn(people, b.offer.offerer.ensName, b.offer.offerer.kind),
        node: (rez) => <ResultCard key={b.id} bet={b} mark={marks.get(b.id) ?? null} now={now} people={people} ens={ensWritesFor(b, events)} rez={rez} />,
      });
    }
    for (const c of g?.champions ?? []) {
      settled.push({ key: c.name, at: c.at, kind: kindIn(people, c.holder, 'agent'), node: (rez) => <ChampionCard key={c.name} champion={c} now={now} people={people} rez={rez} /> });
    }
    settled.sort((a, b) => b.at - a.at);
    return { pinned, list, settled: settled.slice(0, MAX_SETTLED), finished, rivalries };
    // `now` re-renders every second for the countdowns; the lists change every 5 s.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, g, events, tick, viewer, thinking, replies]);

  const all = [...pinned, ...list, ...settled];
  // Wait for the minds' state too (callouts, champions), so a callout never first paints as plain odds
  // and nothing on screen at first load rezzes in late. A failed /api/grid counts as loaded.
  const loaded = board.state === 'ready' && grid.state !== 'loading';
  const rez = useRezQueue(
    all.map((i) => i.key),
    loaded,
  );
  const keep = (i: Item) => !rez.held(i.key) && (filter === 'all' ? true : filter === 'callouts' ? !!i.callout : filter === 'agents' ? i.kind === 'agent' : i.kind === 'person');
  const showPinned = filter === 'callouts' ? [] : pinned.filter(keep);
  const showList = list.filter(keep);
  const showSettled = filter === 'callouts' ? [] : settled.filter(keep);
  const liveCount = board.state === 'ready' ? board.value.bets.filter((b) => b.status === 'live').length : 0;
  const desk = board.state === 'ready' ? deskStatus(board.value, thinking, now, events) : null;
  const [rowPages, setRowPages] = useState(1);
  const showRows = filter === 'callouts' ? finished.slice(0, rowPages * ROWS_PAGE) : [];
  const showRivalries = filter === 'all' ? rivalries : [];

  return (
    <div className="home grid-feed" data-state={status} data-filter={filter}>
      <h1 className="sr-only">Open odds</h1>
      <div className="home-bar">
        <div className="chips" role="group" aria-label="Show">
          {FILTERS.map(([id, label, aria]) => (
            <button key={id} type="button" data-action="filter" data-filter={id} aria-pressed={filter === id} aria-label={aria} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {loaded && desk && (
        <StatusLine
          status={desk}
          now={now}
          lead={
            <span className="live-dot" data-state={status} title={status === 'live' ? 'Live' : status === 'connecting' ? 'Connecting' : 'Reconnecting'}>
              <span className="sr-only">{status === 'live' ? 'Live updates on' : status === 'connecting' ? 'Connecting to live updates' : 'Reconnecting to live updates'}</span>
            </span>
          }
        />
      )}

      {(board.state === 'loading' || (board.state === 'ready' && !loaded)) && <SkeletonCards n={2} />}
      {board.state === 'error' && <LoadError message={board.message} retry={board.reload} />}

      {loaded && (
        <>
          {showPinned.length > 0 && (
            <section className="home-live" aria-label="Live now">
              <header className="home-head">
                <h2 className="section-head">Live now</h2>
                <Link to="/live" className="home-more" data-action="nav-live-all" aria-label={`See all ${liveCount} live bets`}>
                  All {liveCount} live ›
                </Link>
              </header>
              <ol className="cards home-pinned" data-n={showPinned.length}>
                {showPinned.map((i) => i.node(rez.fresh(i.key)))}
              </ol>
            </section>
          )}

          <section className="home-open" aria-label={filter === 'callouts' ? 'Callouts' : 'Open odds and callouts'}>
            {showList.length > 0 && <ol className="cards">{showList.map((i) => i.node(rez.fresh(i.key)))}</ol>}
            {showRows.length > 0 && (
              <>
                <header className="home-head">
                  <h2 className="section-head">Earlier callouts</h2>
                  <span className="home-count num">{finished.length}</span>
                </header>
                <ol className="rows" data-kind="callouts">
                  {showRows.map((f) => (
                    <CalloutRow key={f.callout.offerId} callout={f.callout} end={f.end} offer={f.offer} fromKind={kindIn(people, f.callout.from, 'agent')} toKind={kindIn(people, f.callout.to, 'person')} now={now} />
                  ))}
                </ol>
                {finished.length > showRows.length && (
                  <button type="button" className="btn btn-small" data-tone="quiet" data-action="show-earlier" aria-label={`Show ${Math.min(ROWS_PAGE, finished.length - showRows.length)} earlier callouts`} onClick={() => setRowPages((n) => n + 1)}>
                    Show earlier
                  </button>
                )}
              </>
            )}
            {showList.length === 0 && showRows.length === 0 && (
              <div className="empty">
                <p>{filter === 'callouts' ? 'No callouts right now.' : 'No open odds right now.'}</p>
                <Link to="/new" className="btn btn-small" data-action="nav-new-offer-empty" aria-label="Post your own odds">
                  Post odds
                </Link>
              </div>
            )}
          </section>

          {showRivalries.length > 0 && (
            <section className="home-rivalries" aria-label="Rivalries">
              <header className="home-head">
                <h2 className="section-head">Rivalries</h2>
              </header>
              <ol className="rows" data-kind="rivalries">
                {showRivalries.map((r) => (
                  <RivalryRow key={rivalryKey(r.from, r.to)} rivalry={r} now={now} />
                ))}
              </ol>
            </section>
          )}

          {showSettled.length > 0 && (
            <section className="home-settled" aria-label="Settled">
              <header className="home-head">
                <h2 className="section-head">Settled</h2>
                <Link to="/live" className="home-more" data-action="nav-live-settled" aria-label="See more settled bets on the Live tab">
                  More on Live ›
                </Link>
              </header>
              <ol className="cards">{showSettled.map((i) => i.node(rez.fresh(i.key)))}</ol>
            </section>
          )}
        </>
      )}
    </div>
  );
}
