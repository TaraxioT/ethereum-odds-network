// USDC money helpers. USDC has 6 decimals: 1_000_000 base units = $1.
// Odds are only ever shown in money ("Stake $2 to win $10"): never as
// percentages and never as "4 to 1".

import type { UsdcUnits } from './types';

export const USDC_DECIMALS = 6;
const SCALE = 1_000_000n;

/** Base units (string, number or bigint) to bigint. Throws on non-integers. */
export function toBigUnits(units: UsdcUnits | bigint | number): bigint {
  if (typeof units === 'bigint') return units;
  if (typeof units === 'number') {
    if (!Number.isSafeInteger(units)) throw new Error(`not an integer amount: ${units}`);
    return BigInt(units);
  }
  if (!/^-?\d+$/.test(units)) throw new Error(`not an integer amount: ${units}`);
  return BigInt(units);
}

/** Base units as the string form used in JSON. */
export function toUnitsString(units: bigint): UsdcUnits {
  return units.toString();
}

/**
 * Parse a dollar amount ("2", "2.5", "$1,234.56") into base units.
 * More than 6 decimal places is an error rather than a silent rounding.
 */
export function parseUsd(input: string): bigint {
  const cleaned = input.trim().replace(/[$,\s]/g, '');
  const match = /^(-?)(\d+)(?:\.(\d{0,6}))?$/.exec(cleaned);
  if (!match) throw new Error(`not a dollar amount: ${input}`);
  const [, sign, whole, frac = ''] = match;
  const units = BigInt(whole!) * SCALE + BigInt(frac.padEnd(USDC_DECIMALS, '0') || '0');
  return sign === '-' ? -units : units;
}

/** Whole dollars to base units: usd(2) === 2_000_000n. */
export function usd(dollars: number): bigint {
  return parseUsd(dollars.toString());
}

/**
 * Format base units as dollars: "$2", "$2.50", "$1,234.56", "-$0.75".
 * Whole amounts drop the cents; others show two places (rounded half up),
 * or more if a sub-cent amount would otherwise read as "$0.00".
 */
export function formatUsd(units: UsdcUnits | bigint | number): string {
  const value = toBigUnits(units);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / SCALE;
  const frac = abs % SCALE;
  const wholeStr = whole.toLocaleString('en-US');
  let body: string;
  if (frac === 0n) {
    body = wholeStr;
  } else {
    const cents = (frac + 5_000n) / 10_000n; // round half up to cents
    if (cents === 0n && whole > 0n) {
      body = wholeStr;
    } else if (cents === 0n) {
      body = `${wholeStr}.${frac.toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '')}`;
    } else if (cents === 100n) {
      body = (whole + 1n).toLocaleString('en-US');
    } else {
      body = `${wholeStr}.${cents.toString().padStart(2, '0')}`;
    }
  }
  return `${negative ? '-' : ''}$${body}`;
}

/** The network fee OddsBook keeps from a settled pot (OddsBook.feeBps on Sepolia: 100 = 1%). */
export const POT_FEE_BPS = 100n;

/** What a settled pot actually pays its winner: the pot less the network fee (the chain's BetSettled payout). */
export function paidOut(pot: UsdcUnits | bigint): bigint {
  const p = toBigUnits(pot);
  return p - (p * POT_FEE_BPS) / 10_000n;
}

/** What one side gets back if it wins: its own stake plus the other side's. */
export function payoutFor(stake: UsdcUnits | bigint, otherStake: UsdcUnits | bigint): bigint {
  return toBigUnits(stake) + toBigUnits(otherStake);
}

/**
 * The only way odds are shown: "Stake $2 to win $9.90".
 * `win` is what settlement really pays that side if it wins: both stakes less the 1% network fee (D70, paidOut).
 */
export function stakeToWin(stake: UsdcUnits | bigint, otherStake: UsdcUnits | bigint): string {
  return `Stake ${formatUsd(toBigUnits(stake))} to win ${formatUsd(paidOut(payoutFor(stake, otherStake)))}`;
}

/**
 * Wei (string or bigint) as a short ETH amount with two significant digits:
 * 42_500_000_000_000n -> "0.000043". For swap amounts, which on Sepolia are a
 * testnet rate and never a price.
 */
export function formatEth(wei: string | bigint): string {
  const w = typeof wei === 'bigint' ? wei : BigInt(wei);
  if (w <= 0n) return '0';
  const eth = Number(w) / 1e18;
  if (eth >= 1) return eth.toFixed(4).replace(/\.?0+$/, '');
  const digits = Math.min(18, 1 - Math.floor(Math.log10(eth)));
  return eth.toFixed(digits).replace(/(\.\d*?[1-9])0+$/, '$1');
}
