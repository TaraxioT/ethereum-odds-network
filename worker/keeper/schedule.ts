// When the keeper acts on a bet, and how it backs off. Pure functions (all times in ms unless named _s).
//
// The sources accept an empty proof (refund for deadline bets, No for touch bets) only after
// deadline + NO_DATA_DELAY (6 h on Sepolia), while the data window stays GRACE (an update counts for second T
// only if it was published in [T, T + GRACE]). So the keeper always tries the real proof first, for as long as
// it takes, and sends an empty proof only after NO_DATA_DELAY and only when there truly is no data: the market
// was closed at that second, or Hermes has no update in the window; for touch bets, only after the whole
// window's history was scanned and no second crossed the line.

import { SEPOLIA } from '../../core/chain';
import { GRACE_S, proofDataPossible, type BetTimes, type Plan } from './plan';

/** Start settling this long after the deadline (Hermes needs a moment to have the update). */
export const SETTLE_DELAY_S = 2;
/** Sources take an empty proof only after deadline + this. */
export const NO_DATA_DELAY_S: number = SEPOLIA.noDataDelay;
/** The keeper's earliest empty proof: deadline + NO_DATA_DELAY + this. */
export const FALLBACK_AFTER_S = NO_DATA_DELAY_S + 30;
/** Touch-watch cadence while touch bets are live. */
export const TOUCH_POLL_MS = 3_000;
/** How often to read new contract logs. */
export const LOG_POLL_MS = 10_000;
/** expireOffer needs block.timestamp > expiresAt; blocks are 12 s apart. */
export const EXPIRE_DELAY_S = 13;
/** Back-off steps after a failed attempt. */
export const RETRY_STEPS_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;
/** History scans stay this far behind now (Hermes range data trails real time by about 5 s; keep a margin). */
export const SCAN_LAG_S = 15;
/** Seconds per history request (Hermes `/v2/updates/price/{start}/{n}`, n <= 60). */
export const SCAN_CHUNK_S = 60;
/** A sent transaction with no receipt after this long is given up on (and retried). */
export const TX_TIMEOUT_MS = 180_000;

export { GRACE_S };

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
  /** Deadline bets: Hermes said it has no update for a needed second inside the data window. */
  noData?: boolean;
  /** Touch-style: the last second of [startAt, deadline] whose history was scanned (0 = none). */
  scannedTo?: number | null;
}

/** What to do now for a bet settled at its deadline (above/below, range, moonshot, head-to-head). */
export function deadlineDecision(plan: Plan, bet: BetState, now: number): Decision {
  const due = settleAt(bet.deadline);
  if (now < due) return { kind: 'wait', until: due };
  const fb = fallbackAt(bet.deadline);
  if (!proofDataPossible(plan, bet)) {
    return now >= fb ? { kind: 'empty', reason: 'market closed: no price can exist at that second' } : { kind: 'wait', until: fb };
  }
  // Proof first, always: an empty proof only once the no-data path is open AND Hermes said there is no data.
  if (now >= fb && bet.noData) return { kind: 'empty', reason: `Hermes has no update in [T, T + ${GRACE_S} s] (checked after deadline + ${FALLBACK_AFTER_S} s)` };
  if (now < bet.nextAttemptAt) return { kind: 'wait', until: bet.nextAttemptAt };
  return { kind: 'proof' };
}

/** Whether a touch bet's whole window [startAt, deadline] has been scanned. */
export const scanComplete = (bet: BetState): boolean => (bet.scannedTo ?? 0) >= bet.deadline;

/**
 * Touch-style bets: a crossing (seen live or found in the history scan) is settled with a proof, which stays
 * valid after the deadline. No crossing: settle No with an empty proof only after deadline + NO_DATA_DELAY + 30 s
 * and only once the whole window's history was scanned.
 */
export function touchDecision(bet: BetState, now: number): Decision {
  if (bet.touchSeenAt) {
    if (now < bet.nextAttemptAt) return { kind: 'wait', until: bet.nextAttemptAt };
    return { kind: 'proof' };
  }
  const fb = fallbackAt(bet.deadline);
  if (now >= fb && scanComplete(bet)) return { kind: 'empty', reason: `no crossing in [startAt, deadline] (every second scanned)` };
  // Watching: the touch poller and the history scan run until then.
  return { kind: 'wait', until: now < bet.startAt * 1_000 ? bet.startAt * 1_000 : Math.max(now + TOUCH_POLL_MS, Math.min(now + 60_000, fb)) };
}

/** Whether a touch bet is in its watch window (a crossing published now could still count). */
export const touchWatching = (bet: BetTimes, now: number): boolean => now >= bet.startAt * 1_000 && now <= (bet.deadline + SETTLE_DELAY_S) * 1_000;

/** The next history chunk to scan for a touch bet, or null if none is due yet. */
export function nextScan(bet: BetState, now: number): { start: number; n: number } | null {
  const from = Math.max(bet.startAt, (bet.scannedTo ?? 0) + 1);
  const until = Math.min(bet.deadline, Math.floor(now / 1_000) - SCAN_LAG_S);
  if (from > until) return null;
  // Chunks are aligned to minute boundaries so bets on one feed share requests (the cache keys on them).
  // Hermes returns [start, start + n] inclusive; the caller only counts seconds up to `until`.
  const start = Math.floor(from / SCAN_CHUNK_S) * SCAN_CHUNK_S;
  return { start, n: Math.max(1, Math.min(SCAN_CHUNK_S, until - start)) };
}
