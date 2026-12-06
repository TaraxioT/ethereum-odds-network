import { describe, expect, it } from 'vitest';
import { formatUsd, parseUsd, payoutFor, stakeToWin, usd } from '../core/money';

describe('parseUsd', () => {
  it('parses dollars into 6-decimal base units', () => {
    expect(parseUsd('2')).toBe(2_000_000n);
    expect(parseUsd('2.5')).toBe(2_500_000n);
    expect(parseUsd('$1,234.56')).toBe(1_234_560_000n);
    expect(parseUsd('0.000001')).toBe(1n);
    expect(parseUsd('-0.75')).toBe(-750_000n);
  });

  it('rejects junk and more than 6 decimals', () => {
    expect(() => parseUsd('abc')).toThrow();
    expect(() => parseUsd('1.0000001')).toThrow();
  });
});

describe('formatUsd', () => {
  it('drops cents on whole amounts', () => {
    expect(formatUsd(2_000_000n)).toBe('$2');
    expect(formatUsd('10000000')).toBe('$10');
    expect(formatUsd(0n)).toBe('$0');
  });

  it('shows two decimals otherwise, with thousands separators', () => {
    expect(formatUsd(2_500_000n)).toBe('$2.50');
    expect(formatUsd(1_234_560_000n)).toBe('$1,234.56');
    expect(formatUsd(-750_000n)).toBe('-$0.75');
  });

  it('rounds half up to the cent, carrying into dollars', () => {
    expect(formatUsd(1_005_000n)).toBe('$1.01');
    expect(formatUsd(1_994_999n)).toBe('$1.99');
    expect(formatUsd(1_995_000n)).toBe('$2');
  });

  it('never shows a non-zero sub-cent amount as $0.00', () => {
    expect(formatUsd(1n)).toBe('$0.000001');
    expect(formatUsd(4_000n)).toBe('$0.004');
  });
});

describe('stakeToWin', () => {
  it('shows odds in money only: win is what the chain pays, the pot less the 1% fee', () => {
    expect(stakeToWin(usd(2), usd(8))).toBe('Stake $2 to win $9.90');
    expect(stakeToWin('2000000', '5000000')).toBe('Stake $2 to win $6.93');
    expect(stakeToWin(usd(1), usd(20))).toBe('Stake $1 to win $20.79');
    expect(stakeToWin(usd(2.5), usd(2.5))).toBe('Stake $2.50 to win $4.95');
    expect(stakeToWin(usd(1), usd(1))).toBe('Stake $1 to win $1.98');
  });

  it('never uses percentages or "to 1"', () => {
    const s = stakeToWin(usd(3), usd(12));
    expect(s).not.toMatch(/%|to 1\b/);
  });

  it('payoutFor adds both stakes', () => {
    expect(payoutFor(usd(2), usd(8))).toBe(10_000_000n);
  });
});
