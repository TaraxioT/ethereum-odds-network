// A live bet as one row (D81): the question and its clock, the two names, the
// tug of war, the pot and who would win now. In the rail's "Live now", on the
// Cup page's live attempts and, with the side-bet buttons, on the Live tab.

import { Link } from 'react-router';
import { describeQuestion } from '../../../core/describe';
import { formatUsd, payoutFor } from '../../../core/money';
import type { Bet, SidePool } from '../../../core/types';
import { nameText } from '../../lib/names';
import { startUsd, trackModel } from '../../lib/standing';
import { formatLeft } from '../../lib/time';
import { kindIn, type People } from '../cards/data';
import { EnsName } from '../EnsName';
import { BackFade } from '../MoneyActions';
import { Tug } from './Track';

export function LiveRow({
  bet,
  prices,
  people,
  viewer,
  now,
  pool,
  sides,
  note,
  onChange,
}: {
  bet: Bet;
  prices: Record<string, number>;
  people: People;
  viewer: string | null;
  now: number;
  pool?: SidePool | null;
  /** Show the $1 side-bet buttons (the Live tab). */
  sides?: boolean;
  /** A line under the row (the Cup: "A win here makes priya 2 of 3"). */
  note?: string;
  onChange?: () => void;
}) {
  const o = bet.offer;
  const a = o.offerer.ensName;
  const b = bet.taker.ensName;
  const q = describeQuestion(o.params, bet.deadline, now);
  const m = trackModel(o.params, prices, startUsd(bet.startPrices));
  const ahead = m?.offererAhead ?? null;
  const state = ahead === null ? 'even' : ahead ? 'a' : 'b';
  const mine = viewer === a || viewer === b;
  const settling = now >= bet.deadline;
  const lead = ahead === null ? 'Too close to call' : `${nameText(ahead ? a : b)} would win now`;
  const blocked = settling ? 'Settling now.' : mine ? "You're in this one." : now >= bet.sideCloseAt ? 'Backing closed halfway through.' : null;
  return (
    <div className="liverow" data-variant="live" data-id={bet.id} data-state={state} data-mine={mine ? 'true' : undefined} data-you={viewer === a ? 'a' : viewer === b ? 'b' : undefined}>
      <p className="liverow-q">
        <Link to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Watch the bet live: ${q}`}>
          {mine && <span className="mine">Your bet </span>}
          {q}
        </Link>
        <span className="num">{settling ? 'settling' : formatLeft(bet.deadline - now)}</span>
      </p>
      <p className="liverow-names">
        <span className="side-a">
          <EnsName name={a} kind={kindIn(people, a, o.offerer.kind)} />
        </span>
        <span className="side-b">
          <EnsName name={b} kind={kindIn(people, b, bet.taker.kind)} />
        </span>
      </p>
      <Tug share={m?.share ?? 0.5} state={state} label={lead} you={viewer === a ? 'a' : viewer === b ? 'b' : null} />
      <p className="liverow-foot">
        <span>
          pot <b>{formatUsd(payoutFor(o.offererStake, o.takerStake))}</b>
        </span>
        <span className="lead">{lead}</span>
      </p>
      {note && <p className="attempt">{note}</p>}
      {sides && <BackFade bet={bet} blocked={blocked} {...(onChange ? { onDone: onChange } : {})} />}
      {sides && pool && (pool.yesTotal !== '0' || pool.noTotal !== '0') && (
        <p className="liverow-foot">
          <span>
            <b>{formatUsd(pool.yesTotal)}</b> behind {nameText(a)}
          </span>
          <span>
            <b>{formatUsd(pool.noTotal)}</b> behind {nameText(b)}
          </span>
        </p>
      )}
    </div>
  );
}
