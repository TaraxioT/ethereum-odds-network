// Composer OfferParams -> OddsBook (source, params), plus the request checks for
// the live write endpoints. Pure functions: tested in test/live-params.test.ts.

import { AtTimeKind, SEPOLIA, TouchKind, encodeAtTime, encodeHeadToHead, encodeTouch, price18 } from '../../core/chain';
import { feedByLabel, isMarketOpen } from '../../core/feeds';
import { TEMPLATE_IDS, type Hex, type OfferParams } from '../../core/types';

export class BadRequest extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const bad = (message: string, status = 400): never => {
  throw new BadRequest(status, message);
};

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Whole US cents -> the decimal USD string price18 takes ("1378.25"). */
export const centsToUsd = (cents: number): string => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

function feed(p: Record<string, unknown>, key: string): string {
  const s = p[key];
  if (typeof s !== 'string' || !feedByLabel(s)) bad(`${key} must be a known feed`);
  return s as string;
}

function cents(p: Record<string, unknown>, key: string): number {
  if (!isInt(p[key], 1, 1e12)) bad(`${key} must be a whole number of cents`);
  return p[key] as number;
}

/** Validate the shape of template parameters (no price checks; the chain and keeper decide). */
export function checkOfferParams(raw: unknown): OfferParams {
  if (!raw || typeof raw !== 'object') bad('params is required');
  const p = raw as Record<string, unknown>;
  if (!TEMPLATE_IDS.includes(p.template as never)) bad('unknown template');
  switch (p.template) {
    case 'head-to-head': {
      const a = feed(p, 'a');
      const b = feed(p, 'b');
      if (feedByLabel(a)!.id === feedByLabel(b)!.id) bad('pick two different assets');
      return { template: 'head-to-head', a, b };
    }
    case 'touch':
      return { template: 'touch', feed: feed(p, 'feed'), lineCents: cents(p, 'lineCents'), direction: p.direction === 'down' ? 'down' : 'up' };
    case 'big-move': {
      const f = feed(p, 'feed');
      if (!isInt(p.moveBps, 25, 5_000)) bad('moveBps must be 25 to 5000');
      return { template: 'big-move', feed: f, moveBps: p.moveBps as number };
    }
    case 'above-below':
      return { template: 'above-below', feed: feed(p, 'feed'), lineCents: cents(p, 'lineCents'), side: p.side === 'below' ? 'below' : 'above' };
    case 'range': {
      const f = feed(p, 'feed');
      const low = cents(p, 'lowCents');
      const high = cents(p, 'highCents');
      if (low >= high) bad('range needs lowCents below highCents');
      return { template: 'range', feed: f, lowCents: low, highCents: high };
    }
    case 'moonshot': {
      const f = feed(p, 'feed');
      if (p.moveBps !== undefined) {
        if (!isInt(p.moveBps, 100, 10_000)) bad('moveBps must be 100 to 10000');
        return { template: 'moonshot', feed: f, lineCents: 0, moveBps: p.moveBps as number };
      }
      return { template: 'moonshot', feed: f, lineCents: cents(p, 'lineCents') };
    }
  }
  return bad('unknown template');
}

/** The source contract and its ABI-encoded params for one template. */
export function encodeOfferParams(params: OfferParams): { source: Hex; params: Hex } {
  switch (params.template) {
    case 'head-to-head':
      return { source: SEPOLIA.headToHeadSource, params: encodeHeadToHead(params.a, params.b) };
    case 'touch':
      return {
        source: SEPOLIA.touchSource,
        params: encodeTouch(params.feed, params.direction === 'down' ? TouchKind.TouchBelow : TouchKind.TouchAbove, price18(centsToUsd(params.lineCents))),
      };
    case 'big-move':
      return { source: SEPOLIA.touchSource, params: encodeTouch(params.feed, TouchKind.MoveEitherPct, BigInt(params.moveBps)) };
    case 'above-below':
      return {
        source: SEPOLIA.atTimeSource,
        params: encodeAtTime(params.feed, params.side === 'below' ? AtTimeKind.Below : AtTimeKind.Above, price18(centsToUsd(params.lineCents))),
      };
    case 'range':
      return {
        source: SEPOLIA.atTimeSource,
        params: encodeAtTime(params.feed, AtTimeKind.Between, price18(centsToUsd(params.lowCents)), price18(centsToUsd(params.highCents))),
      };
    case 'moonshot':
      return params.moveBps !== undefined
        ? { source: SEPOLIA.atTimeSource, params: encodeAtTime(params.feed, AtTimeKind.UpPct, BigInt(params.moveBps)) }
        : { source: SEPOLIA.atTimeSource, params: encodeAtTime(params.feed, AtTimeKind.Above, price18(centsToUsd(params.lineCents))) };
  }
}

const feedsOfParams = (p: OfferParams): string[] => (p.template === 'head-to-head' ? [p.a, p.b] : [p.feed]);

/**
 * D76: a fixed-line question (above or below a line at a time, or a range at a time) needs a price only at its
 * deadline, so it may be posted and taken while its market is closed, as long as the deadline falls in open hours.
 */
export const isFixedLine = (p: OfferParams): boolean => p.template === 'above-below' || p.template === 'range';

/**
 * The times a question's market must be open: only the deadline for a fixed-line question (D76), else the start and
 * the deadline (touch and head-to-head read the whole window; the agents' own check walks it, worker/agents/strategy.ts).
 */
export const marketTimes = (p: OfferParams, startMs: number, deadlineMs: number): number[] => (isFixedLine(p) ? [deadlineMs] : [startMs, deadlineMs]);

/** Refuse a question whose market is closed when the bet would start (unless fixed-line, D76) or at its deadline. */
export function checkMarketsOpen(params: OfferParams, startMs: number, deadlineMs: number): void {
  for (const symbol of feedsOfParams(params)) {
    const f = feedByLabel(symbol)!;
    if (!f.entitled) bad(`${f.label} can't be settled with our Pyth access`, 409);
    for (const t of marketTimes(params, startMs, deadlineMs)) {
      if (!isMarketOpen(f.marketHours, t)) bad(t === deadlineMs ? `the ${f.label} market is closed at that deadline; pick a deadline when it trades` : `the ${f.label} market is closed then; pick a time when it trades`, 409);
    }
  }
}

/** USDC base units as a decimal string (whole cents). */
export function usdcUnits(value: unknown, what: string, min = 10_000n, max = 100_000_000n): bigint {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) bad(`${what} must be USDC base units as a string`);
  const v = BigInt(value as string);
  if (v % 10_000n !== 0n) bad(`${what} must be whole cents`);
  if (v < min || v > max) bad(`${what} must be between ${Number(min) / 1e6} and ${Number(max) / 1e6} USDC`);
  return v;
}

export interface OfferInput {
  source: Hex;
  params: Hex;
  offererStake: bigint;
  takerStake: bigint;
  /** Seconds. */
  expiresAt: bigint;
  /** Seconds. */
  deadline: bigint;
  duration: bigint;
  challengeTo: Hex;
}

const MINUTE = 60_000;
const ZERO: Hex = '0x0000000000000000000000000000000000000000';

/** POST /api/offers body -> OddsBook.postOffer input (challengeTo resolved by the caller). */
export function buildOfferInput(body: unknown, now: number, challengeTo: Hex = ZERO): { input: OfferInput; params: OfferParams } {
  if (!body || typeof body !== 'object') bad('expected a JSON body');
  const b = body as Record<string, unknown>;
  const params = checkOfferParams(b.params);
  const offererStake = usdcUnits(b.offererStake, 'offererStake', 500_000n);
  const takerStake = usdcUnits(b.takerStake, 'takerStake', 500_000n);
  if (!isInt(b.deadline, now + 2 * MINUTE, now + 7 * 24 * 60 * MINUTE)) bad('the deadline must be 2 minutes to 7 days away');
  const deadline = b.deadline as number;
  if (!isInt(b.expiresAt, now + 30_000, deadline - 16_000)) bad('the offer must stay open at least 30 seconds and close 16 seconds before the deadline');
  const expiresAt = b.expiresAt as number;
  checkMarketsOpen(params, now + 15_000, deadline);
  const { source, params: encoded } = encodeOfferParams(params);
  return {
    params,
    input: {
      source,
      params: encoded,
      offererStake,
      takerStake,
      expiresAt: BigInt(Math.floor(expiresAt / 1000)),
      deadline: BigInt(Math.floor(deadline / 1000)),
      duration: 0n,
      challengeTo,
    },
  };
}

/** "o-12", "b-12" or "12" -> 12n; null when it isn't a chain id. */
export function chainId(id: string, prefix: 'o' | 'b'): bigint | null {
  const m = new RegExp(`^(?:${prefix}-)?(\\d{1,18})$`).exec(id);
  if (!m) return null;
  const n = BigInt(m[1]!);
  return n > 0n ? n : null;
}

export const offerKey = (n: bigint | number): string => `o-${n}`;
export const betKey = (n: bigint | number): string => `b-${n}`;

export type Pay = 'usdc' | 'eth';

/** `pay`: "usdc" (default) or "eth" (swapped to exactly the stake in USDC through Uniswap first). */
export function checkPay(body: unknown): Pay {
  const pay = body && typeof body === 'object' ? (body as Record<string, unknown>).pay : undefined;
  if (pay === undefined || pay === null || pay === 'usdc') return 'usdc';
  if (pay === 'eth') return 'eth';
  return bad('pay must be usdc or eth');
}

export function checkTake(body: unknown): { amount: bigint; pay: Pay } {
  if (!body || typeof body !== 'object') bad('expected a JSON body');
  const b = body as Record<string, unknown>;
  return { amount: usdcUnits(b.amount, 'amount'), pay: checkPay(b) };
}

export function checkSide(body: unknown): { onYes: boolean; amount: bigint } {
  if (!body || typeof body !== 'object') bad('expected a JSON body');
  const b = body as Record<string, unknown>;
  if (b.side !== 'yes' && b.side !== 'no') bad('side must be yes or no');
  return { onYes: b.side === 'yes', amount: usdcUnits(b.amount, 'amount', 1_000_000n, 20_000_000n) };
}

/** POST /api/claim: `{ betId }` claims a side-bet payout; `{}` withdraws claimable USDC. */
export function checkClaim(body: unknown): { betId: bigint | null } {
  if (body === null || body === undefined) return { betId: null };
  if (typeof body !== 'object') bad('expected a JSON body');
  const raw = (body as Record<string, unknown>).betId;
  if (raw === undefined) return { betId: null };
  const id = typeof raw === 'string' ? chainId(raw, 'b') : null;
  if (id === null) bad('betId must be a bet id like b-12');
  return { betId: id };
}
