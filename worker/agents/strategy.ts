// What each agent does on a tick, decided from prices and the board: which
// offers to post (and when to replace them), which human offers to take, and
// which crowd pools to side-bet on. Pure: the Agents Durable Object does the
// sending. Every decision carries a one-line reason in plain words and money.

import { describeClaim, describeOtherSide, shortName } from '../../core/describe';
import { feedByLabel, isMarketOpen } from '../../core/feeds';
import { formatUsd, stakeToWin } from '../../core/money';
import type { Bet, Offer, OfferParams, SidePool } from '../../core/types';
import { bestSideBet, fairYes, fallbackSigma, MIN_STAKE, niceLineCents, offerStakes, takerEdge, type MarketView, type Stakes } from './pricing';
import type { AgentSettings, Family } from './records';
import { familyOf } from './roster';
import { isFixedLine } from '../live/params';

const MIN = 60;
/** Offers stay open about two minutes, then are replaced at the current price. */
export const OFFER_EXPIRY_S = 150;
/** Replace an offer this long before it expires. */
export const REPLACE_BEFORE_S = 75;
/** Seconds between a take and the bet's start (OddsBook START_DELAY). */
export const START_DELAY_S = 15;
/** Settlement grace after the deadline; non-crypto markets must stay open through it. */
const GRACE_S = 10 * MIN;

const CENT = 10_000n;
const dollars = (n: number) => BigInt(Math.round(n * 100)) * CENT;

export interface Proposal {
  params: OfferParams;
  durationS: number;
  stakes: Stakes;
  /** Chance the claim comes true. */
  p: number;
  reason: string;
}

const symbolsOf = (p: OfferParams): string[] => (p.template === 'head-to-head' ? [p.a, p.b] : [p.feed]);

/**
 * Can this question be bet on now and settle? Every market it reads must be open at its deadline and through the
 * settlement grace; a touch or head-to-head question (which reads the whole window) also from `fromMs` on. A
 * fixed-line question (above/below or a range at a time) needs only the deadline, so it may be posted and taken
 * while its market is closed (D76).
 */
export function marketsOpen(params: OfferParams, fromMs: number, deadlineMs: number): boolean {
  const fixed = isFixedLine(params);
  const toMs = deadlineMs + GRACE_S * 1000;
  return symbolsOf(params).every((s) => {
    const f = feedByLabel(s);
    if (!f || !f.entitled) return false;
    if (fixed) return isMarketOpen(f.marketHours, deadlineMs) && isMarketOpen(f.marketHours, toMs);
    for (let t = fromMs; t <= toMs; t += 5 * 60_000) if (!isMarketOpen(f.marketHours, t)) return false;
    return isMarketOpen(f.marketHours, toMs);
  });
}

const label = (sym: string) => feedByLabel(sym)?.label ?? sym;

/** "SOL is swinging 1.4 times as hard as ETH" style remark, without percentages. */
function swingRemark(view: MarketView, a: string, b?: string): string {
  if (b) {
    const r = view.sigma(a) / view.sigma(b);
    if (r > 1.15) return `${label(a)} is swinging ${r.toFixed(1)} times as hard as ${label(b)} lately`;
    if (r < 1 / 1.15) return `${label(b)} is swinging ${(1 / r).toFixed(1)} times as hard as ${label(a)} lately`;
    return `${label(a)} and ${label(b)} are swinging about the same lately`;
  }
  const r = view.sigma(a) / fallbackSigma(a);
  return r > 1.4 ? `${label(a)} is jumpier than usual right now` : r > 0.7 ? `${label(a)} is moving at its usual pace` : `${label(a)} is quieter than usual right now`;
}

function pick<T>(xs: readonly T[], i: number): T {
  return xs[((i % xs.length) + xs.length) % xs.length]!;
}

const PAIRS: ReadonlyArray<[string, string]> = [
  ['SOL/USD', 'ETH/USD'],
  ['BTC/USD', 'ETH/USD'],
  ['DOGE/USD', 'XRP/USD'],
  ['BNB/USD', 'SOL/USD'],
  ['HYPE/USD', 'SOL/USD'],
  ['ETH/USD', 'XRP/USD'],
];
const MAJORS = ['BTC/USD', 'ETH/USD', 'SOL/USD'];
const MOONS = ['DOGE/USD', 'SOL/USD', 'HYPE/USD', 'XRP/USD'];
const RWA = ['TSLA', 'QQQ', 'XAU/USD', 'EUR/USD'];
const POTS = [2, 3, 4, 5, 6, 8, 10];

/** One candidate question for a family, varied by `k` (slot and rotation). */
export function questionFor(family: Family, k: number, view: MarketView): { params: OfferParams; durationS: number; why: string } | null {
  const fam: Family = family === 'all' ? pick<Family>(['bell', 'touch', 'head-to-head'], k) : family;
  switch (fam) {
    case 'head-to-head': {
      const [x, y] = pick(PAIRS, k);
      const durationS = pick([15, 30, 60], k >> 1) * MIN;
      // Claim the side the model favours, so the agent's stake is the bigger one.
      const pxy = fairYes({ template: 'head-to-head', a: x, b: y }, durationS, view);
      if (pxy === null) return null;
      const [a, b] = pxy >= 0.5 ? [x, y] : [y, x];
      return { params: { template: 'head-to-head', a, b }, durationS, why: swingRemark(view, a, b) };
    }
    case 'touch': {
      const feed = pick(MAJORS, k);
      const spot = view.spot(feed);
      if (spot === null) return null;
      const durationS = pick([30, 60], k >> 1) * MIN;
      const sd = view.sigma(feed) * Math.sqrt(durationS);
      if (k % 3 === 2) {
        const moveBps = Math.max(25, Math.round((sd * 1.0 * 10_000) / 25) * 25);
        return { params: { template: 'big-move', feed, moveBps }, durationS, why: swingRemark(view, feed) };
      }
      const up = k % 2 === 0;
      const lineCents = niceLineCents(spot * Math.exp((up ? 1 : -1) * pick([0.8, 1.2], k >> 2) * sd));
      return { params: { template: 'touch', feed, lineCents, direction: up ? 'up' : 'down' }, durationS, why: swingRemark(view, feed) };
    }
    case 'moonshot': {
      const feed = pick(MOONS, k);
      const durationS = 60 * MIN;
      const sd = view.sigma(feed) * Math.sqrt(durationS);
      const moveBps = Math.max(50, Math.ceil((sd * 1.0 * 10_000) / 25) * 25);
      return { params: { template: 'moonshot', feed, lineCents: 0, moveBps }, durationS, why: swingRemark(view, feed) };
    }
    case 'rwa': {
      const feed = pick(RWA, k);
      const spot = view.spot(feed);
      if (spot === null) return null;
      const durationS = 30 * MIN;
      const side = k % 2 === 0 ? 'above' : 'below';
      const lineCents = feed === 'EUR/USD' ? Math.round(spot * 100) : niceLineCents(spot);
      return { params: { template: 'above-below', feed, lineCents, side }, durationS, why: swingRemark(view, feed) };
    }
    case 'bell':
    case 'all': {
      const feed = pick(MAJORS, k);
      const spot = view.spot(feed);
      if (spot === null) return null;
      const durationS = pick([30, 60], k >> 1) * MIN;
      const sd = view.sigma(feed) * Math.sqrt(durationS);
      if (k % 3 === 1) {
        const lowCents = niceLineCents(spot * Math.exp(-0.8 * sd));
        const highCents = niceLineCents(spot * Math.exp(0.8 * sd));
        if (highCents <= lowCents) return null;
        return { params: { template: 'range', feed, lowCents, highCents }, durationS, why: swingRemark(view, feed) };
      }
      const side = k % 2 === 0 ? 'above' : 'below';
      const lineCents = niceLineCents(spot * Math.exp((side === 'above' ? -0.3 : 0.3) * sd));
      return { params: { template: 'above-below', feed, lineCents, side }, durationS, why: swingRemark(view, feed) };
    }
  }
}

/** The question in words with its length: "SOL beats ETH, 60 min". */
export function questionWords(params: OfferParams, durationS: number): string {
  return `${describeClaim(params)}, ${Math.round(durationS / 60)} min`;
}

/** Fair offerer stake for this pot (no margin, no fee), for the reason line. */
function fairStake(p: number, pot: bigint): bigint {
  return BigInt(Math.round(p * Number(pot / CENT))) * CENT;
}

/**
 * Price a question as an offer from this agent: stakes so the agent keeps its
 * margin, sized from its max pot and capped by `budget` (the most it may escrow).
 */
export function priceOffer(
  settings: AgentSettings,
  q: { params: OfferParams; durationS: number; why: string },
  k: number,
  view: MarketView,
  budget: bigint,
  feeBps: number,
  verb = 'Posted',
): Proposal | null {
  const p = fairYes(q.params, q.durationS, view);
  if (p === null || p < 0.03 || p > 0.97) return null;
  const pots = POTS.filter((d) => d <= settings.maxPot);
  // Long shots need the biggest pot so the small side is still worth a few dimes.
  let pot = dollars(p < 0.2 || p > 0.8 ? Math.max(2, ...pots) : pick(pots.length ? pots : [2], k));
  let stakes = offerStakes(p, settings.margin, pot, feeBps);
  // Shrink the pot until the agent's stake fits its budget.
  while (stakes && stakes.offererStake > budget && pot > dollars(1)) {
    pot = (pot * 2n) / 3n / CENT * CENT;
    stakes = offerStakes(p, settings.margin, pot, feeBps);
  }
  if (!stakes || stakes.offererStake > budget) return null;
  const reason = `${verb} ${questionWords(q.params, q.durationS)}: ${stakeToWin(stakes.offererStake, stakes.takerStake).toLowerCase()} (fair stake ${formatUsd(fairStake(p, pot))}). ${q.why}.`;
  return { params: q.params, durationS: q.durationS, stakes, p, reason };
}

/** A fresh offer for one of the agent's slots. `k` varies the question; markets must be open. */
export function proposeOffer(settings: AgentSettings, k: number, now: number, view: MarketView, budget: bigint, feeBps: number, verb = 'Posted'): Proposal | null {
  for (let tries = 0; tries < 4; tries++) {
    const q = questionFor(settings.family, k + tries * 7, view);
    if (!q) continue;
    if (!marketsOpen(q.params, now, now + (OFFER_EXPIRY_S + START_DELAY_S + q.durationS) * 1000)) continue;
    const prop = priceOffer(settings, q, k + tries, view, budget, feeBps, verb);
    if (prop) return prop;
  }
  return null;
}

/** One of the agent's own open offers, as the loop tracks it. */
export interface OwnOffer {
  offerId: number;
  params: OfferParams;
  durationS: number;
  /** Unix seconds. */
  expiresAt: number;
  /** Chance it priced with. */
  p: number;
}

/** Replace when about to expire, or when the fair price has moved by more than half the margin. */
export function shouldReplace(o: OwnOffer, settings: AgentSettings, now: number, view: MarketView): { replace: boolean; why: string } {
  if (o.expiresAt * 1000 - now < REPLACE_BEFORE_S * 1000) return { replace: true, why: 'its quote was about to expire' };
  const p = fairYes(o.params, o.durationS, view);
  if (p !== null && Math.abs(p - o.p) > settings.margin / 2) return { replace: true, why: 'the price moved' };
  return { replace: false, why: '' };
}

// ---- taking human offers -------------------------------------------------------------

export interface TakeDecision {
  offerId: string;
  amount: bigint;
  edge: number;
  reason: string;
}

const ZERO = '0x0000000000000000000000000000000000000000';

export function familyMatches(settings: AgentSettings, params: OfferParams): boolean {
  return settings.family === 'all' || familyOf(params.template, symbolsOf(params)) === settings.family;
}

/**
 * Take an open offer when the taker's side is worth more than the agent's
 * margin at current prices. `fleet` holds the fleet's own addresses (never
 * trade with ourselves); `self` is this agent's address.
 */
export function decideTake(
  settings: AgentSettings,
  o: Offer,
  view: MarketView,
  now: number,
  budget: bigint,
  feeBps: number,
  fleet: Set<string>,
  self: string,
): TakeDecision | null {
  if (o.status !== 'open' || o.expiresAt - now < 20_000) return null;
  if (fleet.has(o.offerer.address.toLowerCase())) return null;
  if (o.challengeTo && o.challengeTo.toLowerCase() !== self.toLowerCase() && o.challengeTo !== ZERO) return null;
  if (!familyMatches(settings, o.params)) return null;
  const startMs = now + START_DELAY_S * 1000;
  const seconds = (o.deadline - startMs) / 1000;
  if (seconds < 60) return null;
  if (!marketsOpen(o.params, startMs, o.deadline)) return null;
  const T = BigInt(o.takerStake);
  const O = BigInt(o.offererStake);
  const tRem = T - BigInt(o.takenStake ?? '0');
  if (tRem <= 0n || T <= 0n) return null;
  const oRem = (O * tRem) / T;
  const p = fairYes(o.params, seconds, view);
  if (p === null) return null;
  const edge = takerEdge(p, oRem, tRem, feeBps);
  if (edge <= settings.margin) return null;
  // Size: the whole remainder if it fits the max pot and budget, else a slice (whole cents).
  const potCap = dollars(settings.maxPot);
  let amount = tRem;
  const potOf = (a: bigint) => a + (a * oRem) / tRem;
  if (potOf(amount) > potCap) amount = (potCap * tRem) / (tRem + oRem);
  if (amount > budget) amount = budget;
  amount = (amount / CENT) * CENT;
  // A partial take must leave either nothing or at least the minimum for the next taker.
  if (amount < tRem && tRem - amount < MIN_STAKE) amount = tRem - MIN_STAKE;
  const slice = (amount * oRem) / tRem;
  if (amount < MIN_STAKE || slice < CENT) return null;
  // What the taker's side is worth at current prices: its chance times the pot it would win.
  const worth = BigInt(Math.round(((1 - p) * Number(amount + slice)) / Number(CENT))) * CENT;
  const reason = `Took the other side of ${shortName(o.offerer.ensName)}'s "${describeClaim(o.params)}": put in ${formatUsd(amount)} to win ${formatUsd(amount + slice)}; at current prices that side is worth about ${formatUsd(worth)}.`;
  return { offerId: o.id, amount, edge, reason };
}

// ---- side bets -------------------------------------------------------------------------

export interface SideDecision {
  betId: string;
  onYes: boolean;
  amount: bigint;
  edge: number;
  reason: string;
}

const SIDE_SIZES = [dollars(0.5), dollars(1), dollars(2)];

/**
 * Side-bet on a live bet whose crowd pool is lopsided against the agent's view.
 * `startPrices` are USD start prices by symbol, when the bet has started.
 */
export function decideSide(
  settings: AgentSettings,
  bet: Bet,
  pool: SidePool | undefined,
  view: MarketView,
  now: number,
  budget: bigint,
  feeBps: number,
  self: string,
  startPrices: Record<string, number> | undefined,
): SideDecision | null {
  if (bet.status !== 'live' || bet.sideCloseAt - now < 20_000) return null;
  // The touch source refuses side bets on touch and big-move bets (they can be decided early).
  if (bet.offer.params.template === 'touch' || bet.offer.params.template === 'big-move') return null;
  const me = self.toLowerCase();
  if (bet.offer.offerer.address.toLowerCase() === me || bet.taker.address.toLowerCase() === me) return null;
  if (!familyMatches(settings, bet.offer.params)) return null;
  const started = now >= bet.startAt;
  if (started && !startPrices) return null;
  const seconds = (bet.deadline - Math.max(now, bet.startAt)) / 1000;
  const p = fairYes(bet.offer.params, seconds, view, started ? startPrices : undefined);
  if (p === null) return null;
  const yes = BigInt(pool?.yesTotal ?? '0');
  const no = BigInt(pool?.noTotal ?? '0');
  const sizes = SIDE_SIZES.filter((s) => s <= budget);
  const best = bestSideBet(p, { yes, no }, sizes, settings.margin, feeBps);
  if (!best) return null;
  const params = bet.offer.params;
  const sideWords = best.onYes ? describeClaim(params) : describeOtherSide(params);
  const reason = `Side bet ${formatUsd(best.amount)} on "${sideWords}" (${bet.id}): the crowd has ${formatUsd(yes)} on yes and ${formatUsd(no)} on no, too one-sided for how ${symbolsOf(params).map(label).join(' and ')} ${symbolsOf(params).length > 1 ? 'are' : 'is'} moving.`;
  return { betId: bet.id, onYes: best.onYes, amount: best.amount, edge: best.edge, reason };
}
