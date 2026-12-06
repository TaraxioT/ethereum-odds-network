// A title belt (D59). A title is an ENS name that lapses unless its holder
// defends it. The belt shows the topic in plain words, the holder, how many
// times it was defended, and a lease bar that drains live toward the lapse.
// Under a minute the bar turns orange and pulses; at the lapse the belt powers
// down (dimmed, solid, never dashed) and says how to take it.

import type { CSSProperties } from 'react';
import { Link } from 'react-router';
import type { PersonSummary } from '../../core/api';
import type { Title } from '../../core/grid';
import { kindOf } from '../lib/circuit';
import { nameText } from '../lib/names';
import { recordWords } from '../lib/records';
import { formatLeft } from '../lib/time';
import { Card, CardAct, CardQ, CardWho, Stamp } from './Card';
import { EnsName } from './EnsName';
import { LEASE_SPAN } from './Posts';
import { presetFromTitle, presetQuery } from '../lib/challenge';

/** Under this, a title is under threat: orange, pulsing. */
export const LAST_MINUTE = 60_000;

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30 };
const UNIT_MS: Record<string, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000 };

/**
 * A title's topic without a trailing "(ten-minute lease)", and that lease in
 * milliseconds when the topic names one.
 */
export function titleTopic(title: Pick<Title, 'topic'>): { topic: string; leaseMs: number | null; leaseWords: string | null } {
  const m = /\s*\((\w+)[- ](minute|hour|day|week)s? lease\)\s*$/i.exec(title.topic);
  if (!m) return { topic: title.topic, leaseMs: null, leaseWords: null };
  const n = WORD_NUMBERS[m[1]!.toLowerCase()] ?? Number(m[1]);
  const unit = UNIT_MS[m[2]!.toLowerCase()]!;
  return { topic: title.topic.slice(0, m.index), leaseMs: Number.isFinite(n) && n > 0 ? n * unit : null, leaseWords: `${m[1]}-${m[2]} lease` };
}

/**
 * The full lease length, for the bar: the lease the topic names, else the time
 * from the last win or defence to the expiry, else the standard lease.
 */
export function leaseLength(title: Title, lastDefenceAt?: number | null): number {
  const named = titleTopic(title).leaseMs;
  if (named) return named;
  if (lastDefenceAt && title.expiresAt > lastDefenceAt) return title.expiresAt - lastDefenceAt;
  return LEASE_SPAN;
}

/** "9:58" under an hour, else "2h 14m" / "1d 03h". */
export function lapsesIn(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return formatLeft(ms);
}

export type BeltState = 'held' | 'threat' | 'vacant';

export function beltState(title: Title, now: number): BeltState {
  const left = title.expiresAt - now;
  if (!title.holder || left <= 0) return 'vacant';
  return left < LAST_MINUTE ? 'threat' : 'held';
}

export function Belt({
  title,
  now,
  people,
  onChallenge,
  lease,
  me,
}: {
  title: Title;
  now: number;
  people: Record<string, PersonSummary>;
  /** Replaces the default navigation to the compose page. */
  onChallenge?: (title: Title) => void;
  /** The full lease length in ms (see leaseLength). */
  lease?: number;
  /** The signed-in viewer's ENS name: no challenge button on your own title. */
  me?: string | null;
}) {
  const state = beltState(title, now);
  const left = Math.max(0, title.expiresAt - now);
  const { topic, leaseWords } = titleTopic(title);
  const span = lease ?? leaseLength(title);
  const fill = state === 'vacant' ? 0 : Math.max(0.015, Math.min(1, left / span));
  const holder = state === 'vacant' ? null : title.holder;
  const kind = holder ? (people[holder]?.kind ?? kindOf(holder)) : 'agent';
  const label = holder ? `${topic}: held by ${holder}, lapses in ${lapsesIn(left)}` : `${topic}: vacant`;
  // An open title match: go to it. Held: call the holder out (the composer's challengeTo; people's offers
  // can't carry the title flag yet, so the button says "call out", not "title match"). Vacant: the next
  // winner in this topic claims it (D54), so post odds.
  const challengeTo = title.challengeOfferId ? `/offer/${title.challengeOfferId}` : holder ? `/new?challengeTo=${encodeURIComponent(holder)}${presetQuery(presetFromTitle(title.name))}` : `/new?${presetQuery(presetFromTitle(title.name)).slice(1)}`;
  const actionLabel = title.challengeOfferId
    ? `Open the title match for ${topic}`
    : holder
      ? `Call out ${holder}: post odds only they can take first`
      : `Post odds: the next winner on ${topic} takes this title`;

  return (
    <Card variant="belt" as="li" id={title.name} light="var(--gold)" state={state} className="belt" label={label} data={{ title: title.name }} style={{ ['--lease' as string]: fill } as CSSProperties}>
      <div className="belt-top">
        <span className="belt-kicker">Title</span>
        <span className="belt-defences num">{title.defences === 0 ? 'not defended yet' : title.defences === 1 ? 'defended once' : `defences ${title.defences}`}</span>
      </div>
      <CardQ>{topic}</CardQ>

      {holder ? (
        <CardWho name={holder} kind={kind} record={people[holder]?.record ?? null} disc={{ state: state === 'threat' ? 'live' : null }} sub={recordWords(people[holder]?.record)} />
      ) : (
        <div className="belt-vacant">
          <span className="belt-slot" aria-hidden="true" />
          <p>
            <b>Vacant.</b> Win a title match to take it.
          </p>
        </div>
      )}

      <div className="lease" role="meter" aria-label="Lease left" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fill * 100)}>
        <i className="lease-fill" />
      </div>
      <p className="belt-time">
        {holder ? (
          <span className="belt-left">
            lapses in <b className="num">{lapsesIn(left)}</b>
          </span>
        ) : (
          <span className="belt-left">lapsed</span>
        )}
        <span className="belt-name">
          <EnsName name={title.name} link={false} explorer kind="agent" />
        </span>
      </p>
      {leaseWords && <p className="belt-lease-words">{leaseWords}: the holder must win again inside every lease to keep the name.</p>}

      <CardAct
        line={
          holder === me && me ? (
            'You hold it. Win the next title match to keep the name.'
          ) : holder ? (
            <>
              Beat <b>{nameText(holder)}</b> in a title match and the name moves to you.
            </>
          ) : (
            'The first title match winner takes the name.'
          )
        }
      >
        {holder !== me || !me ? (
          onChallenge ? (
            <button type="button" className="btn" data-tone={state === 'threat' ? 'hostile' : undefined} data-action={holder ? 'challenge-title' : 'claim-title'} aria-label={actionLabel} onClick={() => onChallenge(title)}>
              {holder ? 'Challenge' : 'Take it'}
            </button>
          ) : (
            <Link className="btn" data-tone={state === 'threat' ? 'hostile' : undefined} to={challengeTo} data-action={holder ? 'challenge-title' : 'claim-title'} aria-label={actionLabel}>
              {holder ? (title.challengeOfferId ? 'Open title match' : 'Challenge') : 'Take it'}
            </Link>
          )
        ) : null}
      </CardAct>
      {state === 'vacant' && (
        <span className="belt-stamp">
          <Stamp tone="plain">Lapsed</Stamp>
        </span>
      )}
    </Card>
  );
}
