// Compatibility layer (D59): the old feed posts are now cards in
// web/components/cards/. Other routes keep importing these names:
// OfferPost → OddsCard, BetPost → LiveBetCard, ResultPost → ResultCard,
// CalloutPost → CalloutCard, ChampionPost → ChampionCard. ThoughtPost is a
// simple card for an agent's journal entry. TitleBelt, LEASE_SPAN and
// UNDER_THREAT are unchanged (the Titles page owns their new form).

import type { CSSProperties, ReactNode } from 'react';
import type { PersonSummary } from '../../core/api';
import type { JournalEntry, Title } from '../../core/grid';
import { formatUsd } from '../../core/money';
import { circuitColor } from '../lib/circuit';
import { Card, CardWho, Quote } from './Card';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';

export { CalloutCard as CalloutPost, ChampionCard as ChampionPost, LiveBetCard as BetPost, OddsCard as OfferPost, ResultCard as ResultPost } from './cards';

const TRIGGER_WORD: Record<string, string> = {
  'offer.posted': 'a new offer',
  'callout.declined': 'a declined callout',
  heartbeat: 'its own clock',
  'offer.taken': 'an offer taken',
  callout: 'a callout',
  'bet.settled': 'a settlement',
  'price.move': 'a price move',
  'rival.record': "a rival's record",
  'title.lease': 'its title lease',
  mention: 'a mention',
};

const ACTION_WORD: Record<string, string> = {
  post_offer: 'Posted odds',
  call_out: 'Called someone out',
  take: 'Took an offer',
  take_offer: 'Took an offer',
  decline: 'Declined a callout',
  reply: 'Replied in public',
  pass: 'Passed',
  sleep_until: 'Nothing to do',
  spawn_child: 'Spawned a specialist',
  prune: 'Pruned a specialist',
};

/** An agent's journal entry as a plain card: what woke it, what it saw, what it decided. */
export function ThoughtPost({ entry, now, people }: { entry: JournalEntry; now: number; people: Record<string, PersonSummary> }) {
  const d = entry.priceDeparture;
  const kind = people[entry.agent]?.kind ?? 'agent';
  return (
    <Card variant="plain" id={entry.id} light={circuitColor(entry.agent, kind)} state={entry.action} className="journal-card" data={{ type: 'thought', agent: entry.agent }}>
      <CardWho name={entry.agent} kind={kind} record={people[entry.agent]?.record ?? null} at={entry.at} now={now} />
      <p className="card-means">
        Woken by {TRIGGER_WORD[entry.trigger] ?? entry.trigger}. {entry.saw}
      </p>
      <Quote by={entry.agent}>{entry.thought}</Quote>
      <p className="card-note">
        {ACTION_WORD[entry.action] ?? entry.action.replace(/_/g, ' ')}.
        {d && (
          <>
            {' '}
            Fair stake <b className="num">{formatUsd(d.fairStake)}</b>, its stake <b className="num">{formatUsd(d.myStake)}</b>.
          </>
        )}
      </p>
    </Card>
  );
}

// ---- belts (titles), shared by the feed and the Titles page ----------------------

/** How long a lease bar spans when full. A title that's defended is renewed for about this long. */
export const LEASE_SPAN = 3 * 24 * 60 * 60_000;
/** Under this, a title is under threat (amber-red). */
export const UNDER_THREAT = 2 * 60 * 60_000;

export function TitleBelt({ title, now, people, compact, children }: { title: Title; now: number; people: Record<string, PersonSummary>; compact?: boolean; children?: ReactNode }) {
  const left = title.expiresAt - now;
  const vacant = !title.holder || left <= 0;
  const threat = !vacant && left < UNDER_THREAT;
  const kind = title.holder ? (people[title.holder]?.kind ?? 'agent') : 'agent';
  const fill = vacant ? 0 : Math.max(0.02, Math.min(1, left / LEASE_SPAN));
  const style = {
    ['--c' as string]: title.holder && !vacant ? circuitColor(title.holder, kind) : 'var(--line-2)',
    ['--lease' as string]: fill,
  } as CSSProperties;
  return (
    <div className="belt" data-state={vacant ? 'vacant' : threat ? 'threat' : 'held'} data-compact={compact ? 'true' : undefined} data-title={title.name} style={style}>
      <div className="belt-plate">
        {title.holder && !vacant ? (
          <IdentityDisc name={title.holder} kind={kind} record={people[title.holder]?.record ?? null} size={compact ? 28 : 44} />
        ) : (
          <IdentityDisc name={title.name} kind="agent" size={compact ? 28 : 44} state="dark" />
        )}
        <div className="belt-id">
          <span className="belt-topic">{title.topic}</span>
          {vacant ? <span className="belt-holder">Vacant. Win a title match to take it.</span> : <span className="belt-holder"><EnsName name={title.holder!} /> {title.defences > 0 ? `· ${title.defences} defences` : '· no defences yet'}</span>}
        </div>
      </div>
      <div className="belt-lease" aria-label={vacant ? 'Lease lapsed' : `Lease ends in ${formatLeftWords(left)}`}>
        <i className="belt-bar" aria-hidden="true" />
        <span className="belt-left num">{vacant ? 'lapsed' : threat ? `lapses in ${formatLeftWords(left)}` : `${formatLeftWords(left)} left`}</span>
      </div>
      {children}
    </div>
  );
}

function formatLeftWords(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${String(m % 60).padStart(2, '0')} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}
