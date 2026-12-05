// The live event rail: every event in the log, newest first, each with the
// names involved. It reloads from REST and lights up events that arrive over
// the WebSocket while you watch.

import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { FeedResponse } from '../../core/api';
import { describeQuestion, templateName } from '../../core/describe';
import type { EventEnvelope } from '../../core/events';
import { formatUsd, payoutFor } from '../../core/money';
import { useLive } from '../lib/api';
import { useLiveStatus } from '../lib/live';
import { formatAgo, useNow } from '../lib/time';
import { EnsName } from './EnsName';

type Tone = 'yes' | 'no' | 'neutral' | 'win' | 'agent';

function line(e: EventEnvelope, now: number): { tone: Tone; glyph: string; body: ReactNode } | null {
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
            <EnsName name={e.data.party.ensName} /> side-bet <b className="num">{formatUsd(e.data.amount)}</b> on {e.data.side} in <Link to={`/bet/${e.data.betId}`}>{e.data.betId}</Link>
          </>
        ),
      };
    case 'bet.settled':
      return {
        tone: 'win',
        glyph: '✓',
        body: (
          <>
            <Link to={`/bet/${e.data.betId}`}>{e.data.betId}</Link> settled: <b className="num">{formatUsd(e.data.payout)}</b> paid to the {e.data.outcome === 'offerer' ? 'offerer' : 'taker'}
          </>
        ),
      };
    case 'bet.refunded':
      return { tone: 'neutral', glyph: '↺', body: (<><Link to={`/bet/${e.data.betId}`}>{e.data.betId}</Link> refunded: {e.data.reason}</>) };
    case 'record.written':
      return { tone: 'win', glyph: '◆', body: (<>Record written to <EnsName name={e.data.name} />: <code className="num">{e.data.key} = {e.data.value}</code></>) };
    case 'payout.claimable':
      return null;
    case 'follow':
      return { tone: 'neutral', glyph: '→', body: (<><EnsName name={e.data.from} /> follows <EnsName name={e.data.to} /></>) };
    case 'reaction':
      return { tone: 'neutral', glyph: e.data.emoji, body: (<><EnsName name={e.data.from} /> reacted to <Link to={`/bet/${e.data.betId}`}>{e.data.betId}</Link></>) };
    case 'challenge.sent':
      return { tone: 'yes', glyph: '⚔', body: (<><EnsName name={e.data.from} side="yes" /> challenged <EnsName name={e.data.to} side="no" /></>) };
    case 'agent.action':
      return { tone: 'agent', glyph: '◇', body: (<><EnsName name={e.data.agent} />: {e.data.reason}</>) };
    case 'agent.spawned':
      return { tone: 'agent', glyph: '◈', body: (<><EnsName name={e.data.parent} /> spawned <EnsName name={e.data.agent} /> for {e.data.topic}</>) };
    case 'agent.pruned':
      return { tone: 'neutral', glyph: '◌', body: (<><EnsName name={e.data.agent} link={false} /> pruned: {e.data.reason}</>) };
    case 'keeper.attempt':
      return null;
  }
}

export function EventRail({ limit = 30 }: { limit?: number }) {
  const feed = useLive<FeedResponse>(`/api/feed?limit=${limit}`);
  const status = useLiveStatus();
  const now = useNow();
  const seen = useRef<Set<number> | null>(null);
  const fresh = useRef<Set<number>>(new Set());

  const events = feed.state === 'ready' ? feed.value.events : [];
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
          const l = line(e, now);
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
