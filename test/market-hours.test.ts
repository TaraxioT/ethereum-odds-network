// D76: stocks are back. A fixed-line question (above/below or a range at a time) needs its market open only at the
// deadline; touch and head-to-head questions still need it open for the whole bet.

import { describe, expect, it } from 'vitest';
import { BadRequest, checkMarketsOpen, isFixedLine } from '../worker/live/params';
import { marketsOpen } from '../worker/agents/strategy';
import { closedNow } from '../worker/agents/history';
import type { OfferParams } from '../core/types';

// Saturday 5 December 2026, 10:00 New York (every non-crypto market is shut).
const SAT = Date.UTC(2026, 11, 5, 15, 0);
// Monday 7 December 2026, 10:00 New York (US equities trade).
const MON = Date.UTC(2026, 11, 7, 15, 0);
// Saturday 12 December 2026, 10:00 New York (shut again).
const NEXT_SAT = Date.UTC(2026, 11, 12, 15, 0);

const above: OfferParams = { template: 'above-below', feed: 'TSLA', lineCents: 40_000, side: 'above' };
const range: OfferParams = { template: 'range', feed: 'QQQ', lowCents: 50_000, highCents: 52_000 };
const touch: OfferParams = { template: 'touch', feed: 'TSLA', lineCents: 42_000, direction: 'up' };
const h2h: OfferParams = { template: 'head-to-head', a: 'TSLA', b: 'QQQ' };

const refused = (f: () => void): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof BadRequest ? e.message : String(e);
  }
};

describe('market hours (D76)', () => {
  it('knows which questions are fixed-line', () => {
    expect(isFixedLine(above)).toBe(true);
    expect(isFixedLine(range)).toBe(true);
    expect(isFixedLine(touch)).toBe(false);
    expect(isFixedLine(h2h)).toBe(false);
  });

  it('lets a fixed-line question be posted while closed when the deadline is in open hours', () => {
    expect(refused(() => checkMarketsOpen(above, SAT + 15_000, MON))).toBeNull();
    expect(refused(() => checkMarketsOpen(range, SAT + 15_000, MON))).toBeNull();
    expect(marketsOpen(above, SAT, MON)).toBe(true);
  });

  it('refuses a fixed-line question whose deadline falls while the market is shut', () => {
    expect(refused(() => checkMarketsOpen(above, MON, NEXT_SAT))).toMatch(/closed at that deadline/);
    expect(marketsOpen(above, MON, NEXT_SAT)).toBe(false);
  });

  it('still needs the whole window open for touch and head-to-head', () => {
    expect(refused(() => checkMarketsOpen(touch, SAT + 15_000, MON))).toMatch(/closed then/);
    expect(marketsOpen(touch, SAT, MON)).toBe(false);
    expect(marketsOpen(h2h, SAT, MON)).toBe(false);
    expect(marketsOpen(touch, MON, MON + 30 * 60_000)).toBe(true);
  });

  it('crypto never closes; stocks are closed on a Saturday', () => {
    expect(closedNow('ETH/USD', SAT)).toBe(false);
    expect(closedNow('TSLA', SAT)).toBe(true);
    expect(closedNow('TSLA', MON)).toBe(false);
  });
});
