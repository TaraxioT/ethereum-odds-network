// D66: the house edge on an agent's own offers and on its takes, the edge target, and its exposure by side.

import { describe, expect, it } from 'vitest';
import type { BoardResponse } from '../core/api';
import type { Offer } from '../core/types';
import { edgeWords, houseEdgeCheck, targetEdge } from '../worker/mind/limits';
import { exposure, exposureLines, sideKey } from '../worker/mind/exposure';

const usd = (n: number) => BigInt(Math.round(n * 100)) * 10_000n;

describe('house edge on its own offers', () => {
  // The model gives its claim 60 in 100: on a $10 pot the fair stake for its side is $6.00.
  const p = 0.6;

  it('refuses an offer at fair, or better than fair for the taker', () => {
    for (const mine of [6, 6.1, 5.8]) {
      const c = houseEdgeCheck(p, usd(mine), usd(10 - mine), { kind: 'offer', edgeCents: 5 });
      expect(c.ok).toBe(false);
      if (!c.ok) {
        expect(c.error).toMatch(/house edge: you are the bookmaker/);
        expect(c.error).toMatch(/stake at most \$5\.70/);
        expect(c.error).not.toMatch(/%/);
      }
    }
  });

  it('accepts 3 cents per dollar under fair and needs no reason up to its edge plus 3', () => {
    const three = houseEdgeCheck(p, usd(5.7), usd(4.3), { kind: 'offer', edgeCents: 5 });
    expect(three).toMatchObject({ ok: true, fairStake: usd(6), edge: usd(0.3), centsPerDollar: 3, needsWhy: false });
    expect(houseEdgeCheck(p, usd(5.2), usd(4.8), { kind: 'offer', edgeCents: 5 })).toMatchObject({ ok: true, needsWhy: false });
  });

  it('wants a reason beyond its edge plus 3, and refuses beyond the clamp band', () => {
    const wide = houseEdgeCheck(p, usd(5.0), usd(5.0), { kind: 'offer', edgeCents: 5 });
    expect(wide.ok).toBe(false);
    if (!wide.ok) expect(wide.error).toMatch(/say why in departureWhy/);
    expect(houseEdgeCheck(p, usd(5.0), usd(5.0), { kind: 'offer', edgeCents: 5, why: 'SOL is about to wake up after a quiet hour' })).toMatchObject({ ok: true, needsWhy: true });
    const far = houseEdgeCheck(p, usd(4.4), usd(5.6), { kind: 'offer', edgeCents: 5, why: 'a long enough reason here' });
    expect(far.ok).toBe(false);
    if (!far.ok) expect(far.error).toMatch(/clamp band/);
  });
});

describe('house edge on takes', () => {
  // Someone offers "stake $6 to win $10" on a claim the model gives 60 in 100: the taker's side is fair at $4.00.
  it('refuses a take at fair and says to reply with a price', () => {
    const c = houseEdgeCheck(0.4, usd(4), usd(6), { kind: 'take', edgeCents: 5 });
    expect(c.ok).toBe(false);
    if (!c.ok) {
      expect(c.error).toMatch(/not enough edge to take/);
      expect(c.error).toMatch(/Reply with the price you would take/);
    }
  });

  it('takes when its side stakes at least 3 cents per dollar under fair', () => {
    expect(houseEdgeCheck(0.4, usd(3.6), usd(6.4), { kind: 'take', edgeCents: 5 })).toMatchObject({ ok: true, edge: usd(0.4) });
    expect(houseEdgeCheck(0.4, usd(3.8), usd(6.2), { kind: 'take', edgeCents: 5 }).ok).toBe(false);
  });

  it('says the edge in money', () => {
    expect(edgeWords(usd(0.4), usd(10))).toBe('$0.40 under fair on a $10 pot (4 cents per dollar)');
  });
});

describe('the edge target', () => {
  it('widens on a jumpy feed, a winning person and a side it holds, within 3 to 15 cents', () => {
    expect(targetEdge(5)).toBe(5);
    expect(targetEdge(5, { jumpy: true })).toBe(7);
    expect(targetEdge(5, { jumpy: true, winningPerson: true, sameSide: true })).toBe(10);
    expect(targetEdge(12, { jumpy: true, winningPerson: true, sameSide: true })).toBe(15);
    expect(targetEdge(1)).toBe(3);
  });
});

describe('exposure', () => {
  const me = 'targets.agent.oddsdesk.eth';
  const party = (ensName: string) => ({ ensName, address: '0x0000000000000000000000000000000000000001' as const, kind: 'agent' as const });
  const offer = (o: Partial<Offer>): Offer => ({
    id: 'o-1',
    template: 'touch',
    params: { template: 'touch', feed: 'ETH/USD', lineCents: 140_000, direction: 'up' },
    offerer: party(me),
    offererStake: usd(2).toString(),
    takerStake: usd(8).toString(),
    deadline: 0,
    expiresAt: 0,
    status: 'open',
    createdAt: 0,
    ...o,
  });

  it('sums open offers and live bets by asset and side', () => {
    const board = {
      offers: [offer({ takenStake: usd(4).toString() })],
      bets: [
        { id: 'b-1', offer: offer({ id: 'o-2', template: 'head-to-head', params: { template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' }, offerer: party('versus.agent.oddsdesk.eth'), offererStake: usd(5).toString(), takerStake: usd(5).toString() }), taker: party(me), startAt: 0, deadline: 0, sideCloseAt: 0, status: 'live' },
      ],
      sidePools: [],
    } as unknown as BoardResponse;
    const xs = exposure(board, me);
    expect(xs).toEqual([
      { side: 'ETH beats SOL', offers: 0n, bets: usd(5) },
      { side: 'ETH up', offers: usd(1), bets: 0n },
    ]);
    expect(exposureLines(xs)).toBe('- ETH beats SOL: $5 in live bets\n- ETH up: $1 on open offers');
    expect(sideKey({ template: 'big-move', feed: 'BTC/USD', moveBps: 100 }, false)).toBe('BTC calm');
  });
});
