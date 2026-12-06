// What a side bettor is owed on a finished bet: the same arithmetic as OddsBook.claimSide.
import { describe, expect, it } from 'vitest';
import { sideOwed } from '../worker/live/mine';
import { betState } from '../web/lib/bets';
import type { Bet } from '../core/types';

const $ = (d: number) => BigInt(d * 1_000_000);
const book = (o: Partial<Parameters<typeof sideOwed>[0]>) => ({ status: 2, outcome: 1, sideYes: $(6), sideNo: $(4), sideLeft: $(10), sideWinLeft: $(6), ...o });

describe('side-bet claims', () => {
  it('pays a winning side its share of the whole pool', () => {
    expect(sideOwed(book({}), $(3), 0n)).toBe($(5));
  });
  it('pays a losing side nothing', () => {
    expect(sideOwed(book({}), 0n, $(4))).toBe(0n);
  });
  it('refunds everything on a refunded bet or a one-sided pool', () => {
    expect(sideOwed(book({ status: 3 }), $(1), $(2))).toBe($(3));
    expect(sideOwed(book({ sideNo: 0n }), 0n, $(2))).toBe($(2));
  });
  it('owes nothing before settlement or after a claim', () => {
    expect(sideOwed(book({ status: 1 }), $(3), 0n)).toBe(0n);
    expect(sideOwed(book({}), 0n, 0n)).toBe(0n);
  });
});

describe('betState', () => {
  const bet = { status: 'settled', outcome: 'taker', deadline: 0, offer: { offerer: { ensName: 'a.eth' } }, taker: { ensName: 'b.eth' } } as unknown as Bet;
  it("reads a settled bet from the viewer's side, and plainly for a spectator", () => {
    expect(betState(bet, 1, 'a.eth')).toBe('lost');
    expect(betState(bet, 1, 'b.eth')).toBe('won');
    expect(betState(bet, 1, 'c.eth')).toBe('settled');
    expect(betState(bet, 1, 'c.eth', 'no')).toBe('won');
    expect(betState(bet, 1, null)).toBe('settled');
  });
});

import { presetFromJob, presetFromTitle } from '../web/lib/challenge';
describe('challenge presets', () => {
  it("opens a challenge on the agent's own job or the title's question", () => {
    expect(presetFromJob({ kind: 'closes', assets: ['ETH'] })).toEqual({ template: 'above-below', feed: 'ETH/USD' });
    expect(presetFromJob({ kind: 'beats', assets: ['SOL', 'ETH'] })).toEqual({ template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' });
    expect(presetFromTitle('btc-touch.title.oddsdesk.eth')).toEqual({ template: 'touch', feed: 'BTC/USD' });
    expect(presetFromTitle('head-to-head.title.oddsdesk.eth')).toEqual({ template: 'head-to-head' });
    expect(presetFromTitle('top-person.title.oddsdesk.eth')).toBeNull();
  });
});
