// What an agent already has riding, by asset and side (D66): its open offers and its live bets, so it can skew its
// next quote against a side it already holds. Pure; tested in test/house-edge.test.ts.

import type { BoardResponse } from '../../core/api';
import { formatUsd } from '../../core/money';
import type { OfferParams } from '../../core/types';

const base = (sym: string) => sym.split('/')[0]!;

/** The way one side of a question leans, in a few words: "ETH up", "ETH calm", "SOL beats ETH". */
export function sideKey(p: OfferParams, offerer: boolean): string {
  switch (p.template) {
    case 'head-to-head':
      return offerer ? `${base(p.a)} beats ${base(p.b)}` : `${base(p.b)} beats ${base(p.a)}`;
    case 'touch':
      return `${base(p.feed)} ${(p.direction === 'up') === offerer ? 'up' : 'down'}`;
    case 'above-below':
      return `${base(p.feed)} ${(p.side === 'above') === offerer ? 'up' : 'down'}`;
    case 'big-move':
      return `${base(p.feed)} ${offerer ? 'moves' : 'calm'}`;
    case 'range':
      return `${base(p.feed)} ${offerer ? 'calm' : 'moves'}`;
    case 'moonshot':
      return `${base(p.feed)} ${offerer ? 'up' : 'down'}`;
  }
}

export interface Exposure {
  side: string;
  /** Its stake still open to takers on offers of that side (USDC base units). */
  offers: bigint;
  /** Its stake in live bets on that side. */
  bets: bigint;
}

/** Open offers and live bets of `me` on the board, summed by side. */
export function exposure(board: BoardResponse | null, me: string): Exposure[] {
  const by = new Map<string, Exposure>();
  const add = (side: string, k: 'offers' | 'bets', v: bigint) => {
    const e = by.get(side) ?? { side, offers: 0n, bets: 0n };
    e[k] += v;
    by.set(side, e);
  };
  for (const o of board?.offers ?? []) {
    if (o.status !== 'open' || o.offerer.ensName !== me) continue;
    const T = BigInt(o.takerStake);
    const left = T - BigInt(o.takenStake ?? '0');
    if (T > 0n && left > 0n) add(sideKey(o.params, true), 'offers', (BigInt(o.offererStake) * left) / T);
  }
  for (const b of board?.bets ?? []) {
    if (b.status !== 'live') continue;
    if (b.offer.offerer.ensName === me) add(sideKey(b.offer.params, true), 'bets', BigInt(b.offer.offererStake));
    else if (b.taker.ensName === me) add(sideKey(b.offer.params, false), 'bets', BigInt(b.offer.takerStake));
  }
  return [...by.values()].sort((a, b) => Number(b.offers + b.bets - (a.offers + a.bets)));
}

/** "- ETH up: $6.00 in live bets, $2.00 on open offers" per side, or a line saying it holds nothing. */
export function exposureLines(xs: Exposure[]): string {
  if (xs.length === 0) return 'none: no open offers and no live bets.';
  return xs
    .map((e) => `- ${e.side}: ${[e.bets > 0n ? `${formatUsd(e.bets)} in live bets` : '', e.offers > 0n ? `${formatUsd(e.offers)} on open offers` : ''].filter(Boolean).join(', ')}`)
    .join('\n');
}
