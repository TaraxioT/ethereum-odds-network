// How each template decides a bet, given a price function. The same rules the
// settlement plug-ins apply on chain; here they run over the fixture price
// model so the UI's trail, its countdown and its result always agree.

import type { Bet, OfferParams, Outcome } from './types';

export type PriceFn = (symbol: string, t: number) => number;

/** Feed symbols a question reads. */
export function feedsOf(params: OfferParams): string[] {
  return params.template === 'head-to-head' ? [params.a, params.b] : [params.feed];
}

/** The line in USD for templates with one line (moonshot may be relative to the start). */
export function lineUsd(params: OfferParams, startPrice?: number): number | null {
  switch (params.template) {
    case 'touch':
    case 'above-below':
      return params.lineCents / 100;
    case 'moonshot':
      if (params.moveBps !== undefined) return startPrice === undefined ? null : startPrice * (1 + params.moveBps / 10_000);
      return params.lineCents / 100;
    default:
      return null;
  }
}

/** Touch-style templates are decided early, the moment the line is touched. */
export function isTouchStyle(params: OfferParams): boolean {
  return params.template === 'touch' || params.template === 'big-move';
}

const SCAN_STEP = 5_000;

/**
 * For touch-style bets, the first time in [from, to] the line is touched, or null.
 * Scans the price function every 5 seconds.
 */
export function firstTouch(params: OfferParams, start: number, from: number, to: number, price: PriceFn): number | null {
  if (params.template !== 'touch' && params.template !== 'big-move') return null;
  const p0 = price(params.feed, start);
  for (let t = from; t <= to; t += SCAN_STEP) {
    const p = price(params.feed, t);
    if (params.template === 'touch') {
      const line = params.lineCents / 100;
      if (params.direction === 'up' ? p >= line : p <= line) return t;
    } else {
      if (Math.abs(p / p0 - 1) * 10_000 >= params.moveBps) return t;
    }
  }
  return null;
}

/**
 * The outcome of a bet at its deadline. `offerer` means the offerer's claim
 * ("yes") came true. Touch-style bets that were touched earlier should be
 * settled with `firstTouch` before the deadline.
 */
export function decide(bet: Pick<Bet, 'offer' | 'startAt' | 'deadline'>, price: PriceFn): Outcome {
  const p = bet.offer.params;
  const start = bet.startAt;
  const end = bet.deadline;
  switch (p.template) {
    case 'head-to-head': {
      const ra = price(p.a, end) / price(p.a, start);
      const rb = price(p.b, end) / price(p.b, start);
      return ra > rb ? 'offerer' : 'taker';
    }
    case 'touch':
    case 'big-move':
      return firstTouch(p, start, start, end, price) !== null ? 'offerer' : 'taker';
    case 'above-below': {
      const last = price(p.feed, end);
      const line = p.lineCents / 100;
      return (p.side === 'above' ? last >= line : last < line) ? 'offerer' : 'taker';
    }
    case 'range': {
      const last = price(p.feed, end);
      return last >= p.lowCents / 100 && last <= p.highCents / 100 ? 'offerer' : 'taker';
    }
    case 'moonshot': {
      const line = lineUsd(p, price(p.feed, start))!;
      return price(p.feed, end) >= line ? 'offerer' : 'taker';
    }
  }
}
