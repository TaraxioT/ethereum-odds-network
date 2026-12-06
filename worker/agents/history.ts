// The agents' own price history, in the Agents Durable Object's SQLite: one
// batched Hermes `latest` request per tick for every entitled feed, plus a
// one-time backfill of a few points over the last half hour so volatility is
// estimated from real data from the first tick. Hermes rate-limits bursts
// (429 + retry-after), so requests are spaced and back off.

import { FEEDS, isMarketOpen } from '../../core/feeds';
import { correlation, pricingSigma, type MarketView, type Sample } from './pricing';

const HERMES = 'https://hermes.pyth.network';
const MIN_GAP_MS = 1_500;
/** History used for volatility and correlation. */
export const VOL_WINDOW_MS = 60 * 60_000;
const KEEP_MS = 6 * 60 * 60_000;
/** A spot older than this is stale: no quotes from it while its market is open. */
const STALE_MS = 3 * 60_000;
/** D76: while a market is closed its last price stands (the close), for up to this long (a long weekend). */
const CLOSED_MS = 4 * 24 * 60 * 60_000;

interface Parsed {
  id: string;
  price: { price: string; expo: number; publish_time: number };
}

const byId = new Map(FEEDS.map((f) => [f.id.slice(2).toLowerCase(), f]));
const ENTITLED = FEEDS.filter((f) => f.entitled);

const bySymbol = new Map(FEEDS.map((f) => [f.symbol, f]));

/** Is this feed's market shut at `now` (never for crypto)? */
export function closedNow(symbol: string, now: number): boolean {
  const f = bySymbol.get(symbol);
  return !!f && f.marketHours !== '24/7' && !isMarketOpen(f.marketHours, now);
}

export class PriceHistory {
  private lastRequest = 0;
  private backoffUntil = 0;

  constructor(
    private sql: SqlStorage,
    private apiKey: string | undefined,
  ) {
    sql.exec('CREATE TABLE IF NOT EXISTS prices (symbol TEXT NOT NULL, t INTEGER NOT NULL, price REAL NOT NULL, PRIMARY KEY (symbol, t))');
  }

  private async hermes(path: string): Promise<Parsed[]> {
    const now = Date.now();
    if (now < this.backoffUntil) throw new Error('hermes: backing off after a rate limit');
    const wait = this.lastRequest + MIN_GAP_MS - now;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastRequest = Date.now();
    const qs = ENTITLED.map((f) => `ids[]=${f.id}`).join('&');
    const headers: Record<string, string> = {};
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const res = await fetch(`${HERMES}${path}?${qs}&parsed=true&encoding=hex`, { headers, signal: AbortSignal.timeout(8_000) });
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after') ?? 45);
      this.backoffUntil = Date.now() + (Number.isFinite(after) && after > 0 ? after : 45) * 1000;
      await res.body?.cancel();
      throw new Error('hermes: rate limited');
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`hermes: HTTP ${res.status}`);
    }
    return ((await res.json()) as { parsed?: Parsed[] }).parsed ?? [];
  }

  private store(parsed: Parsed[], minPublish = 0): number {
    let n = 0;
    for (const p of parsed) {
      const f = byId.get(p.id.replace(/^0x/, '').toLowerCase());
      if (!f || p.price.publish_time < minPublish) continue;
      const usd = Number(p.price.price) * 10 ** p.price.expo;
      this.sql.exec('INSERT OR IGNORE INTO prices (symbol, t, price) VALUES (?, ?, ?)', f.symbol, p.price.publish_time * 1000, usd);
      n++;
    }
    return n;
  }

  /** Latest price of every entitled feed (one request). */
  async poll(): Promise<number> {
    const n = this.store(await this.hermes('/v2/updates/price/latest'));
    // Keep each feed's latest price however old: a closed market's last price is what it is priced from (D76).
    this.sql.exec('DELETE FROM prices WHERE t < ? AND t < (SELECT MAX(t) FROM prices p2 WHERE p2.symbol = prices.symbol)', Date.now() - KEEP_MS);
    return n;
  }

  /** Fill the last half hour with a point every 3 minutes if history is thin (at most 10 requests, once). */
  async backfill(): Promise<number> {
    const since = Date.now() - 30 * 60_000;
    const have = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM prices WHERE symbol = 'ETH/USD' AND t > ?", since).one().n;
    if (have >= 10) return 0;
    let n = 0;
    const nowS = Math.floor(Date.now() / 1000);
    for (let k = 10; k >= 1; k--) {
      const t = nowS - k * 180;
      try {
        n += this.store(await this.hermes(`/v2/updates/price/${t}`), t);
      } catch {
        break; // rate limited or down: the per-tick poll fills it in over time
      }
    }
    return n;
  }

  samples(symbol: string, since: number): Sample[] {
    return this.sql.exec<{ t: number; price: number }>('SELECT t, price FROM prices WHERE symbol = ? AND t >= ? ORDER BY t', symbol, since).toArray();
  }

  latest(symbol: string): Sample | null {
    return this.sql.exec<{ t: number; price: number }>('SELECT t, price FROM prices WHERE symbol = ? ORDER BY t DESC LIMIT 1', symbol).toArray()[0] ?? null;
  }

  /** The stored price nearest `t`, within `within` ms. */
  near(symbol: string, t: number, within = 30_000): number | null {
    return (
      this.sql
        .exec<{ price: number }>('SELECT price FROM prices WHERE symbol = ? AND t BETWEEN ? AND ? ORDER BY ABS(t - ?) LIMIT 1', symbol, t - within, t + within, t)
        .toArray()[0]?.price ?? null
    );
  }

  /** A market view for pricing at `now`: fresh spots, per-second volatility and correlations from the last hour. */
  view(now: number): MarketView & { fromHistory(symbol: string): boolean } {
    const since = now - VOL_WINDOW_MS;
    const cache = new Map<string, Sample[]>();
    const samples = (s: string) => {
      let v = cache.get(s);
      if (!v) cache.set(s, (v = this.samples(s, since)));
      return v;
    };
    const sig = new Map<string, { sigma: number; fromHistory: boolean }>();
    const sigma = (s: string) => {
      let v = sig.get(s);
      if (!v) sig.set(s, (v = pricingSigma(s, samples(s))));
      return v;
    };
    return {
      spot: (s) => {
        const l = this.latest(s);
        if (!l) return null;
        if (now - l.t < STALE_MS) return l.price;
        // D76: a closed market is priced from its last price (shown as "last $405.32").
        return closedNow(s, now) && now - l.t < CLOSED_MS ? l.price : null;
      },
      sigma: (s) => sigma(s).sigma,
      rho: (a, b) => correlation(samples(a), samples(b)),
      fromHistory: (s) => sigma(s).fromHistory,
    };
  }
}
