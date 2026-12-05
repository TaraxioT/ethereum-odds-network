// Fair prices for every template, and how an agent turns a fair price plus
// its margin into stakes in money. Pure: no I/O, unit-tested in
// test/agents-pricing.test.ts.
//
// Model: each price follows a driftless geometric Brownian motion, so its
// log-return over T seconds is normal with variance sigma^2 * T (sigma is
// per-second volatility, estimated from recent Pyth prices). From that:
//   above/below, range, moonshot  lognormal probability at the deadline
//   touch                         reflection principle (one barrier)
//   big move                      exit from a two-sided band (image series)
//   head-to-head                  difference of two correlated log-returns
//
// Odds are only ever shown as money ("stake $3 to win $5"); nothing here
// produces user-facing percentages.

import type { OfferParams } from '../../core/types';

export const SECONDS_PER_YEAR = 365.25 * 24 * 3600;

/** A price sample: unix ms and USD price. */
export interface Sample {
  t: number;
  price: number;
}

// ---- normal distribution -------------------------------------------------------

/** Standard normal CDF (W. J. Cody's erfc rational approximation via Hart's algorithm; |error| < 1e-14). */
export function normCdf(x: number): number {
  if (x === Infinity) return 1;
  if (x === -Infinity) return 0;
  if (Number.isNaN(x)) return NaN;
  // Hart (1968) double-precision algorithm as used in West (2005).
  const z = Math.abs(x);
  let c: number;
  if (z > 37) {
    c = 0;
  } else {
    const e = Math.exp((-z * z) / 2);
    if (z < 7.07106781186547) {
      let n = 3.52624965998911e-2 * z + 0.700383064443688;
      n = n * z + 6.37396220353165;
      n = n * z + 33.912866078383;
      n = n * z + 112.079291497871;
      n = n * z + 221.213596169931;
      n = n * z + 220.206867912376;
      let d = 8.83883476483184e-2 * z + 1.75566716318264;
      d = d * z + 16.064177579207;
      d = d * z + 86.7807322029461;
      d = d * z + 296.564248779674;
      d = d * z + 637.333633378831;
      d = d * z + 793.826512519948;
      d = d * z + 440.413735824752;
      c = (e * n) / d;
    } else {
      let d = z + 0.65;
      d = z + 4 / d;
      d = z + 3 / d;
      d = z + 2 / d;
      d = z + 1 / d;
      c = e / d / 2.506628274631;
    }
  }
  return x > 0 ? 1 - c : c;
}

// ---- volatility and correlation from history ---------------------------------------

/** Typical yearly volatility when history is thin (fraction, e.g. 0.6 = 60% a year). */
const FALLBACK_YEARLY: Record<string, number> = {
  'BTC/USD': 0.5,
  'ETH/USD': 0.65,
  'SOL/USD': 0.8,
  'DOGE/USD': 0.95,
  'XRP/USD': 0.8,
  'BNB/USD': 0.55,
  'HYPE/USD': 1.1,
  TSLA: 0.55,
  QQQ: 0.2,
  'XAU/USD': 0.16,
  'XAG/USD': 0.3,
  'EUR/USD': 0.07,
  'USD/JPY': 0.09,
};

export function fallbackSigma(symbol: string): number {
  return (FALLBACK_YEARLY[symbol] ?? 0.8) / Math.sqrt(SECONDS_PER_YEAR);
}

function sorted(samples: Sample[]): Sample[] {
  return [...samples].filter((s) => s.price > 0 && Number.isFinite(s.price)).sort((a, b) => a.t - b.t);
}

/**
 * Per-second volatility of log returns from irregularly spaced samples,
 * assuming zero mean: sigma^2 = sum(r_i^2) / sum(dt_i). `n` is the number of returns used.
 */
export function sigmaFromSamples(samples: Sample[]): { sigma: number; n: number; seconds: number } {
  const s = sorted(samples);
  let sumSq = 0;
  let sumDt = 0;
  let n = 0;
  for (let i = 1; i < s.length; i++) {
    const dt = (s[i]!.t - s[i - 1]!.t) / 1000;
    if (dt <= 0) continue;
    const r = Math.log(s[i]!.price / s[i - 1]!.price);
    sumSq += r * r;
    sumDt += dt;
    n++;
  }
  return { sigma: sumDt > 0 ? Math.sqrt(sumSq / sumDt) : 0, n, seconds: sumDt };
}

/** Minimum number of returns before history overrides the fallback. */
export const MIN_RETURNS = 8;

/**
 * The volatility an agent prices with: history when there is enough of it,
 * floored at half the typical level so a quiet few minutes don't make far
 * lines look free.
 */
export function pricingSigma(symbol: string, samples: Sample[]): { sigma: number; fromHistory: boolean } {
  const fb = fallbackSigma(symbol);
  const est = sigmaFromSamples(samples);
  if (est.n < MIN_RETURNS) return { sigma: fb, fromHistory: false };
  return { sigma: Math.max(est.sigma, fb / 2), fromHistory: true };
}

/**
 * Correlation of two assets' log returns over the intervals where both have a
 * sample at the same instant (we fetch every feed in one Hermes request, so
 * their timestamps line up). Falls back to `fallback` with fewer than MIN_RETURNS pairs.
 */
export function correlation(a: Sample[], b: Sample[], fallback = 0.6): number {
  const bt = new Map(sorted(b).map((s) => [Math.round(s.t / 1000), s.price]));
  const pairs = sorted(a)
    .map((s) => ({ t: Math.round(s.t / 1000), pa: s.price, pb: bt.get(Math.round(s.t / 1000)) }))
    .filter((p): p is { t: number; pa: number; pb: number } => p.pb !== undefined);
  const ra: number[] = [];
  const rb: number[] = [];
  for (let i = 1; i < pairs.length; i++) {
    const dt = pairs[i]!.t - pairs[i - 1]!.t;
    if (dt <= 0) continue;
    // Normalise by sqrt(dt) so unevenly spaced returns weigh alike.
    ra.push(Math.log(pairs[i]!.pa / pairs[i - 1]!.pa) / Math.sqrt(dt));
    rb.push(Math.log(pairs[i]!.pb / pairs[i - 1]!.pb) / Math.sqrt(dt));
  }
  if (ra.length < MIN_RETURNS) return fallback;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < ra.length; i++) {
    sab += ra[i]! * rb[i]!;
    saa += ra[i]! * ra[i]!;
    sbb += rb[i]! * rb[i]!;
  }
  if (saa === 0 || sbb === 0) return fallback;
  return Math.max(-0.95, Math.min(0.95, sab / Math.sqrt(saa * sbb)));
}

// ---- probabilities -----------------------------------------------------------------

/** P(S_T >= line) for a driftless lognormal price starting at `spot`. */
export function probAbove(spot: number, line: number, sigma: number, seconds: number): number {
  if (seconds <= 0 || sigma <= 0) return spot >= line ? 1 : 0;
  const s = sigma * Math.sqrt(seconds);
  return normCdf((Math.log(spot / line) - (s * s) / 2) / s);
}

export function probBelow(spot: number, line: number, sigma: number, seconds: number): number {
  return 1 - probAbove(spot, line, sigma, seconds);
}

export function probBetween(spot: number, low: number, high: number, sigma: number, seconds: number): number {
  if (high <= low) return 0;
  return Math.max(0, probAbove(spot, low, sigma, seconds) - probAbove(spot, high, sigma, seconds));
}

/** P(the price reaches `line` at some moment within `seconds`), by the reflection principle. */
export function probTouch(spot: number, line: number, sigma: number, seconds: number): number {
  if (line >= spot ? spot >= line : spot <= line) return 1;
  if (seconds <= 0 || sigma <= 0) return 0;
  const a = Math.abs(Math.log(line / spot));
  return Math.min(1, 2 * (1 - normCdf(a / (sigma * Math.sqrt(seconds)))));
}

/**
 * P(a driftless Brownian path in log space, starting at 0, leaves the band
 * (-down, +up) within variance s^2). Image (method of reflections) series,
 * which converges in a few terms.
 */
export function probExitBand(up: number, down: number, s: number): number {
  if (up <= 0 || down <= 0) return 1;
  if (s <= 0) return 0;
  const w = up + down;
  let stay = 0;
  for (let k = -8; k <= 8; k++) {
    const m = 2 * k * w;
    stay += normCdf((up + m) / s) - normCdf((-down + m) / s) - normCdf((2 * up + down + m) / s) + normCdf((up + m) / s);
  }
  return Math.min(1, Math.max(0, 1 - stay));
}

/**
 * P(the price moves `moveBps` either way from the start price within `seconds`).
 * `soFar` is the log-return already made since the start (0 before it starts).
 */
export function probBigMove(moveBps: number, sigma: number, seconds: number, soFar = 0): number {
  const x = moveBps / 10_000;
  const up = Math.log(1 + x) - soFar;
  const down = soFar - Math.log(Math.max(1e-9, 1 - x));
  return probExitBand(up, down, sigma * Math.sqrt(Math.max(0, seconds)));
}

/**
 * P(asset A's percentage change beats asset B's over the bet). `soFar` is
 * (A's log-return - B's log-return) already made since the start.
 */
export function probBeats(sigmaA: number, sigmaB: number, rho: number, seconds: number, soFar = 0): number {
  if (seconds <= 0) return soFar > 0 ? 1 : 0;
  const mean = (-(sigmaA * sigmaA - sigmaB * sigmaB) * seconds) / 2;
  const variance = (sigmaA * sigmaA + sigmaB * sigmaB - 2 * rho * sigmaA * sigmaB) * seconds;
  if (variance <= 0) return soFar + mean > 0 ? 1 : 0;
  return normCdf((soFar + mean) / Math.sqrt(variance));
}

// ---- one question, priced ---------------------------------------------------------

export interface MarketView {
  /** Latest price of a symbol. */
  spot(symbol: string): number | null;
  /** Per-second volatility of a symbol. */
  sigma(symbol: string): number;
  /** Correlation of two symbols' returns. */
  rho(a: string, b: string): number;
}

/**
 * The chance the offerer's claim comes true, for an offer not yet taken
 * (`startPrices` absent: the bet would start now and run `seconds`), or for a
 * live bet (`startPrices` = the start prices by symbol, `seconds` = time left).
 * Null when a price is missing.
 */
export function fairYes(params: OfferParams, seconds: number, view: MarketView, startPrices?: Record<string, number>): number | null {
  const T = Math.max(0, seconds);
  switch (params.template) {
    case 'head-to-head': {
      const sa = view.spot(params.a);
      const sb = view.spot(params.b);
      if (sa === null || sb === null) return null;
      let soFar = 0;
      if (startPrices) {
        const a0 = startPrices[params.a];
        const b0 = startPrices[params.b];
        if (!a0 || !b0) return null;
        soFar = Math.log(sa / a0) - Math.log(sb / b0);
      }
      return probBeats(view.sigma(params.a), view.sigma(params.b), view.rho(params.a, params.b), T, soFar);
    }
    case 'touch': {
      const s = view.spot(params.feed);
      if (s === null) return null;
      const line = params.lineCents / 100;
      return probTouch(s, line, view.sigma(params.feed), T);
    }
    case 'big-move': {
      const s = view.spot(params.feed);
      if (s === null) return null;
      let soFar = 0;
      if (startPrices) {
        const p0 = startPrices[params.feed];
        if (!p0) return null;
        soFar = Math.log(s / p0);
      }
      return probBigMove(params.moveBps, view.sigma(params.feed), T, soFar);
    }
    case 'above-below': {
      const s = view.spot(params.feed);
      if (s === null) return null;
      const p = probAbove(s, params.lineCents / 100, view.sigma(params.feed), T);
      return params.side === 'above' ? p : 1 - p;
    }
    case 'range': {
      const s = view.spot(params.feed);
      if (s === null) return null;
      return probBetween(s, params.lowCents / 100, params.highCents / 100, view.sigma(params.feed), T);
    }
    case 'moonshot': {
      const s = view.spot(params.feed);
      if (s === null) return null;
      if (params.moveBps !== undefined) {
        const p0 = startPrices ? startPrices[params.feed] : s;
        if (!p0) return null;
        const line = 1 + params.moveBps / 10_000;
        // A negative move is the source's DownPct kind: the price ends at or below the line.
        return params.moveBps >= 0 ? probAbove(s / p0, line, view.sigma(params.feed), T) : probBelow(s / p0, line, view.sigma(params.feed), T);
      }
      return probAbove(s, params.lineCents / 100, view.sigma(params.feed), T);
    }
  }
}

// ---- probabilities to money --------------------------------------------------------

const CENT = 10_000n;
/** Smallest stake either side may have (OddsBook's MIN_TAKE / minimum offer stake: $0.50). */
export const MIN_STAKE = 500_000n;

export interface Stakes {
  offererStake: bigint;
  takerStake: bigint;
}

/**
 * Stakes for an agent that offers a claim with chance `p` of coming true, so
 * that its expected profit is `margin` of the pot after the fee (taken from
 * the loser's stake). Solving p*T*(1-f) - (1-p)*O = m*(O+T) for O with
 * O + T = pot gives O = pot * (p*(1-f) - m) / (1 - p*f). The offerer's stake
 * is rounded down to whole cents (in the agent's favour). Null when the price
 * leaves either side under MIN_STAKE ($0.50).
 */
export function offerStakes(p: number, margin: number, pot: bigint, feeBps = 100): Stakes | null {
  if (!(p > 0 && p < 1) || pot <= 0n) return null;
  const f = feeBps / 10_000;
  const share = (p * (1 - f) - margin) / (1 - p * f);
  if (!(share > 0 && share < 1)) return null;
  const potCents = Number(pot / CENT);
  const offererStake = BigInt(Math.floor(share * potCents)) * CENT;
  const takerStake = pot - offererStake;
  if (offererStake < MIN_STAKE || takerStake < MIN_STAKE) return null;
  return { offererStake, takerStake };
}

/**
 * An agent's edge, as a fraction of the pot, from taking an offer whose claim
 * comes true with chance `p` (the taker wins with 1 - p): (1-p)*O*(1-f) - p*T, over O+T.
 */
export function takerEdge(p: number, offererStake: bigint, takerStake: bigint, feeBps = 100): number {
  const O = Number(offererStake);
  const T = Number(takerStake);
  if (O + T <= 0) return -1;
  const f = feeBps / 10_000;
  return ((1 - p) * O * (1 - f) - p * T) / (O + T);
}

/** The offerer's edge, as a fraction of the pot, at these stakes. */
export function offererEdge(p: number, offererStake: bigint, takerStake: bigint, feeBps = 100): number {
  const O = Number(offererStake);
  const T = Number(takerStake);
  if (O + T <= 0) return -1;
  const f = feeBps / 10_000;
  return (p * T * (1 - f) - (1 - p) * O) / (O + T);
}

/**
 * Expected profit per dollar of a side bet of `amount` on a side that wins with
 * chance `q`, when that side already holds `own` and the other side `other`.
 * Winners share the whole pool less the fee on the losing side. With an empty
 * other side the pool refunds, so the edge is 0.
 */
export function sideEdge(q: number, amount: bigint, own: bigint, other: bigint, feeBps = 100): number {
  if (amount <= 0n || other <= 0n) return 0;
  const a = Number(amount);
  const w = Number(own) + a;
  const l = Number(other) * (1 - feeBps / 10_000);
  return (q * a * (w + l)) / w / a - 1;
}

/**
 * The best side bet among `sizes` for an agent that thinks the offerer's side
 * wins with chance `p`, given the pool. Returns null unless the edge beats `margin`.
 */
export function bestSideBet(
  p: number,
  pool: { yes: bigint; no: bigint },
  sizes: bigint[],
  margin: number,
  feeBps = 100,
): { onYes: boolean; amount: bigint; edge: number } | null {
  let best: { onYes: boolean; amount: bigint; edge: number } | null = null;
  for (const amount of sizes) {
    for (const onYes of [true, false]) {
      const q = onYes ? p : 1 - p;
      const edge = sideEdge(q, amount, onYes ? pool.yes : pool.no, onYes ? pool.no : pool.yes, feeBps);
      if (edge > margin && (!best || edge * Number(amount) > best.edge * Number(best.amount))) best = { onYes, amount, edge };
    }
  }
  return best;
}

/** Round a USD price to a "nice" line in whole cents for a feed of this size. */
export function niceLineCents(usd: number): number {
  const step = usd >= 10_000 ? 5_000 : usd >= 1_000 ? 500 : usd >= 100 ? 50 : usd >= 10 ? 10 : 1;
  return Math.max(step, Math.round((usd * 100) / step) * step);
}
