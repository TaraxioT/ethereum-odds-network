// Placeholder board: proves the web app reads the same API the real UI will.
// S1 replaces this with the real feed.

import { useEffect, useState } from 'react';
import type { EventEnvelope } from '../../core/events';
import { formatUsd, stakeToWin } from '../../core/money';
import { announce } from '../announce';

interface Health {
  ok: boolean;
  commit: string;
  data: string;
  network: string;
  chainId: number;
  rpcBlock: number | null;
  hermes: boolean;
}

interface FeedResponse {
  now: number;
  latestSeq: number;
  events: EventEnvelope[];
}

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; message: string };

function useJson<T>(url: string): Load<T> {
  const [load, setLoad] = useState<Load<T>>({ state: 'loading' });
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(url, { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        setLoad({ state: 'ready', value: (await res.json()) as T });
      })
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted) setLoad({ state: 'error', message: String(err) });
      });
    return () => ctrl.abort();
  }, [url]);
  return load;
}

function describe(e: EventEnvelope): string {
  switch (e.type) {
    case 'offer.posted': {
      const o = e.data.offer;
      return `${o.offerer.ensName} offers ${o.template}: ${stakeToWin(o.takerStake, o.offererStake)}`;
    }
    case 'offer.taken':
      return `${e.data.bet.taker.ensName} took ${e.data.bet.offer.offerer.ensName}'s ${e.data.bet.offer.template}`;
    case 'offer.cancelled':
      return `${e.data.by} cancelled ${e.data.offerId}`;
    case 'offer.expired':
      return `${e.data.offerId} expired`;
    case 'sidebet.placed':
      return `${e.data.party.ensName} side-bet ${formatUsd(e.data.amount)} on ${e.data.side} in ${e.data.betId}`;
    case 'bet.settled':
      return `${e.data.betId} settled for the ${e.data.outcome}: ${formatUsd(e.data.payout)} paid`;
    case 'bet.refunded':
      return `${e.data.betId} refunded (${e.data.reason})`;
    case 'record.written':
      return `${e.data.name} record is now ${e.data.value}`;
    case 'payout.claimable':
      return `${e.data.to} can claim ${formatUsd(e.data.amount)}`;
    case 'follow':
      return `${e.data.from} follows ${e.data.to}`;
    case 'reaction':
      return `${e.data.from} reacted ${e.data.emoji} to ${e.data.betId}`;
    case 'challenge.sent':
      return `${e.data.from} challenged ${e.data.to}`;
    case 'agent.action':
      return `${e.data.agent}: ${e.data.action} (${e.data.reason})`;
    case 'agent.spawned':
      return `${e.data.parent} spawned ${e.data.agent} for ${e.data.topic}`;
    case 'agent.pruned':
      return `${e.data.agent} pruned (${e.data.reason})`;
    case 'keeper.attempt':
      return `keeper ${e.data.action} ${e.data.betId}: ${e.data.ok ? 'ok' : (e.data.error ?? 'failed')}`;
  }
}

export function HomePage() {
  const health = useJson<Health>('/api/health');
  const feed = useJson<FeedResponse>('/api/feed?limit=50');

  useEffect(() => {
    if (feed.state === 'ready') announce(`Feed loaded, ${feed.value.events.length} events`);
  }, [feed]);

  return (
    <div className="home">
      <section className="panel" data-state={health.state} aria-label="Service health">
        <h2>Health</h2>
        {health.state === 'ready' ? (
          <dl className="health">
            <dt>Commit</dt>
            <dd className="num">{health.value.commit}</dd>
            <dt>Data</dt>
            <dd>{health.value.data}</dd>
            <dt>Network</dt>
            <dd>
              {health.value.network} <span className="num">({health.value.chainId})</span>
            </dd>
            <dt>Block</dt>
            <dd className="num">{health.value.rpcBlock ?? 'no answer'}</dd>
            <dt>Hermes</dt>
            <dd>{health.value.hermes ? 'reachable' : 'unreachable'}</dd>
          </dl>
        ) : (
          <p className="muted">{health.state === 'loading' ? 'Checking…' : health.message}</p>
        )}
      </section>

      <section className="panel" data-state={feed.state} aria-label="Feed">
        <h2>Feed</h2>
        {feed.state === 'ready' ? (
          <ol className="feed">
            {feed.value.events.map((e) => (
              <li key={e.seq} data-type={e.type}>
                <span className="num seq">#{e.seq}</span>
                <span className="type">{e.type}</span>
                <span>{describe(e)}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">{feed.state === 'loading' ? 'Loading…' : feed.message}</p>
        )}
      </section>
    </div>
  );
}
