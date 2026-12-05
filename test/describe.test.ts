import { describe, expect, it } from 'vitest';
import { describeClaim, describeQuestion, formatPrice } from '../core/describe';
import { BASE_PRICES, priceAt } from '../core/prices';
import { decide, firstTouch } from '../core/settle';
import type { Bet } from '../core/types';

const now = Date.UTC(2026, 11, 5, 12, 0, 0);

describe('question text', () => {
  it('phrases each template as the offerer claim, in money and UTC', () => {
    expect(describeQuestion({ template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' }, now + 3_600_000, now)).toBe('SOL beats ETH by 13:00 UTC');
    expect(describeQuestion({ template: 'above-below', feed: 'ETH/USD', lineCents: 140_000, side: 'above' }, now, now)).toBe('ETH at or above $1,400 at 12:00 UTC');
    expect(describeQuestion({ template: 'moonshot', feed: 'DOGE/USD', lineCents: 0, moveBps: 1000 }, now, now)).toBe('DOGE up 10% by 12:00 UTC');
    expect(describeClaim({ template: 'above-below', feed: 'BTC/USD', lineCents: 4_380_000, side: 'above' })).toBe('BTC at or above $43,800');
    expect(describeClaim({ template: 'touch', feed: 'BTC/USD', lineCents: 4_420_000, direction: 'up' })).toBe('BTC touches $44,200');
  });

  it('formats prices by size', () => {
    expect(formatPrice('BTC/USD', 43_788)).toBe('$43,788');
    expect(formatPrice('SOL/USD', 55.39)).toBe('$55.39');
    expect(formatPrice('DOGE/USD', 0.0448)).toBe('$0.0448');
    expect(formatPrice('EUR/USD', 1.0828)).toBe('1.0828');
  });
});

describe('fixture price model', () => {
  it('is the live base at the anchor and deterministic', () => {
    expect(priceAt('ETH/USD', now, now)).toBeCloseTo(BASE_PRICES['ETH/USD']!, 6);
    expect(priceAt('BTC/USD', now + 60_000, now)).toBe(priceAt('BTC/USD', now + 60_000, now));
    const p = priceAt('ETH/USD', now + 3_600_000, now);
    expect(p).toBeGreaterThan(1_300);
    expect(p).toBeLessThan(1_460);
  });

  it('freezes closed markets (TSLA on a Saturday)', () => {
    expect(priceAt('TSLA', now + 3_600_000, now)).toBe(BASE_PRICES.TSLA);
  });

  it('settles consistently with the price path', () => {
    const price = (s: string, t: number) => priceAt(s, t, now);
    const offer = { id: 'o', template: 'touch', params: { template: 'touch', feed: 'BTC/USD', lineCents: 1, direction: 'down' }, offerer: { ensName: 'a', address: '0x0', kind: 'person' }, offererStake: '1', takerStake: '1', deadline: now + 600_000, expiresAt: now, status: 'taken', createdAt: now } as Bet['offer'];
    // A $0.01 "dips to" line is never reached.
    expect(firstTouch(offer.params, now, now, now + 600_000, price)).toBeNull();
    expect(decide({ offer, startAt: now, deadline: now + 600_000 }, price)).toBe('taker');
    const up = { ...offer, params: { template: 'touch' as const, feed: 'BTC/USD', lineCents: 1, direction: 'up' as const } };
    expect(decide({ offer: up, startAt: now, deadline: now + 600_000 }, price)).toBe('offerer');
  });
});
