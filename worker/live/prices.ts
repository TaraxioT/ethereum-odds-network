// Live prices (DATA=live) from Pyth Hermes. One batched `latest` request for
// every feed at most every few seconds while someone is watching, a rolling
// history per feed in SQLite for the price trail, and the oracle price at each
// bet's start and deadline. Hermes rate-limits bursts with 429 + retry-after,
// so every request goes through one gate that backs off.

import { FEEDS } from '../../core/feeds';

const HERMES = 'https://hermes.pyth.network';
/** Minimum gap between Hermes requests from this service. */
const MIN_GAP = 3_000;
/** Full-resolution history; older samples are thinned to about one a minute. */
const FULL_FOR = 2 * 60 * 60_000;
/** Longest bet (7 days) plus margin. */
const KEEP_FOR = 8 * 24 * 60 * 60_000;

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

interface ParsedPrice {
  id: string;
  price: { price: string; expo: number; publish_time: number };
}

export class HermesError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const bySymbol = new Map(FEEDS.map((f) => [f.symbol, f]));
const byId = new Map(FEEDS.map((f) => [f.id.slice(2).toLowerCase(), f]));

export class PriceService {
  private lastRequest = 0;
  private backoffUntil = 0;
  private lastPrune = 0;

  constructor(
    private sql: SqlStorage,
    private apiKey: string | undefined,
    private fetcher: Fetcher = (i, init) => fetch(i, init),
  ) {}

  /** True if a request may go out now (spacing and 429 back-off). */
  canRequest(now = Date.now()): boolean {
    return now >= this.backoffUntil && now - this.lastRequest >= MIN_GAP;
  }

  private async hermes(path: string, ids: string[], now = Date.now()): Promise<ParsedPrice[]> {
    if (now < this.backoffUntil) throw new HermesError(429, 'backing off');
    this.lastRequest = now;
    const qs = ids.map((id) => `ids[]=${id}`).join('&');
    const headers: Record<string, string> = {};
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const res = await this.fetcher(`${HERMES}${path}?${qs}&parsed=true&encoding=hex`, { headers, signal: AbortSignal.timeout(5_000) });
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after') ?? 45);
      this.backoffUntil = now + (Number.isFinite(after) && after > 0 ? after : 45) * 1000;
      await res.body?.cancel();
      throw new HermesError(429, 'rate limited');
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new HermesError(res.status, `hermes ${res.status}`);
    }
    const body = (await res.json()) as { parsed?: ParsedPrice[] };
    return body.parsed ?? [];
  }

  /** Fetch the latest price of every entitled feed in one request and store it. */
  async poll(now = Date.now()): Promise<number> {
    if (!this.canRequest(now)) return 0;
    const ids = FEEDS.filter((f) => f.entitled).map((f) => f.id);
    const parsed = await this.hermes('/v2/updates/price/latest', ids, now);
    let n = 0;
    for (const p of parsed) {
      const f = byId.get(p.id.replace(/^0x/, '').toLowerCase());
      if (!f) continue;
      this.store(f.symbol, p.price.publish_time * 1000, toUsd(p.price));
      n++;
    }
    if (now - this.lastPrune > 10 * 60_000) this.prune(now);
    return n;
  }

  /**
   * The oracle price of `symbols` at second `t`: the first update at or after t,
   * within 60 s. Returns null per symbol when Hermes has none (market closed,
   * no data yet). Throws on rate limits and network errors.
   */
  async at(symbols: string[], t: number, now = Date.now()): Promise<Record<string, { t: number; price: number } | null>> {
    const feeds = symbols.map((s) => bySymbol.get(s)).filter((f) => f !== undefined);
    const out: Record<string, { t: number; price: number } | null> = Object.fromEntries(symbols.map((s) => [s, null]));
    let parsed: ParsedPrice[];
    try {
      parsed = await this.hermes(`/v2/updates/price/${t}`, feeds.map((f) => f.id), now);
    } catch (err) {
      if (err instanceof HermesError && err.status === 404) return out;
      throw err;
    }
    for (const p of parsed) {
      const f = byId.get(p.id.replace(/^0x/, '').toLowerCase());
      // Hermes answers a time after its newest data with an earlier update: reject those.
      if (!f || p.price.publish_time < t || p.price.publish_time > t + 60) continue;
      const usd = toUsd(p.price);
      out[f.symbol] = { t: p.price.publish_time * 1000, price: usd };
      this.store(f.symbol, p.price.publish_time * 1000, usd);
    }
    return out;
  }

  store(symbol: string, t: number, price: number): void {
    this.sql.exec('INSERT OR IGNORE INTO prices (symbol, t, price) VALUES (?, ?, ?)', symbol, t, price);
  }

  latest(symbol: string): { t: number; price: number } | null {
    return this.sql.exec<{ t: number; price: number }>('SELECT t, price FROM prices WHERE symbol = ? ORDER BY t DESC LIMIT 1', symbol).toArray()[0] ?? null;
  }

  /** The stored price at or before t (or the first after it if there is none before). */
  near(symbol: string, t: number): number | null {
    const before = this.sql.exec<{ price: number }>('SELECT price FROM prices WHERE symbol = ? AND t <= ? ORDER BY t DESC LIMIT 1', symbol, t).toArray()[0];
    if (before) return before.price;
    return this.sql.exec<{ price: number }>('SELECT price FROM prices WHERE symbol = ? AND t > ? ORDER BY t ASC LIMIT 1', symbol, t).toArray()[0]?.price ?? null;
  }

  /**
   * Samples [t, price] every `step` ms from `from` to `to`, interpolated
   * linearly between stored points (flat before the first and after the last).
   * Empty when nothing is stored in or around the range.
   */
  series(symbol: string, from: number, to: number, step: number): Array<[number, number]> {
    const rows = this.sql
      .exec<{ t: number; price: number }>(
        `SELECT t, price FROM (SELECT t, price FROM prices WHERE symbol = ? AND t < ? ORDER BY t DESC LIMIT 1)
         UNION ALL SELECT t, price FROM prices WHERE symbol = ? AND t >= ? AND t <= ?
         UNION ALL SELECT t, price FROM (SELECT t, price FROM prices WHERE symbol = ? AND t > ? ORDER BY t ASC LIMIT 1)
         ORDER BY t ASC`,
        symbol,
        from,
        symbol,
        from,
        to,
        symbol,
        to,
      )
      .toArray();
    if (rows.length === 0) return [];
    const out: Array<[number, number]> = [];
    const n = Math.min(2_000, Math.max(1, Math.floor((to - from) / step)));
    let j = 0;
    for (let i = 0; i <= n; i++) {
      const t = i === n ? to : from + i * step;
      while (j + 1 < rows.length && rows[j + 1]!.t <= t) j++;
      const a = rows[j]!;
      const b = rows[j + 1];
      let p: number;
      if (t <= a.t || !b) p = a.price;
      else p = a.price + ((b.price - a.price) * (t - a.t)) / (b.t - a.t);
      out.push([t, p]);
    }
    return out;
  }

  /** Drop history older than the longest bet; thin older samples to about one a minute. */
  prune(now = Date.now()): void {
    this.lastPrune = now;
    this.sql.exec('DELETE FROM prices WHERE t < ?', now - KEEP_FOR);
    this.sql.exec('DELETE FROM prices WHERE t < ? AND (t / 1000) % 60 >= 5 AND t NOT IN (SELECT t FROM bet_prices WHERE price IS NOT NULL)', now - FULL_FOR);
  }
}

export function toUsd(p: { price: string; expo: number }): number {
  return Number(p.price) * 10 ** p.expo;
}
