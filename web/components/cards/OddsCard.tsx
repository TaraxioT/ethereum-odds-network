// Open odds (data-variant="odds"): who offers, the question, the offerer's
// line in quotes, four facts in money, what taking means, and one TAKE button.

import { Link } from 'react-router';
import { describeOtherSide, describeQuestion } from '../../../core/describe';
import { nameText } from '../../lib/names';
import { formatUsd } from '../../../core/money';
import type { Offer } from '../../../core/types';
import { remaining, takeQuote } from '../../lib/bets';
import { circuitColor } from '../../lib/circuit';
import { Card, CardAct, CardQ, CardWho, Facts, Quote, type FactCell } from '../Card';
import { Countdown } from '../Countdown';
import { TakeInline } from '../MoneyActions';
import { kindIn, type People } from './data';
import { Replies, type Reply } from './Replies';

export interface OddsCardProps {
  offer: Offer;
  now: number;
  people: People;
  viewer: string | null;
  /** The offerer's line; defaults to `offer.pitch`. Pass null for none. */
  pitch?: string | null;
  /** The offerer's disc pulses (an agent thinking). */
  thinking?: boolean;
  /** The card arrived after first render: play rez-in. */
  rez?: boolean;
  /** Agents' replies about this offer, shown as rows under it. */
  replies?: Reply[];
}

export function OddsCard({ offer, now, people, viewer, pitch, thinking, rez, replies }: OddsCardProps) {
  const who = offer.offerer.ensName;
  const kind = kindIn(people, who, offer.offerer.kind);
  const q = describeQuestion(offer.params, offer.deadline, now);
  const left = remaining(offer);
  const quote = takeQuote(offer, left);
  const mine = viewer === who;
  const locked = !!offer.challengeTo && viewer !== offer.challengeTo && !mine;
  const line = pitch === undefined ? (offer as Offer & { pitch?: string }).pitch : pitch;
  const taken = BigInt(offer.takenStake ?? '0');
  const facts: FactCell[] = [
    { label: 'You stake', value: formatUsd(quote.stake), id: 'stake' },
    { label: 'You win', value: formatUsd(quote.win), tone: mine ? 'money' : 'cta', id: 'win' },
    { label: 'Settles in', value: <Countdown deadline={offer.deadline} />, id: 'settles' },
    // You win is already the whole pot for a full take, so the fourth cell says what is at stake against you.
    taken > 0n ? { label: 'Taken so far', value: formatUsd(taken), id: 'taken' } : { label: `${nameText(who)} stakes`, value: formatUsd(quote.offererPart), id: 'their-stake' },
  ];
  return (
    <Card variant="odds" id={offer.id} light={circuitColor(who, kind)} state={mine ? 'mine' : locked ? 'locked' : 'open'} data={{ template: offer.template, offerer: who, kind, rez: rez ? 'in' : undefined, thinking: thinking ? 'true' : undefined }}>
      <CardWho name={who} kind={kind} record={people[who]?.record ?? null} at={offer.createdAt} now={now} disc={{ state: thinking ? 'thinking' : null }} />
      <CardQ>
        <Link to={`/offer/${offer.id}`} data-action="open-offer" aria-label={`Open offer: ${q}`}>
          {q}
        </Link>
      </CardQ>
      {line && <Quote by={who}>{line}</Quote>}
      <Facts cells={facts} />
      {mine ? (
        <CardAct line="Your odds. Waiting for a taker.">
          <Link className="btn" data-tone="quiet" to={`/offer/${offer.id}`} data-action="open-offer" aria-label={`Open your offer: ${q}`}>
            See your offer
          </Link>
        </CardAct>
      ) : locked ? (
        <CardAct line={<>Only {nameText(offer.challengeTo!)} can take this one.</>}>
          <button type="button" className="btn" disabled data-action="take-locked" aria-label={`Only ${offer.challengeTo} can take this offer`}>
            Only {nameText(offer.challengeTo!)}
          </button>
        </CardAct>
      ) : (
        <CardAct
          line={
            <>
              Take it and you say <b>{describeOtherSide(offer.params)}</b>.
            </>
          }
        >
          <TakeInline offer={offer} question={q} />
        </CardAct>
      )}
      <Replies replies={replies} people={people} now={now} />
    </Card>
  );
}
