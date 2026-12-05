// A deterministic price model for DATA=fixtures. Same symbol, time and anchor
// always give the same price, so the price trail, the settlement and every
// reload agree. At the anchor (when the fixtures were seeded) each price is
// exactly its base, which is the live price on 5 December 2026.
// Markets that are closed (equities, metals, FX on a weekend) stay frozen.

import { FEEDS, isMarketOpen } from './feeds';

/** Live Pyth prices on 5 December 2026, in USD (docs/10-findings.md). */
export const BASE_PRICES: Readonly<Record<string, number>> = {
  'BTC/USD': 43_788,
  'ETH/USD': 1_378,
  'SOL/USD': 55.39,
  'DOGE/USD': 0.0448,
  'XRP/USD': 0.7135,
  'BNB/USD': 423.41,
  'HYPE/USD': 57.44,
  TSLA: 405.32,
  QQQ: 647.69,
  'XAU/USD': 3_795,
  'XAG/USD': 46.33,
  'EUR/USD': 1.0828,
  'USD/JPY': 160.72,
};

/** Rough size of a one-hour move, as a fraction of the price. */
const HOURLY_VOL: Readonly<Record<string, number>> = {
  'BTC/USD': 0.0045,
  'ETH/USD': 0.006,
  'SOL/USD': 0.008,
  'DOGE/USD': 0.009,
  'XRP/USD': 0.007,
  'BNB/USD': 0.005,
  'HYPE/USD': 0.011,
  TSLA: 0.007,
  QQQ: 0.003,
  'XAU/USD': 0.0025,
  'XAG/USD': 0.004,
  'EUR/USD': 0.0008,
  'USD/JPY': 0.001,
};

const MINUTE = 60_000;

function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (const ch of s) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Hash an integer bucket to [-1, 1). */
function noise(seed: number, k: number): number {
  let x = (seed ^ Math.imul(k | 0, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 2_147_483_648 - 1;
}

/** Smooth value noise over buckets of `period` ms. */
function smoothNoise(seed: number, t: number, period: number): number {
  const u = t / period;
  const k = Math.floor(u);
  const f = u - k;
  const s = f * f * (3 - 2 * f);
  return noise(seed, k) * (1 - s) + noise(seed, k + 1) * s;
}

/** The log-price offset of a symbol at time t (dimensionless, before scaling by vol). */
function wave(symbol: string, t: number): number {
  const seed = hash32(symbol);
  const ph = (n: number) => ((seed >>> (n * 4)) & 0xff) / 255 * Math.PI * 2;
  return (
    0.3 * Math.sin((2 * Math.PI * t) / (7 * MINUTE) + ph(0)) +
    0.5 * Math.sin((2 * Math.PI * t) / (23 * MINUTE) + ph(1)) +
    0.8 * Math.sin((2 * Math.PI * t) / (61 * MINUTE) + ph(2)) +
    1.1 * Math.sin((2 * Math.PI * t) / (167 * MINUTE) + ph(3)) +
    0.3 * smoothNoise(seed, t, 20_000) +
    0.08 * smoothNoise(seed ^ 0x5bd1e995, t, 6_000)
  );
}

export function isKnownSymbol(symbol: string): boolean {
  return symbol in BASE_PRICES;
}

const openCache = new Map<string, boolean>();

/** True if the symbol trades at `t` (crypto always; others by their market hours, per minute). */
export function marketOpenAt(symbol: string, t: number): boolean {
  const feed = FEEDS.find((f) => f.symbol === symbol);
  if (!feed) return false;
  if (feed.marketHours === '24/7') return true;
  const key = `${feed.marketHours}:${Math.floor(t / 60_000)}`;
  let open = openCache.get(key);
  if (open === undefined) {
    open = isMarketOpen(feed.marketHours, Math.floor(t / 60_000) * 60_000);
    if (openCache.size > 50_000) openCache.clear();
    openCache.set(key, open);
  }
  return open;
}

/** The next time (ms, on a 15-minute grid) the symbol's market is open, searching up to 8 days. */
export function nextMarketOpen(symbol: string, from: number): number | null {
  const step = 15 * 60_000;
  let t = Math.ceil(from / step) * step;
  for (let i = 0; i < 8 * 96; i++, t += step) if (marketOpenAt(symbol, t)) return t;
  return null;
}

/**
 * The fixture price of `symbol` at time `t` (ms), in USD. `anchor` is the time
 * the fixtures were seeded; the price at the anchor is the base price.
 * Non-crypto feeds are frozen at the base while their market is closed.
 */
export function priceAt(symbol: string, t: number, anchor: number): number {
  const base = BASE_PRICES[symbol];
  if (base === undefined) throw new Error(`unknown symbol ${symbol}`);
  if (!marketOpenAt(symbol, t) || !marketOpenAt(symbol, anchor)) return base;
  const vol = HOURLY_VOL[symbol] ?? 0.005;
  return base * Math.exp(vol * (wave(symbol, t) - wave(symbol, anchor)));
}

/** Evenly spaced samples [t, price] from `from` to `to` inclusive. */
export function priceSeries(symbol: string, from: number, to: number, step: number, anchor: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const n = Math.min(2_000, Math.max(1, Math.floor((to - from) / step)));
  for (let i = 0; i <= n; i++) {
    const t = i === n ? to : from + i * step;
    out.push([t, priceAt(symbol, t, anchor)]);
  }
  return out;
}

/** Round a USD price to whole cents (the unit lines are stored in). */
export function toCents(usd: number): number {
  return Math.round(usd * 100);
}
