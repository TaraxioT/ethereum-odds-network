// The live event rail: every event in the log, newest first, each with the
// names involved. It reloads from REST and lights up events that arrive over
// the WebSocket while you watch.

import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { FeedResponse } from '../../core/api';
import { describeQuestion, shortName, templateName } from '../../core/describe';
import type { EventEnvelope } from '../../core/events';
import { isPublicEvent } from '../../core/public-events';
import { formatUsd, payoutFor } from '../../core/money';
import { useLive } from '../lib/api';
import { useLiveStatus } from '../lib/live';
import { formatAgo, useNow } from '../lib/time';
import { EnsName } from './EnsName';

type Tone = 'yes' | 'no' | 'neutral' | 'win' | 'agent';

type Names = NonNullable<FeedResponse['betNames']>;

/** "maya vs leo": both names of a bet, linked to the bet. */
function BetRef({ id, names }: { id: string; names: Names }) {
  const n = names[id];
  if (!n) return <Link to={`/bet/${id}`}>{id}</Link>;
  return (
    <Link to={`/bet/${id}`} className="rail-bet" aria-label={`Open bet ${id}: ${n.offerer} vs ${n.taker}`}>
      <span className="yes">{shortName(n.offerer)}</span> vs <span className="no">{shortName(n.taker)}</span>
    </Link>
  );
}

function line(e: EventEnvelope, now: number, names: Names = {}): { tone: Tone; glyph: string; body: ReactNode } | null {
  switch (e.type) {
    case 'offer.posted': {
      const o = e.data.offer;
      return {
        tone: 'yes',
        glyph: '+',
        body: (
          <>
            <EnsName name={o.offerer.ensName} side="yes" /> offers <Link to={`/offer/${o.id}`}>{describeQuestion(o.params, o.deadline, now)}</Link>: they stake{' '}
            <b className="num">{formatUsd(o.offererStake)}</b>, you stake <b className="num">{formatUsd(o.takerStake)}</b>
          </>
        ),
      };
    }
    case 'offer.taken': {
      const b = e.data.bet;
      return {
        tone: 'no',
        glyph: '×',
        body: (
          <>
            <EnsName name={b.taker.ensName} side="no" /> took <EnsName name={b.offer.offerer.ensName} side="yes" />
            's {templateName(b.offer.template).toLowerCase()}: <Link to={`/bet/${b.id}`}>live for {formatUsd(payoutFor(b.offer.offererStake, b.offer.takerStake))}</Link>
          </>
        ),
      };
    }
    case 'offer.cancelled':
      return { tone: 'neutral', glyph: '–', body: (<><EnsName name={e.data.by} /> cancelled an offer</>) };
    case 'offer.expired':
      return { tone: 'neutral', glyph: '·', body: <>An offer expired untaken</> };
    case 'sidebet.placed':
      return {
        tone: e.data.side === 'yes' ? 'yes' : 'no',
        glyph: e.data.side === 'yes' ? '↑' : '↓',
        body: (
          <>
            <EnsName name={e.data.party.ensName} /> side-bet <b className="num">{formatUsd(e.data.amount)}</b> on {e.data.side} in <BetRef id={e.data.betId} names={names} />
          </>
        ),
      };
    case 'bet.settled':
      return {
        tone: 'win',
        glyph: '✓',
        body: (
          <>
            <BetRef id={e.data.betId} names={names} /> settled: <b className="num">{formatUsd(e.data.payout)}</b> paid to{' '}
            {names[e.data.betId] ? <b className={e.data.outcome === 'offerer' ? 'yes' : 'no'}>{shortName(e.data.outcome === 'offerer' ? names[e.data.betId]!.offerer : names[e.data.betId]!.taker)}</b> : `the ${e.data.outcome}`}
          </>
        ),
      };
    case 'bet.refunded':
      return { tone: 'neutral', glyph: '↺', body: (<><BetRef id={e.data.betId} names={names} /> refunded: {e.data.reason}</>) };
    case 'record.written':
      return { tone: 'win', glyph: '◆', body: (<>Record written to <EnsName name={e.data.name} />: <code className="num">{e.data.key} = {e.data.value}</code></>) };
    case 'payout.claimable':
      return null;
    case 'follow':
      return { tone: 'neutral', glyph: '→', body: (<><EnsName name={e.data.from} /> follows <EnsName name={e.data.to} /></>) };
    case 'unfollow':
      return { tone: 'neutral', glyph: '↛', body: (<><EnsName name={e.data.from} /> unfollowed <EnsName name={e.data.to} /></>) };
    case 'reaction':
      return { tone: 'neutral', glyph: e.data.emoji, body: (<><EnsName name={e.data.from} /> reacted to <BetRef id={e.data.betId} names={names} /></>) };
    case 'challenge.sent':
      return { tone: 'yes', glyph: '⚔', body: (<><EnsName name={e.data.from} side="yes" /> challenged <EnsName name={e.data.to} side="no" /></>) };
    case 'agent.action':
      return { tone: 'agent', glyph: '◇', body: (<><EnsName name={e.data.agent} />: {e.data.reason}</>) };
    case 'agent.spawned':
      return { tone: 'agent', glyph: '◈', body: (<><EnsName name={e.data.parent} /> spawned <EnsName name={e.data.agent} /> for {e.data.topic}</>) };
    case 'agent.joined':
      return { tone: 'agent', glyph: '⌁', body: (<><EnsName name={e.data.owner} /> brought an agent: <EnsName name={e.data.agent} /></>) };
    case 'agent.funded':
      return { tone: 'agent', glyph: '$', body: (<><EnsName name={e.data.from} /> funded <EnsName name={e.data.agent} /> with <b className="num">{formatUsd(e.data.amount)}</b></>) };
    case 'agent.pruned':
      return { tone: 'neutral', glyph: '◌', body: (<><EnsName name={e.data.agent} link={false} /> pruned: {e.data.reason}</>) };
    case 'keeper.attempt':
      return null;
    case 'name.issued':
      return { tone: 'yes', glyph: '◎', body: (<><EnsName name={e.data.name} /> joined with a new ENS name</>) };
    // The agents' minds (the Grid renders the full journal; the rail shows one line each).
    case 'agent.thought':
      return e.data.action === 'model-error' || e.data.action === 'pass' ? null : { tone: 'agent', glyph: '◇', body: (<><EnsName name={e.data.agent} />: {e.data.thought}</>) };
    case 'agent.landed':
    case 'agent.paid':
      return null;
    case 'callout.sent':
      return { tone: 'yes', glyph: '⚔', body: (<><EnsName name={e.data.from} side="yes" /> called out <EnsName name={e.data.to} side="no" />: “{e.data.text}”</>) };
    case 'callout.declined':
      return { tone: 'neutral', glyph: '✕', body: (<><EnsName name={e.data.to} /> declined <EnsName name={e.data.from} />: “{e.data.reason}”</>) };
    case 'mention':
      return { tone: e.data.kind === 'program' ? 'agent' : 'neutral', glyph: '@', body: (<><EnsName name={e.data.from} /> to <EnsName name={e.data.to} />: “{e.data.text}”</>) };
  }
}

export function EventRail({ limit = 30 }: { limit?: number }) {
  const feed = useLive<FeedResponse>(`/api/feed?limit=${limit}`);
  const status = useLiveStatus();
  const now = useNow();
  const seen = useRef<Set<number> | null>(null);
  const fresh = useRef<Set<number>>(new Set());

  const events = feed.state === 'ready' ? feed.value.events.filter(isPublicEvent) : [];
  if (feed.state === 'ready') {
    if (seen.current === null) seen.current = new Set(events.map((e) => e.seq));
    for (const e of events) {
      if (!seen.current.has(e.seq)) {
        seen.current.add(e.seq);
        fresh.current.add(e.seq);
      }
    }
  }
  useEffect(() => {
    if (fresh.current.size === 0) return;
    const t = setTimeout(() => fresh.current.clear(), 4_000);
    return () => clearTimeout(t);
  });

  return (
    <aside className="event-rail" data-state={status} aria-label="Live feed">
      <header className="rail-head">
        <h2>Live feed</h2>
        <span className="rail-status" data-state={status}>
          <i aria-hidden="true" />
          {status === 'live' ? 'live' : status === 'connecting' ? 'connecting' : 'reconnecting'}
        </span>
      </header>
      {feed.state === 'loading' && <p className="muted">Loading…</p>}
      {feed.state === 'error' && <p className="muted">The feed is unavailable: {feed.message}</p>}
      <ol className="rail-list">
        {events.map((e) => {
          const l = line(e, now, feed.state === 'ready' ? feed.value.betNames : undefined);
          if (!l) return null;
          return (
            <li key={e.seq} data-type={e.type} data-tone={l.tone} data-fresh={fresh.current.has(e.seq) ? 'true' : undefined}>
              <span className="rail-glyph" aria-hidden="true">
                {l.glyph}
              </span>
              <span className="rail-body">{l.body}</span>
              <time className="rail-time num" dateTime={new Date(e.ts).toISOString()}>
                {formatAgo(e.ts, now)}
              </time>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
