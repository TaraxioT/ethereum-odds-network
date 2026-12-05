// Limits OddsBook v2 enforces on-chain, mirrored here so the API and the UI refuse
// the same things with a readable reason before a transaction is tried.
//   - A take is at least MIN_TAKE (or everything left, if less), and leaves either
//     nothing or at least MIN_TAKE behind (no dust bets, no dust remainders).
//   - Offers need both stakes >= MIN_TAKE.
//   - Touch and big-move bets have no side pool: one wick decides them, and the
//     crossing is public the moment it happens (sideBet reverts NoSideBets).

import type { TemplateId } from './types';

/** 0.5 USDC in base units (6 decimals); OddsBook v2 MIN_TAKE. */
export const MIN_TAKE_MICRO = 500_000n;

export const NO_SIDE_BET_TEMPLATES = ['touch', 'big-move'] as const satisfies readonly TemplateId[];

export const NO_SIDE_BETS_MESSAGE = 'No side bets on touch bets: one wick decides them';

export const TAKE_RULE_MESSAGE = 'a take must be at least 0.50 USDC and leave either nothing or at least 0.50 USDC';

export function sideBetsAllowed(template: TemplateId | string | null | undefined): boolean {
  return !(NO_SIDE_BET_TEMPLATES as readonly string[]).includes(String(template));
}

/** The smallest take allowed when `takerRemaining` is still wanted. */
export function minTakeFor(takerRemaining: bigint): bigint {
  return takerRemaining < MIN_TAKE_MICRO ? takerRemaining : MIN_TAKE_MICRO;
}

/** The largest take that leaves at least MIN_TAKE behind (0n when only a full fill is allowed). */
export function maxPartialTake(takerRemaining: bigint): bigint {
  const max = takerRemaining - MIN_TAKE_MICRO;
  return max >= MIN_TAKE_MICRO ? max : 0n;
}

export type TakeCheck = { ok: true } | { ok: false; reason: string };

/** Whether OddsBook v2 accepts `take(offerId, amount)` with `takerRemaining` still wanted. */
export function takeAmountAllowed(amount: bigint, takerRemaining: bigint): TakeCheck {
  if (takerRemaining <= 0n) return { ok: false, reason: 'this offer has nothing left to take' };
  if (amount <= 0n) return { ok: false, reason: TAKE_RULE_MESSAGE };
  if (amount > takerRemaining) return { ok: false, reason: 'that is more than the offer has left' };
  if (amount === takerRemaining) return { ok: true };
  if (amount < MIN_TAKE_MICRO || takerRemaining - amount < MIN_TAKE_MICRO) return { ok: false, reason: TAKE_RULE_MESSAGE };
  return { ok: true };
}

/** The nearest allowed take to `amount` (base units): within [MIN_TAKE, remaining - MIN_TAKE], or everything left. */
export function clipTake(amount: bigint, takerRemaining: bigint): bigint {
  if (takerRemaining <= 0n) return 0n;
  if (amount >= takerRemaining) return takerRemaining;
  const maxPartial = maxPartialTake(takerRemaining);
  if (maxPartial === 0n) return takerRemaining;
  if (amount < MIN_TAKE_MICRO) return MIN_TAKE_MICRO;
  if (amount > maxPartial) return takerRemaining - amount <= amount - maxPartial ? takerRemaining : maxPartial;
  return amount;
}
