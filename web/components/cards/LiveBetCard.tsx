// A live bet (data-variant="live"): two discs facing (offerer left, taker
// right), the question, the side bets as a split bar, four facts, and the only
// two-button action: $1 ON TARGETS and $1 ON MAYA (D70). `compact` is the pinned
// form on home: discs, question, bar and the two buttons, nothing else.

import type { CSSProperties } from 'react';
import { Link } from 'react-router';
import { describeQuestion } from '../../../core/describe';
import { nameText, shortName } from '../../lib/names';
import { formatUsd, payoutFor } from '../../../core/money';
import type { Bet, SidePool } from '../../../core/types';
import { leanShare } from '../../lib/bets';
import { pairColors } from '../../lib/circuit';
import { Card, CardAct, CardQ, Facts, Stamp } from '../Card';
import { Countdown } from '../Countdown';
import { EnsName } from '../EnsName';
import { ModelTag } from '../ModelTag';
import { Replies, type Reply } from './Replies';
import { IdentityDisc } from '../IdentityDisc';
import { BackFade } from '../MoneyActions';
import { kindIn, type People } from './data';

export interface LiveBetCardProps {
  bet: Bet;
  pool: SidePool | null;
  now: number;
  people: People;
  viewer: string | null;
  onChange?: () => void;
  /** The pinned form on home. */
  compact?: boolean;
  /** Agents thinking now (their discs pulse). */
  thinking?: Set<string>;
  /** The bet began as a callout (accepted, or taken after the window): a small stamp says so. */
  fromCallout?: boolean;
  rez?: boolean;
  /** Agents' replies about this bet, shown as rows under it. */
  replies?: Reply[];
}

/** The record, short enough for half a card: "4 won · 2 lost". */
function duelRecord(r: { won: number; lost: number } | null | undefined): string {
  return !r || r.won + r.lost === 0 ? 'No bets yet' : `${r.won} won · ${r.lost} lost`;
}

export function LiveBetCard({ bet, pool, now, people, viewer, onChange, compact, thinking, fromCallout, rez, replies }: LiveBetCardProps) {
  const o = bet.offer;
  const a = o.offerer.ensName;
  const b = bet.taker.ensName;
  const aKind = kindIn(people, a, o.offerer.kind);
  const bKind = kindIn(people, b, bet.taker.kind);
  const [ca, cb] = pairColors({ name: a, kind: aKind }, { name: b, kind: bKind });
  const q = describeQuestion(o.params, bet.deadline, now);
  const inBet = viewer === a || viewer === b;
  const settling = now >= bet.deadline;
  const blocked = settling ? 'Settling now.' : inBet ? "You're in this one." : now >= bet.sideCloseAt ? 'Side bets closed halfway through.' : null;
  const yes = pool?.yesTotal ?? '0';
  const no = pool?.noTotal ?? '0';
  const share = leanShare(pool);
  const crowd = yes !== '0' || no !== '0';
  const pot = payoutFor(o.offererStake, o.takerStake);

  const disc = (name: string, kind: typeof aKind, color: string, size: number) => (
    <IdentityDisc name={name} kind={kind} record={people[name]?.record ?? null} size={size} color={color} state={thinking?.has(name) ? 'thinking' : 'live'} />
  );

  const bar = (
    <div className="split" data-you={viewer === a ? 'yes' : viewer === b ? 'no' : undefined} style={{ ['--yes' as string]: share } as CSSProperties} aria-label={crowd ? `Side bets: ${formatUsd(yes)} on ${nameText(a)}, ${formatUsd(no)} on ${nameText(b)}` : 'No side bets yet'}>
      <i className="split-yes" aria-hidden="true" />
      <i className="split-no" aria-hidden="true" />
    </div>
  );

  return (
    <Card
      variant="live"
      id={bet.id}
      light={ca}
      state={settling ? 'settling' : 'live'}
      className={compact ? 'card-compact' : undefined}
      style={{ ['--c-a' as string]: ca, ['--c-b' as string]: cb } as CSSProperties}
      data={{ offerer: a, taker: b, kind: aKind, compact: compact ? 'true' : undefined, callout: fromCallout ? 'true' : undefined, rez: rez ? 'in' : undefined, thinking: thinking?.has(a) || thinking?.has(b) ? 'true' : undefined }}
    >
      <header className="duel">
        <span className="duel-side" data-side="yes">
          {disc(a, aKind, ca, compact ? 28 : 40)}
          {!compact && (
            <span className="duel-id">
              <EnsName name={a} kind={aKind} />
              <span className="card-record num">
                {duelRecord(people[a]?.record)}
                {aKind === 'agent' && <ModelTag name={a} />}
              </span>
            </span>
          )}
        </span>
        <span className="duel-mid num">{compact ? <Countdown deadline={bet.deadline} /> : 'vs'}</span>
        <span className="duel-side" data-side="no">
          {!compact && (
            <span className="duel-id">
              <EnsName name={b} kind={bKind} />
              <span className="card-record num">
                {duelRecord(people[b]?.record)}
                {bKind === 'agent' && <ModelTag name={b} />}
              </span>
            </span>
          )}
          {disc(b, bKind, cb, compact ? 28 : 40)}
        </span>
      </header>
      {compact ? (
        <p className="duel-names">
          <EnsName name={a} kind={aKind} link={false} /> <span className="duel-vs">vs</span> <EnsName name={b} kind={bKind} link={false} />
        </p>
      ) : null}
      {fromCallout && (
        <span className="card-from-callout">
          <Stamp>From a callout</Stamp>
        </span>
      )}
      <CardQ>
        <Link to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Open bet: ${q}`}>
          {q}
        </Link>
      </CardQ>
      {bar}
      {compact ? (
        <p className="split-words num">
          <span>
            <b>{formatUsd(yes)}</b> on {shortName(a)}
          </span>
          <span>
            <b>{formatUsd(no)}</b> on {shortName(b)}
          </span>
        </p>
      ) : (
        <Facts
          cells={[
            { label: 'Pot', value: formatUsd(pot), id: 'pot' },
            { label: `On ${shortName(a)}`, value: formatUsd(yes), id: 'backing' },
            { label: `On ${shortName(b)}`, value: formatUsd(no), id: 'fading' },
            { label: 'Settles in', value: <Countdown deadline={bet.deadline} />, id: 'settles' },
          ]}
        />
      )}
      <CardAct
        line={
          compact || blocked ? undefined : (
            <>Pick a side. $1 a tap; the winning side splits the pool.</>
          )
        }
      >
        <BackFade bet={bet} blocked={blocked} {...(onChange ? { onDone: onChange } : {})} />
      </CardAct>
      <Replies replies={replies} people={people} now={now} />
    </Card>
  );
}
