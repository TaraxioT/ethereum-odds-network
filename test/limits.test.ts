import { describe, expect, it } from 'vitest';
import { clipTake, maxPartialTake, MIN_TAKE_MICRO, minTakeFor, sideBetsAllowed, takeAmountAllowed } from '../core/limits';

const usd = (x: number) => BigInt(Math.round(x * 1e6));

describe('take limits (OddsBook v2 MIN_TAKE = 0.5 USDC)', () => {
  it('allows a full fill of any size', () => {
    expect(takeAmountAllowed(usd(5), usd(5))).toEqual({ ok: true });
    expect(takeAmountAllowed(usd(0.3), usd(0.3))).toEqual({ ok: true });
  });

  it('refuses dust takes and dust remainders', () => {
    expect(takeAmountAllowed(1n, usd(5)).ok).toBe(false);
    expect(takeAmountAllowed(usd(0.49), usd(5)).ok).toBe(false);
    expect(takeAmountAllowed(usd(4.6), usd(5)).ok).toBe(false); // leaves 0.4
    expect(takeAmountAllowed(usd(0.5), usd(5))).toEqual({ ok: true });
    expect(takeAmountAllowed(usd(4.5), usd(5))).toEqual({ ok: true });
    expect(takeAmountAllowed(usd(0.5), usd(0.8)).ok).toBe(false); // leaves 0.3
  });

  it('refuses zero, more than left, and empty offers', () => {
    expect(takeAmountAllowed(0n, usd(5)).ok).toBe(false);
    expect(takeAmountAllowed(usd(6), usd(5)).ok).toBe(false);
    expect(takeAmountAllowed(usd(1), 0n).ok).toBe(false);
  });

  it('min and max partial helpers', () => {
    expect(minTakeFor(usd(5))).toBe(MIN_TAKE_MICRO);
    expect(minTakeFor(usd(0.2))).toBe(usd(0.2));
    expect(maxPartialTake(usd(5))).toBe(usd(4.5));
    expect(maxPartialTake(usd(0.9))).toBe(0n);
    expect(maxPartialTake(usd(1))).toBe(usd(0.5));
  });

  it('clips to the nearest allowed take', () => {
    expect(clipTake(usd(0.1), usd(5))).toBe(usd(0.5));
    expect(clipTake(usd(4.9), usd(5))).toBe(usd(5));
    expect(clipTake(usd(4.6), usd(5))).toBe(usd(4.5));
    expect(clipTake(usd(2), usd(5))).toBe(usd(2));
    expect(clipTake(usd(0.3), usd(0.8))).toBe(usd(0.8));
    expect(clipTake(usd(9), usd(5))).toBe(usd(5));
    for (const a of [1n, usd(0.3), usd(1.7), usd(4.7), usd(4.8)]) expect(takeAmountAllowed(clipTake(a, usd(5)), usd(5)).ok).toBe(true);
  });
});

describe('side bets', () => {
  it('are refused on touch and big-move bets only', () => {
    expect(sideBetsAllowed('touch')).toBe(false);
    expect(sideBetsAllowed('big-move')).toBe(false);
    for (const t of ['above-below', 'range', 'moonshot', 'head-to-head']) expect(sideBetsAllowed(t)).toBe(true);
  });
});
