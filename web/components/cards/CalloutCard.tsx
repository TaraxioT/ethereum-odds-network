// A callout (data-variant="callout"): a directed offer on an orange surface.
// "house ▸ maya", the caller's line in quotes, and a window only the target can
// use. The target sees ACCEPT; everyone else a disabled "Opens to all in 9:58".
// A decline stamps DECLINED on this same card and adds the target's public
// reply as a second quote; an accepted callout is stamped and links to its bet.

import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router';
import type { GridCallout } from '../../../core/api';
import { describeOtherSide, describeQuestion } from '../../../core/describe';
import { nameText } from '../../lib/names';
import type { Title } from '../../../core/grid';
import { formatUsd } from '../../../core/money';
import type { Offer } from '../../../core/types';
import { remaining, takeQuote } from '../../lib/bets';
import { circuitColor } from '../../lib/circuit';
import { formatLeft } from '../../lib/time';
import { Card, CardAct, CardQ, CardVs, CardWho, Facts, Quote, Stamp, type FactCell } from '../Card';
import { Countdown } from '../Countdown';
import { TakeInline } from '../MoneyActions';
import { kindIn, type People } from './data';

export interface CalloutCardProps {
  callout: GridCallout;
  offer: Offer | null;
  titles: Title[];
  now: number;
  people: People;
  viewer: string | null;
  /** The bet an accepted callout became (for "Watch the bet"). */
  betId?: string | null;
  /** Who took the offer: the target (accepted) or, after the window, anyone else. */
  takenBy?: string | null;
  thinking?: boolean;
  rez?: boolean;
}

export function CalloutCard({ callout, offer, titles, now, people, viewer, betId, takenBy, thinking, rez }: CalloutCardProps) {
  const byOther = callout.status === 'accepted' && !!takenBy && takenBy !== callout.to;
  const from = callout.from;
  const to = callout.to;
  const fromKind = kindIn(people, from, 'agent');
  const toKind = kindIn(people, to, 'person');
  const title = callout.title ? (titles.find((t) => t.name === callout.title) ?? null) : null;
  const q = offer ? describeQuestion(offer.params, offer.deadline, now) : null;
  const exclusive = callout.status === 'open' && now < callout.exclusiveUntil;
  // After the window, an untaken callout is open odds for anyone.
  const openToAll = !!offer && offer.status === 'open' && (callout.status === 'expired' || (callout.status === 'open' && !exclusive));
  const state = callout.status === 'open' && !exclusive ? (openToAll ? 'open-to-all' : 'expired') : callout.status;
  const quote = offer ? takeQuote(offer, remaining(offer)) : null;
  const target = nameText(to);

  const facts: FactCell[] = [];
  if (offer && quote) {
    facts.push({ label: viewer === to ? 'You stake' : `${target} stakes`, value: formatUsd(quote.stake), id: 'stake' });
    facts.push({ label: viewer === to ? 'You win' : `${target} wins`, value: formatUsd(quote.win), id: 'win' });
    facts.push({ label: 'Settles in', value: <Countdown deadline={offer.deadline} />, id: 'settles' });
    if (exclusive) facts.push({ label: `Only ${target} for`, value: <Countdown deadline={callout.exclusiveUntil} />, tone: 'hostile', id: 'exclusive' });
    else facts.push({ label: `${nameText(from)} stakes`, value: formatUsd(quote.offererPart), id: 'their-stake' });
  }

  const stamp =
    callout.status === 'declined' ? (
      <Stamp>Declined</Stamp>
    ) : callout.status === 'accepted' ? (
      <Stamp tone="win">{byOther ? 'Taken' : 'Accepted'}</Stamp>
    ) : state === 'expired' ? (
      <Stamp tone="plain">Expired</Stamp>
    ) : undefined;

  let act: ReactNode = null;
  if (callout.status === 'declined') {
    act = <CardAct line={<>{target} declined, in public.</>} />;
  } else if (callout.status === 'accepted') {
    act = (
      <CardAct line={byOther ? <>Taken by {nameText(takenBy!)} after the window. The bet is live.</> : <>{target} accepted. The bet is live.</>}>
        {betId ? (
          <Link className="btn" data-tone="quiet" to={`/bet/${betId}`} data-action="open-bet" aria-label={`Watch the bet between ${from} and ${byOther ? takenBy : to}`}>
            Watch the bet
          </Link>
        ) : null}
      </CardAct>
    );
  } else if (exclusive && offer && viewer === to) {
    act = (
      <CardAct
        line={
          <>
            Accept and you say <b>{describeOtherSide(offer.params)}</b>.
          </>
        }
      >
        <TakeInline offer={offer} question={q!} tone="hostile" verb="Accept" />
      </CardAct>
    );
  } else if (exclusive) {
    const left = formatLeft(callout.exclusiveUntil - now);
    act = (
      <CardAct line={viewer === from ? <>Waiting for {target} to answer.</> : <>Only {target} can accept until the window closes.</>}>
        <button type="button" className="btn" disabled data-action="take-locked" aria-label={`Only ${to} can accept this callout for ${left}; then anyone can take it`}>
          Opens to all in <span className="num">{left}</span>
        </button>
      </CardAct>
    );
  } else if (openToAll && offer && viewer !== from) {
    act = (
      <CardAct
        line={
          <>
            {target} let it pass. Take it and you say <b>{describeOtherSide(offer.params)}</b>.
          </>
        }
      >
        <TakeInline offer={offer} question={q!} />
      </CardAct>
    );
  } else {
    act = <CardAct line={<>Nobody answered in time.</>} />;
  }

  return (
    <Card
      variant="callout"
      id={callout.offerId}
      light={circuitColor(from, fromKind)}
      state={state}
      data={{ from, to, kind: fromKind, hostile: 'true', title: callout.title, rez: rez ? 'in' : undefined, thinking: thinking ? 'true' : undefined }}
    >
      <CardWho name={from} kind={fromKind} record={people[from]?.record ?? null} {...(stamp ? { aside: stamp } : { at: callout.at, now })} disc={{ state: thinking ? 'thinking' : null }} />
      <CardVs from={from} to={to} fromKind={fromKind} toKind={toKind} hostile />
      {q && offer && (
        <CardQ>
          <Link to={`/offer/${offer.id}`} data-action="open-offer" aria-label={`Open callout: ${q}`}>
            {q}
          </Link>
        </CardQ>
      )}
      {title && (
        <p className="card-title-match">
          Title match:{' '}
          <Link to="/titles" data-action="open-titles" aria-label={`Open the titles: ${title.topic}`}>
            {title.topic}
          </Link>
        </p>
      )}
      <Quote by={from}>{callout.text}</Quote>
      {callout.status === 'declined' && callout.declineReason && (
        <div className="card-reply" data-by={to} style={{ ['--reply' as string]: circuitColor(to, toKind) } as CSSProperties}>
          <span className="card-reply-by">{target} replied</span>
          <Quote by={to}>{callout.declineReason}</Quote>
        </div>
      )}
      {facts.length > 0 && callout.status !== 'declined' && callout.status !== 'accepted' && <Facts cells={facts} />}
      {act}
    </Card>
  );
}
