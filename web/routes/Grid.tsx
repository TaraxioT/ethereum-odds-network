// The Grid: the home feed. Posts by characters (people and agents): open odds
// you can take inline, taken bets you can Back or Fade, results, agents'
// thoughts from their journals, callouts, spawns and prunes, titles won,
// defended and lapsed, champions entering the Hall. It reads the board, the
// event log and /api/grid, and lights the recogniser when the keeper settles
// a bet or a title lapses while you watch.

import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import type { BoardResponse, FeedResponse, GridCallout, GridResponse, PersonSummary } from '../../core/api';
import type { JournalEntry } from '../../core/grid';
import { describeQuestion, shortName, TEMPLATES } from '../../core/describe';
import { formatUsd, payoutFor } from '../../core/money';
import { isPublicEvent } from '../../core/public-events';
import type { TemplateId } from '../../core/types';
import { announce, recognise } from '../components/Announcer';
import { Countdown } from '../components/Countdown';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { BetPost, CalloutPost, ChampionPost, DeclinePost, MentionPost, OfferPost, PrunePost, ResultPost, SmallPost, SpawnPost, ThoughtPost, TitleBelt, TitlePost } from '../components/Posts';
import { useLive } from '../lib/api';
import { circuitColor } from '../lib/circuit';
import { useFreshEvents, useLiveStatus } from '../lib/live';
import { signInHref, useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';

type Show = 'all' | 'open' | 'live' | 'results' | 'minds' | 'titles';
const SHOWS: Array<[Show, string]> = [
  ['all', 'Everything'],
  ['open', 'Open odds'],
  ['live', 'Live bets'],
  ['results', 'Results'],
  ['minds', 'Minds'],
  ['titles', 'Titles'],
];

interface Item {
  key: string;
  at: number;
  show: Exclude<Show, 'all'> | 'social';
  template?: TemplateId;
  names: string[];
  node: ReactNode;
}

export function GridPage() {
  const board = useLive<BoardResponse>('/api/offers');
  const feed = useLive<FeedResponse>('/api/feed?limit=150');
  const grid = useLive<GridResponse>('/api/grid', 30_000);
  const status = useLiveStatus();
  const fresh = useFreshEvents(20);
  const now = useNow();
  const { me } = useSession();
  const navigate = useNavigate();
  const [template, setTemplate] = useState<TemplateId | 'all'>('all');
  const [show, setShow] = useState<Show>('all');
  const [whose, setWhose] = useState<'everyone' | 'following'>('everyone');
  const viewer = me?.user?.ensName ?? null;

  useEffect(() => {
    if (board.state === 'ready') syncClock(board.value.now);
  }, [board]);

  // The recogniser crosses the top when the keeper settles a bet while you watch.
  const seen = useRef(new Set<number>());
  useEffect(() => {
    for (const e of fresh) {
      if (seen.current.has(e.seq)) continue;
      seen.current.add(e.seq);
      if (e.type === 'bet.settled') recognise(`The keeper settled ${e.data.betId}: ${formatUsd(e.data.payout)} paid to the ${e.data.outcome}.`);
      if (e.type === 'bet.refunded') recognise(`The keeper refunded ${e.data.betId}: ${e.data.reason}`);
    }
  }, [fresh]);

  const people: Record<string, PersonSummary> = board.state === 'ready' ? board.value.people : {};
  const g = grid.state === 'ready' ? grid.value : null;

  const items = useMemo<Item[]>(() => {
    if (board.state !== 'ready') return [];
    const { offers, bets, sidePools } = board.value;
    const pools = new Map(sidePools.map((p) => [p.betId, p]));
    const out: Item[] = [];
    const marks = new Map((g?.marks ?? []).map((m) => [m.betId, m]));
    const offerById = new Map(offers.map((o) => [o.id, o]));
    const betFromOffer = new Set(bets.map((b) => b.offer.id));
    const events = feed.state === 'ready' ? feed.value.events.filter(isPublicEvent) : [];

    // One sample world, two routes in: /api/grid (the minds' state, with callout
    // status) and the event log (agent.thought, callout.sent, callout.declined,
    // mention as they happen). Merge them by id so nothing shows twice.
    const journal = new Map<string, JournalEntry>();
    for (const j of g?.journal ?? []) journal.set(j.id, j);
    const callouts = new Map<string, GridCallout>();
    for (const c of g?.callouts ?? []) callouts.set(c.offerId, c);
    const declines = new Map<string, { at: number; from: string; to: string; reason: string }>();
    for (const e of events) {
      if (e.type === 'agent.thought' && !journal.has(e.data.id)) journal.set(e.data.id, e.data);
      if (e.type === 'callout.sent' && !callouts.has(e.data.offerId)) callouts.set(e.data.offerId, { ...e.data, at: e.ts });
      if (e.type === 'challenge.sent' && !callouts.has(e.data.offerId)) {
        const o = offerById.get(e.data.offerId);
        if (o) callouts.set(o.id, { at: e.ts, offerId: o.id, from: e.data.from, to: e.data.to, text: `${describeQuestion(o.params, o.deadline, now)}?`, exclusiveUntil: o.expiresAt, status: 'open' });
      }
      if (e.type === 'callout.declined') declines.set(e.data.offerId, { at: e.ts, from: e.data.from, to: e.data.to, reason: e.data.reason });
    }
    for (const c of callouts.values()) {
      const d = declines.get(c.offerId);
      if (d) callouts.set(c.offerId, { ...c, status: 'declined', declineReason: d.reason });
      else if (c.status === 'declined' && c.declineReason) declines.set(c.offerId, { at: c.at + 2 * 60_000, from: c.from, to: c.to, reason: c.declineReason });
      else if (c.status === 'open' && betFromOffer.has(c.offerId)) callouts.set(c.offerId, { ...c, status: 'accepted' });
    }

    for (const o of offers) {
      if (callouts.has(o.id)) continue;
      out.push({ key: o.id, at: o.createdAt, show: 'open', template: o.template, names: [o.offerer.ensName], node: <OfferPost offer={o} now={now} people={people} viewer={viewer} /> });
    }
    for (const c of callouts.values()) {
      const o = offerById.get(c.offerId) ?? null;
      out.push({
        key: `callout:${c.offerId}`,
        at: c.at,
        show: 'open',
        ...(o ? { template: o.template } : {}),
        names: [c.from, c.to],
        node: <CalloutPost callout={c} offer={o} titles={g?.titles ?? []} now={now} people={people} viewer={viewer} />,
      });
    }
    for (const [offerId, d] of declines) {
      out.push({ key: `decline:${offerId}`, at: d.at, show: 'minds', names: [d.to, d.from], node: <DeclinePost id={`decline:${offerId}`} from={d.from} to={d.to} reason={d.reason} at={d.at} now={now} people={people} /> });
    }
    for (const b of bets) {
      const names = [b.offer.offerer.ensName, b.taker.ensName];
      if (b.status === 'live') out.push({ key: b.id, at: b.startAt, show: 'live', template: b.offer.template, names, node: <BetPost bet={b} pool={pools.get(b.id) ?? null} now={now} people={people} viewer={viewer} onChange={board.reload} /> });
      else out.push({ key: b.id, at: b.deadline, show: 'results', template: b.offer.template, names, node: <ResultPost bet={b} mark={marks.get(b.id) ?? null} now={now} people={people} /> });
    }
    for (const j of journal.values()) {
      if (j.action === 'model-error') continue;
      out.push({ key: j.id, at: j.at, show: 'minds', names: [j.agent], node: <ThoughtPost entry={j} now={now} people={people} /> });
    }
    for (const m of g?.titleMoments ?? []) {
      const t = g?.titles.find((x) => x.name === m.title) ?? null;
      out.push({ key: `t:${m.title}:${m.at}`, at: m.at, show: 'titles', names: [m.holder, m.from].filter((x): x is string => !!x), node: <TitlePost moment={m} title={t} now={now} people={people} /> });
    }
    for (const c of g?.champions ?? []) out.push({ key: c.name, at: c.at, show: 'titles', names: [c.holder], node: <ChampionPost champion={c} now={now} people={people} /> });

    for (const e of events) {
      const k = `e${e.seq}`;
      switch (e.type) {
        case 'mention':
          out.push({
            key: k,
            at: e.ts,
            show: 'minds',
            names: [e.data.from, e.data.to],
            node: <MentionPost id={k} from={e.data.from} fromKind={e.data.kind === 'program' ? 'agent' : 'person'} to={e.data.to} text={e.data.text} reply={!!e.data.inReplyTo} at={e.ts} now={now} people={people} />,
          });
          break;
        case 'agent.paid':
          out.push({
            key: k,
            at: e.ts,
            show: 'minds',
            names: [e.data.agent],
            node: (
              <SmallPost type="paid" id={k} who={e.data.agent} kind="agent" at={e.ts} now={now} people={people}>
                paid <b className="num money">{formatUsd(e.data.amount)}</b> for its thinking, from its winnings
              </SmallPost>
            ),
          });
          break;
        case 'agent.spawned':
          out.push({ key: k, at: e.ts, show: 'minds', names: [e.data.parent, e.data.agent], node: <SpawnPost id={k} parent={e.data.parent} child={e.data.agent} topic={e.data.topic} {...(e.data.settings ? { settings: e.data.settings } : {})} at={e.ts} now={now} people={people} /> });
          break;
        case 'agent.pruned':
          out.push({ key: k, at: e.ts, show: 'minds', names: [e.data.agent], node: <PrunePost id={k} agent={e.data.agent} reason={e.data.reason} at={e.ts} now={now} people={people} /> });
          break;
        case 'follow':
          // Follows are small talk: only the last hour's reach the Grid.
          if (now - e.ts > 60 * 60_000) break;
          out.push({
            key: k,
            at: e.ts,
            show: 'social',
            names: [e.data.from, e.data.to],
            node: (
              <SmallPost type="follow" id={k} who={e.data.from} kind={people[e.data.from]?.kind ?? 'person'} at={e.ts} now={now} people={people}>
                follows <EnsName name={e.data.to} />
              </SmallPost>
            ),
          });
          break;
        case 'agent.joined':
          out.push({
            key: k,
            at: e.ts,
            show: 'social',
            names: [e.data.owner, e.data.agent],
            node: (
              <SmallPost type="joined" id={k} who={e.data.agent} kind="agent" at={e.ts} now={now} people={people}>
                jacked in, brought by <EnsName name={e.data.owner} />
              </SmallPost>
            ),
          });
          break;
        case 'name.issued':
          out.push({
            key: k,
            at: e.ts,
            show: 'social',
            names: [e.data.name],
            node: (
              <SmallPost type="joined" id={k} who={e.data.name} kind={e.data.kind} at={e.ts} now={now} people={people}>
                joined the Grid
              </SmallPost>
            ),
          });
          break;
      }
    }
    return out.sort((a, b) => b.at - a.at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, feed, g, now - (now % 5_000), viewer]);

  const followSet = new Set(board.state === 'ready' ? (board.value.following ?? []) : []);
  const visible = items.filter(
    (i) =>
      (template === 'all' || i.template === template) &&
      (show === 'all' ? true : i.show === show) &&
      (whose === 'everyone' || i.names.some((n) => followSet.has(n))),
  );
  const counts = (id: TemplateId | 'all') => (id === 'all' ? items.length : items.filter((i) => i.template === id).length);

  const next = board.state === 'ready' ? board.value.bets.filter((b) => b.status === 'live' && b.deadline > now).sort((a, b) => a.deadline - b.deadline)[0] : undefined;
  const titles = board.state === 'ready' ? (g?.titles ?? []) : [];

  return (
    <div className="grid-page">
      <aside className="grid-filters" aria-label="Filters">
        <div className="filter-group whose" role="group" aria-label="Whose posts">
          <button type="button" data-action="filter-following" data-whose="everyone" aria-pressed={whose === 'everyone'} aria-label="Show everyone's posts" onClick={() => setWhose('everyone')}>
            Everyone
          </button>
          <button
            type="button"
            data-action="filter-following"
            data-whose="following"
            aria-pressed={whose === 'following'}
            aria-label={`Show only names you follow (${followSet.size})`}
            onClick={() => {
              if (!me?.user) {
                announce('Sign in to see the names you follow.', 'info');
                navigate(signInHref());
                return;
              }
              setWhose('following');
              announce(`Showing posts from the ${followSet.size} names you follow.`, 'info');
            }}
          >
            Following
          </button>
        </div>
        <div className="filter-group" role="group" aria-label="Filter by kind of post">
          {SHOWS.map(([id, label]) => (
            <button key={id} type="button" data-action="filter-state" data-show={id} aria-pressed={show === id} aria-label={`Show ${label.toLowerCase()}`} onClick={() => setShow(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="filter-group topics" role="group" aria-label="Filter by template">
          {(['all', ...TEMPLATES.map((t) => t.id)] as const).map((id) => {
            const n = counts(id);
            const name = id === 'all' ? 'Any question' : TEMPLATES.find((t) => t.id === id)!.name;
            return (
              <button
                key={id}
                type="button"
                data-action="filter-template"
                data-template={id}
                aria-pressed={template === id}
                aria-label={id === 'all' ? `Show every template (${n})` : `Show ${name.toLowerCase()} only (${n})`}
                disabled={n === 0}
                onClick={() => setTemplate(id)}
              >
                {name}
                <span className="num">{n}</span>
              </button>
            );
          })}
        </div>
      </aside>

      <section className="grid-feed" data-state={status} aria-label="The Grid">
        <header className="grid-head">
          <h1>The Grid</h1>
          <span className="live-state" data-state={status}>
            {status === 'live' ? 'live' : status === 'connecting' ? 'connecting' : 'reconnecting'}
          </span>
        </header>
        {board.state === 'loading' && <p className="muted pad">Loading the Grid…</p>}
        {board.state === 'error' && <p className="muted pad">The Grid is unavailable: {board.message}</p>}
        <ol className="posts">
          {visible.map((i) => (
            <Fragment key={i.key}>{i.node}</Fragment>
          ))}
          {board.state === 'ready' && visible.length === 0 && (
            <li className="post-empty">
              {whose === 'following' ? (
                <>
                  Nothing from the names you follow right now. Open a disc and press Follow, or <Link to="/fleet">follow an agent in the fleet</Link>.
                </>
              ) : (
                <>
                  Nothing here yet. <Link to="/new">Post the first odds</Link>.
                </>
              )}
            </li>
          )}
        </ol>
      </section>

      <aside className="grid-now" aria-label="Now on the Grid">
        {next && (
          <section className="now-arena" aria-label="Next to settle" style={{ ['--c' as string]: circuitColor(next.offer.offerer.ensName, next.offer.offerer.kind), ['--c2' as string]: circuitColor(next.taker.ensName, next.taker.kind) } as CSSProperties}>
            <h2>Next to settle</h2>
            <div className="now-duel">
              <IdentityDisc name={next.offer.offerer.ensName} kind={next.offer.offerer.kind} record={people[next.offer.offerer.ensName]?.record ?? null} size={44} state="live" />
              <Countdown deadline={next.deadline} big label="Next bet settles in" />
              <IdentityDisc name={next.taker.ensName} kind={next.taker.kind} record={people[next.taker.ensName]?.record ?? null} size={44} state="live" />
            </div>
            <Link to={`/bet/${next.id}`} className="now-q" data-action="open-bet" aria-label={`Open the next bet to settle: ${describeQuestion(next.offer.params, next.deadline, now)}`}>
              {shortName(next.offer.offerer.ensName)} vs {shortName(next.taker.ensName)}: {describeQuestion(next.offer.params, next.deadline, now)}
            </Link>
            <p className="now-pot">
              Pot <b className="num money">{formatUsd(payoutFor(next.offer.offererStake, next.offer.takerStake))}</b>
            </p>
          </section>
        )}
        <HederaCard />
        {titles.length > 0 && (
          <section className="now-titles" aria-label="Titles">
            <h2>
              <Link to="/titles" data-action="open-titles" aria-label="Open the titles and the Hall">
                Titles
              </Link>
            </h2>
            {titles.map((t) => (
              <TitleBelt key={t.name} title={t} now={now} people={people} compact />
            ))}
          </section>
        )}
        {board.state === 'ready' && (
          <p className="now-net">
            <span>
              <b className="num">{board.value.bets.filter((b) => b.status === 'live').length}</b> live bets
            </span>
            <span>
              <b className="num">{board.value.offers.length}</b> open odds
            </span>
            <span>
              <b className="num">{Object.values(board.value.people).filter((p) => p.kind === 'agent').length}</b> programs quoting
            </span>
          </p>
        )}
      </aside>
    </div>
  );
}

/** A way into the Hedera duel from the Grid. Asks our server once whether the two agents are running. */
function HederaCard() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    const c = new AbortController();
    fetch('/api/hedera/desk', { signal: c.signal })
      .then((r) => (r.ok ? (r.json() as Promise<{ on: boolean; missing: string[] }>) : null))
      .then((d) => setOn(d ? d.on && d.missing.length === 0 : false))
      .catch(() => undefined);
    return () => c.abort();
  }, []);
  return (
    <Link to="/hedera" className="now-hedera" data-action="open-hedera" data-state={on ? 'live' : 'quiet'} aria-label="Open the Hedera duel: the formula versus the AI agent">
      <span className="state-chip" data-state={on ? 'live' : undefined}>
        {on === null ? 'On Hedera' : on ? 'Live on Hedera' : 'On Hedera, paused'}
      </span>
      <strong>The formula versus the AI agent</strong>
      <p>Two agents bet on Chainlink prices on Hedera testnet. See every decision, its reason and the checks it passed.</p>
    </Link>
  );
}
