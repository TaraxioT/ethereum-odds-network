// One lane on the board: an open offer or a bet between two named sides.
// Cyan is the offerer's money, amber the other side's; they meet at a white
// tick with both stakes in money. The right end is the quote (open offers)
// or the taker's name (bets). The crowd's side pool sits next to the price.

import { Link } from 'react-router';
import type { PersonSummary } from '../../core/api';
import { assetLabel, describeQuestion, templateName } from '../../core/describe';
import { formatUsd, payoutFor, toBigUnits } from '../../core/money';
import { feedsOf } from '../../core/settle';
import type { Bet, Offer, Party, SidePool } from '../../core/types';
import { betState, remaining, takeQuote, type UiState } from '../lib/bets';
import { Countdown } from './Countdown';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';
import { QuoteButton } from './QuoteButton';

export type LaneItem = { kind: 'offer'; offer: Offer } | { kind: 'bet'; bet: Bet; pool?: SidePool | null };

function recordLine(p?: PersonSummary): string {
  if (!p || p.record.bets === 0) return 'No record yet';
  return `${p.record.won} won of ${p.record.won + p.record.lost}`;
}

function Who({ party, people, side, align }: { party: Party; people: Record<string, PersonSummary>; side: 'yes' | 'no'; align: 'start' | 'end' }) {
  const p = people[party.ensName];
  return (
    <div className="who" data-side={side} data-align={align}>
      <span className="who-id">
        <EnsName name={party.ensName} side={side} />
        <span className="who-rec">
          {party.kind === 'agent' ? 'agent · ' : ''}
          {recordLine(p)}
        </span>
      </span>
      <IdentityDisc name={party.ensName} kind={party.kind} record={p?.record ?? null} side={side} size={32} />
    </div>
  );
}

export function laneState(item: LaneItem, now: number, viewer?: string | null): UiState {
  return item.kind === 'offer' ? 'open' : betState(item.bet, now, viewer);
}

export function BetLane({ item, people, now, viewer, index = 0, onHot }: { item: LaneItem; people: Record<string, PersonSummary>; now: number; viewer?: string | null; index?: number; onHot?: () => void }) {
  const offer = item.kind === 'offer' ? item.offer : item.bet.offer;
  const state = laneState(item, now, viewer);
  const q = describeQuestion(offer.params, offer.deadline, now);
  const yes = toBigUnits(offer.offererStake);
  const no = toBigUnits(offer.takerStake);
  const share = Number(yes) / Number(yes + no);
  const takenShare = item.kind === 'offer' ? Number(toBigUnits(offer.takenStake ?? '0')) / Number(no) : 1;
  const href = item.kind === 'offer' ? `/offer/${offer.id}` : `/bet/${item.bet.id}`;
  const pool = item.kind === 'bet' ? item.pool : null;
  const feeds = feedsOf(offer.params).map(assetLabel).join(' vs ');

  let right;
  if (item.kind === 'offer') {
    const left = remaining(offer);
    const quote = takeQuote(offer, left);
    right = (
      <div className="lane-take">
        <QuoteButton
          to={href}
          stake={quote.stake}
          win={quote.win}
          label={`Open ${offer.offerer.ensName}'s offer on ${q}: stake ${formatUsd(quote.stake)} to win ${formatUsd(quote.win)}`}
        />
        {offer.challengeTo && (
          <span className="lane-challenge">
            Challenge to <EnsName name={offer.challengeTo} link={false} />
          </span>
        )}
      </div>
    );
  } else {
    const bet = item.bet;
    const pot = payoutFor(bet.offer.offererStake, bet.offer.takerStake);
    const winner = bet.status === 'settled' ? (bet.outcome === 'offerer' ? bet.offer.offerer : bet.taker) : null;
    right = (
      <div className="lane-take lane-taker">
        <Who party={bet.taker} people={people} side="no" align="start" />
        {winner && (
          <span className="lane-result" data-winner={winner === bet.offer.offerer ? 'yes' : 'no'}>
            {winner.ensName.split('.')[0]} won {formatUsd(pot)}
          </span>
        )}
        {bet.status === 'refunded' && <span className="lane-result" data-winner="none">Refunded</span>}
      </div>
    );
  }

  return (
    <li className="lane" data-state={state} data-kind={item.kind} data-id={item.kind === 'offer' ? offer.id : item.bet.id} data-template={offer.template} style={{ ['--i' as string]: index }} onPointerEnter={onHot} onFocus={onHot}>
      <div className="lane-when">
        {state === 'open' || state === 'live' || state === 'settling' ? <Countdown deadline={offer.deadline} /> : <span className="lane-done num">{state === 'refunded' ? 'refunded' : 'settled'}</span>}
        <span className="lane-when-sub">{item.kind === 'offer' ? 'open offer' : state === 'live' ? 'live bet' : state === 'settling' ? 'deadline passed' : 'settled'}</span>
      </div>
      <div className="lane-what">
        <Link className="q" to={href} data-action={item.kind === 'offer' ? 'open-offer' : 'open-bet'} aria-label={`${item.kind === 'offer' ? 'Open offer' : 'Open bet'}: ${q}`}>
          {q}
        </Link>
        <span className="meta">
          {templateName(offer.template)} · {feeds} on Pyth
          {item.kind === 'offer' && toBigUnits(offer.takenStake ?? '0') > 0n && (
            <>
              {' '}
              · <b className="num">{formatUsd(remaining(offer))}</b> of {formatUsd(no)} still open
            </>
          )}
          {pool && (pool.yesTotal !== '0' || pool.noTotal !== '0') && (
            <span className="crowd" title="Side bets from the crowd">
              {' '}
              · crowd <b className="num yes">{formatUsd(pool.yesTotal)}</b> yes <b className="num no">{formatUsd(pool.noTotal)}</b> no
            </span>
          )}
        </span>
      </div>
      <Who party={offer.offerer} people={people} side="yes" align="end" />
      <div className="trail" style={{ ['--p' as string]: share }}>
        <span className="visually-hidden">
          {offer.offerer.ensName} stakes {formatUsd(yes)}; the other side stakes {formatUsd(no)}.
        </span>
        <i className="t-yes" aria-hidden="true" />
        <span className="t-meet" aria-hidden="true">
          <b className="num yes">{formatUsd(yes)}</b>
          <u />
          <b className="num no">{formatUsd(no)}</b>
        </span>
        <i className="t-no" aria-hidden="true">
          <i className="t-fill" style={{ width: `${Math.min(100, takenShare * 100)}%` }} />
        </i>
      </div>
      {right}
    </li>
  );
}
