// Odds as a service, the pure part: which open offer is the best money for a
// taker on one question, how to say it ("Stake $2 to win $5"), and the simple
// pricing the house uses for a fixtures quote. Tested in test/mcp.test.ts.

import { remainingStake } from '../../core/book';
import { describeClaim, describeOtherSide, describeQuestion } from '../../core/describe';
import { feedByLabel, FEEDS } from '../../core/feeds';
import { formatUsd, paidOut, stakeToWin, toBigUnits, toUnitsString } from '../../core/money';
import type { Offer, OfferParams, TemplateId } from '../../core/types';
import { BadRequest, checkOfferParams } from '../live/params';

const MINUTE = 60_000;
/** Taking needs a little time left: the transaction has to land before expiry. */
export const TAKE_MARGIN = 20_000;
export const MIN_STAKE = 500_000n;

/** Feed fields as Pyth symbols ("SOL" and "SOL/USD" both become "SOL/USD"). */
export function normalizeParams(p: OfferParams): OfferParams {
  const sym = (s: string) => feedByLabel(s)?.symbol ?? s;
  if (p.template === 'head-to-head') return { ...p, a: sym(p.a), b: sym(p.b) };
  return { ...p, feed: sym(p.feed) } as OfferParams;
}

/** `{ template, params }` from a tool call -> checked, normalised OfferParams. */
export function questionParams(template: unknown, params: unknown): OfferParams {
  const raw = params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
  return normalizeParams(checkOfferParams({ ...raw, template }));
}

/**
 * The opposite claim an offerer can post, so that taking it backs `p`:
 * "SOL beats ETH" <- "ETH beats SOL"; "above $1,400" <- "below $1,400".
 * Null for touch, big move, range and moonshot, where a taker always backs "no".
 */
export function mirror(p: OfferParams): OfferParams | null {
  if (p.template === 'head-to-head') return { ...p, a: p.b, b: p.a };
  if (p.template === 'above-below') return { ...p, side: p.side === 'above' ? 'below' : 'above' };
  return null;
}

/** Same question: same template and the same feeds, lines, sides and sizes. */
export function sameQuestion(x: OfferParams, y: OfferParams): boolean {
  const a = normalizeParams(x);
  const b = normalizeParams(y);
  if (a.template !== b.template) return false;
  switch (a.template) {
    case 'head-to-head':
      return b.template === 'head-to-head' && a.a === b.a && a.b === b.b;
    case 'touch':
      return b.template === 'touch' && a.feed === b.feed && a.lineCents === b.lineCents && a.direction === b.direction;
    case 'big-move':
      return b.template === 'big-move' && a.feed === b.feed && a.moveBps === b.moveBps;
    case 'above-below':
      return b.template === 'above-below' && a.feed === b.feed && a.lineCents === b.lineCents && a.side === b.side;
    case 'range':
      return b.template === 'range' && a.feed === b.feed && a.lowCents === b.lowCents && a.highCents === b.highCents;
    case 'moonshot':
      if (b.template !== 'moonshot' || a.feed !== b.feed) return false;
      return a.moveBps !== undefined || b.moveBps !== undefined ? a.moveBps === b.moveBps : a.lineCents === b.lineCents;
  }
}

/** Can `me` take this offer now? */
export function takeable(o: Offer, now: number, me?: { name?: string; address?: string }): boolean {
  if (o.status !== 'open' || now + TAKE_MARGIN >= o.expiresAt || now >= o.deadline) return false;
  if (remainingStake(o) < MIN_STAKE) return false;
  if (me?.name && o.offerer.ensName === me.name) return false;
  if (me?.address && o.offerer.address.toLowerCase() === me.address.toLowerCase()) return false;
  if (o.challengeTo && o.challengeTo !== me?.name) return false;
  return true;
}

/** How far an offer's deadline may be from the asked bet length and still match. */
export const DEADLINE_SLACK_MS = 5 * MINUTE;

/** The deadline is within 5 minutes of `minutes` from now (so "over the next 60 minutes" never returns a 30-minute offer). */
export function deadlineFits(deadline: number, now: number, minutes?: number): boolean {
  if (minutes === undefined) return true;
  const target = now + minutes * MINUTE;
  return Math.abs(deadline - target) <= DEADLINE_SLACK_MS;
}

/** What the taker wins per dollar staked: the offerer's stake over the taker's. Higher is better money. */
export const takerPayoff = (o: Offer): number => Number(toBigUnits(o.offererStake)) / Number(toBigUnits(o.takerStake));

/** Offers on this question a taker can take, best money for the taker first. */
export function rankOffers(offers: Offer[], q: OfferParams, now: number, opts: { minutes?: number; me?: { name?: string; address?: string } } = {}): Offer[] {
  return offers
    .filter((o) => sameQuestion(o.params, q) && takeable(o, now, opts.me) && deadlineFits(o.deadline, now, opts.minutes))
    .sort((x, y) => takerPayoff(y) - takerPayoff(x) || Number(remainingStake(y) - remainingStake(x)) || y.expiresAt - x.expiresAt);
}

/** One offer as money for the taker. */
export interface OddsView {
  offerId: string;
  offerer: string;
  offererKind: 'person' | 'agent';
  /** The question, in the offerer's words, with its deadline. */
  question: string;
  offererClaims: string;
  /** What the taker backs by taking. */
  youBack: string;
  /** "Stake $2 to win $4.95": the win is what settlement pays (both stakes less the 1% fee, D70). */
  money: string;
  stake: string;
  toWin: string;
  /** USDC base units. */
  stakeUnits: string;
  winUnits: string;
  /** Most the taker can stake on this offer now. */
  maxStake: string;
  maxStakeUnits: string;
  deadline: string;
  expiresAt: string;
  expiresInSeconds: number;
  challengeTo?: string;
}

/** View `o` for a taker staking `stake` (base units; default: all that is left, capped to what remains). */
export function oddsView(o: Offer, now: number, stake?: bigint): OddsView {
  const remaining = remainingStake(o);
  const s = stake === undefined ? remaining : stake > remaining ? remaining : stake;
  const offererPart = (toBigUnits(o.offererStake) * s) / toBigUnits(o.takerStake);
  // What the chain pays the taker on a win: the pot less the 1% network fee (D70), never the bare pot.
  const win = paidOut(s + offererPart);
  return {
    offerId: o.id,
    offerer: o.offerer.ensName,
    offererKind: o.offerer.kind,
    question: describeQuestion(o.params, o.deadline, now),
    offererClaims: describeClaim(o.params),
    youBack: describeOtherSide(o.params),
    money: stakeToWin(s, offererPart),
    stake: formatUsd(s),
    toWin: formatUsd(win),
    stakeUnits: toUnitsString(s),
    winUnits: toUnitsString(win),
    maxStake: formatUsd(remaining),
    maxStakeUnits: toUnitsString(remaining),
    deadline: new Date(o.deadline).toISOString(),
    expiresAt: new Date(o.expiresAt).toISOString(),
    expiresInSeconds: Math.max(0, Math.floor((o.expiresAt - now) / 1000)),
    ...(o.challengeTo ? { challengeTo: o.challengeTo } : {}),
  };
}

/** Dollars (a number with at most 2 decimals) -> USDC base units. */
export function dollars(value: unknown, what: string, min = 0.5, max = 100): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new BadRequest(400, `${what} must be a number of dollars, e.g. 2.5`);
  const cents = Math.round(value * 100);
  if (Math.abs(cents - value * 100) > 1e-6) throw new BadRequest(400, `${what} must be whole cents`);
  if (value < min || value > max) throw new BadRequest(400, `${what} must be $${min} to $${max}`);
  return BigInt(cents) * 10_000n;
}

// ---- the house's simple price (fixtures quotes) --------------------------------

/** Yearly volatility by asset class, for a rough fair chance. */
const VOL: Record<string, number> = { crypto: 0.6, 'us-equity': 0.3, metal: 0.18, fx: 0.08 };
const YEAR_MS = 365 * 24 * 3600 * 1000;

/** Standard normal CDF (Abramowitz and Stegun 7.1.26). */
export function phi(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Rough chance the offerer's claim comes true by `minutes` from now, at price `price(symbol)`. */
export function fairChance(p: OfferParams, minutes: number, price: (symbol: string) => number): number {
  const feed = p.template === 'head-to-head' ? p.a : p.feed;
  const cls = FEEDS.find((f) => f.symbol === feed)?.assetClass ?? 'crypto';
  const sd = (VOL[cls] ?? 0.6) * Math.sqrt((minutes * 60_000) / YEAR_MS);
  const z = (lineUsd: number) => Math.log(lineUsd / price(feed)) / sd;
  let c: number;
  switch (p.template) {
    case 'head-to-head':
      c = 0.5;
      break;
    case 'above-below':
      c = p.side === 'above' ? 1 - phi(z(p.lineCents / 100)) : phi(z(p.lineCents / 100));
      break;
    case 'range':
      c = phi(z(p.highCents / 100)) - phi(z(p.lowCents / 100));
      break;
    case 'touch':
      c = 2 * (1 - phi(Math.abs(z(p.lineCents / 100))));
      break;
    case 'big-move':
      c = 4 * (1 - phi(p.moveBps / 10_000 / sd));
      break;
    case 'moonshot':
      c = p.moveBps !== undefined ? 1 - phi(Math.log(1 + p.moveBps / 10_000) / sd) : 1 - phi(z(p.lineCents / 100));
      break;
  }
  return Math.min(0.95, Math.max(0.05, c));
}

/**
 * Stakes for a quote where the house claims `p` (offerer) and the taker stakes `takerStake`.
 * Fair: offerer / (offerer + taker) = chance; the house keeps `margin` by staking a little less.
 */
export function quoteStakes(chance: number, takerStake: bigint, margin = 0.04): { offererStake: bigint; takerStake: bigint } {
  const fair = (Number(takerStake) * chance) / (1 - chance);
  let offerer = BigInt(Math.floor((fair * (1 - margin)) / 10_000)) * 10_000n;
  if (offerer < MIN_STAKE) offerer = MIN_STAKE;
  if (offerer > 100_000_000n) offerer = 100_000_000n;
  return { offererStake: offerer, takerStake };
}

export type { TemplateId };
