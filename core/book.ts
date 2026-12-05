// The book: current offers, bets and side pools, folded from the event log.
// The log is the single source of truth; this read model is rebuilt from it.
// Pure: the Worker uses it in DATA=fixtures now, and on indexed chain events later.

import type { EventEnvelope } from './events';
import { toBigUnits, toUnitsString } from './money';
import type { Bet, Offer, SidePool, UsdcUnits } from './types';

export interface Book {
  offers: Map<string, Offer>;
  bets: Map<string, Bet>;
  sidePools: Map<string, SidePool>;
  /** Reaction counts per bet: emoji -> count. */
  reactions: Map<string, Record<string, number>>;
  /** Highest seq folded in. */
  latestSeq: number;
  /** Time of the last event folded in. */
  latestTs: number;
}

export function emptyBook(): Book {
  return { offers: new Map(), bets: new Map(), sidePools: new Map(), reactions: new Map(), latestSeq: 0, latestTs: 0 };
}

/** What is still open to take on an offer (taker-side units). */
export function remainingStake(offer: Offer): bigint {
  return toBigUnits(offer.takerStake) - toBigUnits(offer.takenStake ?? '0');
}

/** Apply one event. Unknown references are ignored so a replay never throws. */
export function applyEvent(book: Book, e: EventEnvelope): void {
  book.latestSeq = Math.max(book.latestSeq, e.seq);
  book.latestTs = Math.max(book.latestTs, e.ts);
  switch (e.type) {
    case 'offer.posted':
      book.offers.set(e.data.offer.id, { ...e.data.offer });
      break;
    case 'offer.cancelled': {
      const o = book.offers.get(e.data.offerId);
      if (o && o.status === 'open') book.offers.set(o.id, { ...o, status: 'cancelled' });
      break;
    }
    case 'offer.expired': {
      const o = book.offers.get(e.data.offerId);
      if (o && o.status === 'open') book.offers.set(o.id, { ...o, status: 'expired' });
      break;
    }
    case 'offer.taken': {
      const bet = e.data.bet;
      book.bets.set(bet.id, { ...bet });
      const o = book.offers.get(bet.offer.id);
      if (o) {
        const taken = toBigUnits(o.takenStake ?? '0') + toBigUnits(bet.offer.takerStake);
        const full = taken >= toBigUnits(o.takerStake);
        book.offers.set(o.id, { ...o, takenStake: toUnitsString(taken), status: full ? 'taken' : o.status });
      }
      if (!book.sidePools.has(bet.id)) book.sidePools.set(bet.id, { betId: bet.id, yesTotal: '0', noTotal: '0', entries: [] });
      break;
    }
    case 'sidebet.placed': {
      const pool = book.sidePools.get(e.data.betId) ?? { betId: e.data.betId, yesTotal: '0', noTotal: '0', entries: [] };
      const add = (a: UsdcUnits) => toUnitsString(toBigUnits(a) + toBigUnits(e.data.amount));
      book.sidePools.set(e.data.betId, {
        betId: pool.betId,
        yesTotal: e.data.side === 'yes' ? add(pool.yesTotal) : pool.yesTotal,
        noTotal: e.data.side === 'no' ? add(pool.noTotal) : pool.noTotal,
        entries: [...pool.entries, { party: e.data.party, side: e.data.side, amount: e.data.amount, at: e.ts }],
      });
      break;
    }
    case 'bet.settled': {
      const b = book.bets.get(e.data.betId);
      if (b && b.status === 'live') {
        book.bets.set(b.id, { ...b, status: 'settled', outcome: e.data.outcome, ...(e.data.txHash ? { settleTx: e.data.txHash } : {}) });
      }
      break;
    }
    case 'bet.refunded': {
      const b = book.bets.get(e.data.betId);
      if (b && b.status === 'live') book.bets.set(b.id, { ...b, status: 'refunded' });
      break;
    }
    case 'reaction': {
      const r = { ...(book.reactions.get(e.data.betId) ?? {}) };
      r[e.data.emoji] = (r[e.data.emoji] ?? 0) + 1;
      book.reactions.set(e.data.betId, r);
      break;
    }
    default:
      break;
  }
}

export function foldBook(events: Iterable<EventEnvelope>, into: Book = emptyBook()): Book {
  for (const e of events) applyEvent(into, e);
  return into;
}
