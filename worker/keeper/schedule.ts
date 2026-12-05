// When the keeper acts on a bet, and how it backs off. Pure functions (all times in ms unless named _s).

import { GRACE_S, proofDataPossible, type BetTimes, type Plan } from './plan';

/** Start settling this long after the deadline (Hermes needs a moment to have the update). */
export const SETTLE_DELAY_S = 2;
/** With no usable data by deadline + GRACE + this, settle with an empty proof (refund, or No for touch). */
export const FALLBACK_AFTER_S = GRACE_S + 30;
/** Touch-watch cadence while touch bets are live. */
export const TOUCH_POLL_MS = 3_000;
/** How often to read new contract logs. */
export const LOG_POLL_MS = 10_000;
/** expireOffer needs block.timestamp > expiresAt; blocks are 12 s apart. */
export const EXPIRE_DELAY_S = 13;
/** Back-off steps after a failed attempt. */
export const RETRY_STEPS_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;

export interface RetryHint {
  /** Hermes asked us to wait this long (429). */
  retryAfterS?: number;
}

/** Delay before attempt number `failures + 1`, after `failures` failed attempts (failures >= 1). */
export function retryDelayMs(failures: number, hint: RetryHint = {}): number {
  if (hint.retryAfterS !== undefined) return Math.max(1_000, hint.retryAfterS * 1_000);
  const i = Math.min(Math.max(failures, 1), RETRY_STEPS_MS.length) - 1;
  return RETRY_STEPS_MS[i]!;
}

export const settleAt = (deadline_s: number): number => (deadline_s + SETTLE_DELAY_S) * 1_000;
export const fallbackAt = (deadline_s: number): number => (deadline_s + FALLBACK_AFTER_S) * 1_000;

export type Decision =
  /** Nothing to do before `until`. */
  | { kind: 'wait'; until: number }
  /** Fetch the Hermes update(s) and settle with a proof. */
  | { kind: 'proof' }
  /** Settle with an empty proof: refund (at-time, head-to-head) or No (touch). */
  | { kind: 'empty'; reason: string };

export interface BetState extends BetTimes {
  /** Earliest time (ms) for the next attempt after a failure; 0 if none failed. */
  nextAttemptAt: number;
  /** Touch-style: publish time (s) of a crossing seen but not yet settled. */
  touchSeenAt?: number | null;
}

/** What to do now for a bet settled at its deadline (above/below, range, moonshot, head-to-head). */
export function deadlineDecision(plan: Plan, bet: BetState, now: number): Decision {
  const due = settleAt(bet.deadline);
  if (now < due) return { kind: 'wait', until: due };
  const fb = fallbackAt(bet.deadline);
  if (!proofDataPossible(plan, bet)) {
    return now >= fb ? { kind: 'empty', reason: 'market closed: no price can exist at that second' } : { kind: 'wait', until: fb };
  }
  if (now >= fb) return { kind: 'empty', reason: `no usable update by deadline + ${FALLBACK_AFTER_S} s` };
  if (now < bet.nextAttemptAt) return { kind: 'wait', until: Math.min(bet.nextAttemptAt, fb) };
  return { kind: 'proof' };
}

/**
 * Touch-style bets: a seen crossing is settled with a proof (it stays valid after the deadline);
 * with none seen by deadline + GRACE + 30 s, settle No with an empty proof.
 */
export function touchDecision(bet: BetState, now: number): Decision {
  if (bet.touchSeenAt) {
    if (now < bet.nextAttemptAt) return { kind: 'wait', until: bet.nextAttemptAt };
    return { kind: 'proof' };
  }
  const fb = fallbackAt(bet.deadline);
  if (now >= fb) return { kind: 'empty', reason: `no crossing seen by deadline + ${FALLBACK_AFTER_S} s` };
  // Watching: the touch poller runs while startAt <= now <= deadline.
  return { kind: 'wait', until: now < bet.startAt * 1_000 ? bet.startAt * 1_000 : Math.min(now + TOUCH_POLL_MS, fb) };
}

/** Whether a touch bet is in its watch window (a crossing published now could still count). */
export const touchWatching = (bet: BetTimes, now: number): boolean => now >= bet.startAt * 1_000 && now <= (bet.deadline + SETTLE_DELAY_S) * 1_000;
