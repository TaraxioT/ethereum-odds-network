// UI helpers for offers and bets: their state, labels and money lines.
// Odds are shown only in money: "Stake $2 to win $7".

import { formatUsd, paidOut, payoutFor, toBigUnits } from '../../core/money';
import type { Bet, Offer, SidePool, UsdcUnits } from '../../core/types';

/** The `data-state` values components carry. `settled` is a settled bet the viewer had no side in. */
export type UiState = 'open' | 'live' | 'settling' | 'won' | 'lost' | 'refunded' | 'settled';

/**
 * A bet's state. A settled bet reads from the viewer's side: a player's own side, or the side a
 * side bettor backed (`mySide`, yes = the offerer). Anyone else sees it as plainly `settled`.
 */
export function betState(bet: Bet, now: number, viewer?: string | null, mySide?: 'yes' | 'no' | null): UiState {
  if (bet.status === 'refunded') return 'refunded';
  if (bet.status === 'settled') {
    const side = viewer && viewer === bet.offer.offerer.ensName ? 'offerer' : viewer && viewer === bet.taker.ensName ? 'taker' : mySide === 'yes' ? 'offerer' : mySide === 'no' ? 'taker' : null;
    if (!side) return 'settled';
    return bet.outcome === side ? 'won' : 'lost';
  }
  return now >= bet.deadline ? 'settling' : 'live';
}

/**
 * What the taker would stake and win for `amount` of an offer. `win` is what settlement
 * really pays: the pot less the 1% network fee (core/money.ts paidOut, D70), so a $2
 * stake against $3 shows "to win $4.95".
 */
export function takeQuote(offer: Offer, amount: UsdcUnits | bigint): { stake: bigint; win: bigint; offererPart: bigint } {
  const stake = toBigUnits(amount);
  const offererPart = (toBigUnits(offer.offererStake) * stake) / toBigUnits(offer.takerStake);
  return { stake, win: paidOut(payoutFor(stake, offererPart)), offererPart };
}

export function remaining(offer: Offer): bigint {
  return toBigUnits(offer.takerStake) - toBigUnits(offer.takenStake ?? '0');
}

/** "Stake $2 to win $7" for the taker of an offer (the full remaining amount by default). */
export function takeLine(offer: Offer, amount?: UsdcUnits | bigint): string {
  const q = takeQuote(offer, amount ?? remaining(offer));
  return `Stake ${formatUsd(q.stake)} to win ${formatUsd(q.win)}`;
}

/** Crowd totals in money: "$7 on yes, $3 on no". */
export function leanLine(pool: SidePool | null | undefined): string {
  if (!pool || (pool.yesTotal === '0' && pool.noTotal === '0')) return 'No side bets yet';
  return `${formatUsd(pool.yesTotal)} on yes, ${formatUsd(pool.noTotal)} on no`;
}

/** Share of the pot on yes, 0..1, for drawing only (never shown as a number). */
export function leanShare(pool: SidePool | null | undefined): number {
  if (!pool) return 0.5;
  const y = Number(pool.yesTotal);
  const n = Number(pool.noTotal);
  return y + n === 0 ? 0.5 : y / (y + n);
}

export const usdUnits = (dollars: number): string => String(Math.round(dollars * 100) * 10_000);
