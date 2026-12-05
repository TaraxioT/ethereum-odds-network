// Hard limits on an agent's mind, enforced in code, never by the model:
// the price clamp band around fair_price, the per-agent daily thinking budget,
// the "can it afford to think" check, stake caps and what inference costs in
// USDC. Pure; tested in test/mind.test.ts.

import { formatUsd } from '../../core/money';

/** USDC base units per dollar. */
export const DOLLAR = 1_000_000n;
const CENT = 10_000n;

// ---- what thinking costs ------------------------------------------------------------------

export const DECISION_MODEL = 'claude-sonnet-5-5';
export const VOICE_MODEL = 'claude-haiku-5-5';

/** Dollars per million tokens, which is also USDC base units per token. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** First-party rates (claude-api skill, cached 2026-11-03). Cache writes are the 5-minute rate (1.25x input). */
export const PRICES: Record<string, ModelPrice> = {
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** What one model call cost, in USDC base units (rounded up). Unknown models are priced as the decision model. */
export function inferenceCost(model: string, u: Usage): bigint {
  const p = PRICES[model] ?? PRICES[DECISION_MODEL]!;
  const micro = u.input_tokens * p.input + u.output_tokens * p.output + (u.cache_read_input_tokens ?? 0) * p.cacheRead + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite;
  return BigInt(Math.ceil(micro));
}

// ---- the thinking budget ------------------------------------------------------------------

/** The most an agent may spend on thinking per UTC day (more at the demo pace, which wakes it five times as often). */
export function dailyBudget(isHouse: boolean, demo = false): bigint {
  if (demo) return isHouse ? 12n * DOLLAR : 6n * DOLLAR;
  return isHouse ? 3n * DOLLAR : (3n * DOLLAR) / 2n;
}

/** About what one more model step costs; an agent needs at least this free to think. */
export const STEP_ESTIMATE = 60_000n; // $0.06
/** Spent thinking is paid to the network in batches of at least this much. */
export const PAY_BATCH = 250_000n; // $0.25
/** Model calls per wake, at most. */
export const MAX_STEPS = 6;

export type ThinkVerdict = { ok: true } | { ok: false; state: 'broke' | 'over-budget'; why: string };

/**
 * May the agent take one more model step? It needs its free USDC (balance less
 * what it already owes for thinking and less what it keeps for bets) to cover a
 * step, and today's spend to stay under its daily budget.
 */
export function mayThink(a: { balance: bigint; owed: bigint; spentToday: bigint; budget: bigint }): ThinkVerdict {
  if (a.spentToday + STEP_ESTIMATE > a.budget) {
    return { ok: false, state: 'over-budget', why: `it has spent ${formatUsd(a.spentToday)} on thinking today and its limit is ${formatUsd(a.budget)}` };
  }
  const free = a.balance - a.owed;
  if (free < STEP_ESTIMATE) {
    return { ok: false, state: 'broke', why: `it holds ${formatUsd(a.balance)} and owes ${formatUsd(a.owed)} for thinking, too little to pay for another thought` };
  }
  return { ok: true };
}

/** Pay the owed thinking now? (A batch is due, or the agent is about to run dry.) */
export function shouldPay(owed: bigint, balance: bigint): boolean {
  return owed >= PAY_BATCH || (owed > 0n && balance - owed < STEP_ESTIMATE * 2n && balance >= owed);
}

// ---- the price clamp band -----------------------------------------------------------------

/** How far an agent's price may sit from fair_price, as a share of the pot. */
export const PRICE_BAND = 0.15;
/** Departures larger than this must carry a written reason. */
export const DEPARTURE_NOTE = 0.02;

export type PriceVerdict =
  | { ok: true; fairStake: bigint; departure: number; needsWhy: boolean }
  | { ok: false; fairStake: bigint; error: string };

/**
 * Check an agent's stake against the fair stake for its side of the pot.
 * `p` is the chance its side wins (from fair_price); the fair stake for a pot
 * is p * pot. The agent may price away from it, but not further than the band,
 * and must say why once it is more than a couple of cents per dollar away.
 */
export function clampCheck(p: number, myStake: bigint, otherStake: bigint, why?: string): PriceVerdict {
  const pot = myStake + otherStake;
  if (!(p > 0 && p < 1) || pot <= 0n) return { ok: false, fairStake: 0n, error: 'no fair price for this question right now' };
  const fairStake = BigInt(Math.round(p * Number(pot / CENT))) * CENT;
  const share = Number(myStake) / Number(pot);
  const departure = share - p;
  if (Math.abs(departure) > PRICE_BAND) {
    const lo = BigInt(Math.max(0, Math.ceil((p - PRICE_BAND) * Number(pot / CENT)))) * CENT;
    const hi = BigInt(Math.min(Number(pot / CENT), Math.floor((p + PRICE_BAND) * Number(pot / CENT)))) * CENT;
    return {
      ok: false,
      fairStake,
      error: `price outside the clamp band: on a ${formatUsd(pot)} pot the fair stake for your side is ${formatUsd(fairStake)}; you may stake ${formatUsd(lo)} to ${formatUsd(hi)}, not ${formatUsd(myStake)}`,
    };
  }
  const needsWhy = Math.abs(departure) > DEPARTURE_NOTE;
  if (needsWhy && !(why && why.trim().length >= 8)) {
    return { ok: false, fairStake, error: `you are ${formatUsd(myStake > fairStake ? myStake - fairStake : fairStake - myStake)} away from the fair stake of ${formatUsd(fairStake)}; say why in departureWhy` };
  }
  return { ok: true, fairStake, departure, needsWhy };
}

// ---- stake caps -----------------------------------------------------------------------------

/** The most one action may put at risk: within its max pot and at most 30% of its free USDC. */
export function stakeCap(a: { balance: bigint; owed: bigint; maxPot: number }): bigint {
  const free = a.balance > a.owed ? a.balance - a.owed : 0n;
  const share = (free * 30n) / 100n;
  const pot = BigInt(Math.round(a.maxPot)) * DOLLAR;
  return ((share < pot ? share : pot) / CENT) * CENT;
}

/** Bankroll a parent may give a child: $3 to $10 and at most half its free USDC. */
export function bankrollCheck(bankroll: bigint, parentFree: bigint): string | null {
  if (bankroll < 3n * DOLLAR) return 'a child needs a bankroll of at least $3.00';
  if (bankroll > 10n * DOLLAR) return 'a child gets at most $10.00';
  if (bankroll * 2n > parentFree) return `you can give at most half your free USDC (${formatUsd(parentFree / 2n)})`;
  return null;
}

/** Dollars from the model ("2.5") to whole-cent USDC units; null when not a positive amount. */
export function dollars(n: unknown): bigint | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 1_000) return null;
  return BigInt(Math.round(n * 100)) * CENT;
}

/** Start of the UTC day containing `ms`. */
export function utcDay(ms: number): number {
  return Math.floor(ms / 86_400_000) * 86_400_000;
}
