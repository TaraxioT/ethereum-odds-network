// Pyth Hermes client for the keeper: one request at a time, at most about one per second,
// and a shared back-off after HTTP 429. Every update used for a proof is checked to be
// published at exactly the requested second (Hermes returns an earlier update when the
// requested second is newer than its data, which the contract would reject).

import type { Hex } from '../../core/types';

export const HERMES_BASE = 'https://hermes.pyth.network';
/** Minimum gap between two Hermes requests from this object. */
export const HERMES_MIN_GAP_MS = 1_100;
/** Back-off after a 429 when Hermes sends no retry-after (it usually says 45 s). */
export const HERMES_DEFAULT_RETRY_AFTER_S = 45;

export interface ParsedPrice {
  /** Feed id without the 0x prefix, lower case (as Hermes returns it). */
  id: string;
  price: { price: string; conf: string; expo: number; publish_time: number };
  metadata?: { prev_publish_time?: number; proof_available_time?: number };
}

export interface HermesResponse {
  binary: { encoding: string; data: string[] };
  parsed?: ParsedPrice[];
}

/** One feed's price at one second, with the update blob(s) that prove it on-chain. */
export interface PricePoint {
  id: Hex;
  /** Price as an 18-decimal fixed-point integer (what the sources compare). */
  wad: bigint;
  publishTime: number;
}

export interface VerifiedUpdate {
  /** Hex blobs for `bytes[]` in the proof. */
  data: Hex[];
  points: PricePoint[];
}

export class HermesError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** For 429: seconds Hermes asked us to wait. */
    readonly retryAfterS?: number,
  ) {
    super(message);
    this.name = 'HermesError';
  }
  get rateLimited(): boolean {
    return this.status === 429;
  }
}

/**
 * Why an update can't be used:
 *  - `missing`: Hermes has nothing for that second (404) or no data at all;
 *  - `early`: Hermes answered with an update from before T (T is newer than its data; retry later);
 *  - `late`: the first update after T was published after T + maxLag (nothing in the data window);
 *  - `feed`: a feed was missing from the answer.
 * `missing` and `late` mean "no data for that second"; only they (or a closed market) allow a no-data settle.
 */
export type NotPublishedKind = 'missing' | 'early' | 'late' | 'feed';

/** The data asked for does not (yet) exist at that second; retrying later may help. */
export class NotPublishedError extends Error {
  constructor(
    message: string,
    readonly kind: NotPublishedKind = 'missing',
  ) {
    super(message);
    this.name = 'NotPublishedError';
  }
  /** Hermes says there is no update for that second inside the window (not just "not yet"). */
  get noData(): boolean {
    return this.kind === 'missing' || this.kind === 'late';
  }
}

const strip0x = (id: string) => (id.startsWith('0x') ? id.slice(2) : id).toLowerCase();

/** price * 10^(expo + 18), exact for expo in [-18, 18]. */
export function toWad(price: string, expo: number): bigint {
  const e = expo + 18;
  if (e < 0 || e > 36) throw new Error(`unsupported expo ${expo}`);
  return BigInt(price) * 10n ** BigInt(e);
}

/**
 * Check a Hermes response holds every feed in `ids` published at second `t` or at most `maxLagS` seconds after
 * it (the first update at or after `t`, which is what the contract's `parsePriceFeedUpdatesUnique(t, t + GRACE)`
 * accepts), or with `t` omitted, just parse it. Throws NotPublishedError otherwise.
 */
export function verifyUpdate(body: HermesResponse, ids: readonly Hex[], t?: number, maxLagS = 0): VerifiedUpdate {
  if (!body?.binary || body.binary.encoding !== 'hex' || !Array.isArray(body.binary.data) || body.binary.data.length === 0) {
    throw new NotPublishedError('Hermes returned no update data');
  }
  const parsed = body.parsed ?? [];
  const points: PricePoint[] = [];
  for (const id of ids) {
    const p = parsed.find((x) => strip0x(x.id) === strip0x(id));
    if (!p) throw new NotPublishedError(`feed ${id.slice(0, 10)} missing from Hermes update`, 'feed');
    const publishTime = p.price.publish_time;
    if (t !== undefined && (publishTime < t || publishTime > t + maxLagS)) {
      const kind = publishTime < t ? 'early' : 'late';
      throw new NotPublishedError(`publish_time ${publishTime} != requested ${t}${maxLagS ? ` (+${maxLagS} s)` : ''} for feed ${id.slice(0, 10)}`, kind);
    }
    points.push({ id, wad: toWad(p.price.price, p.price.expo), publishTime });
  }
  return { data: body.binary.data.map((d) => (d.startsWith('0x') ? d : `0x${d}`) as Hex), points };
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface HermesClientOptions {
  apiKey?: string;
  fetcher?: Fetcher;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  minGapMs?: number;
}

export class HermesClient {
  private lastRequestAt = 0;
  /** No requests before this time (ms) after a 429. */
  blockedUntil = 0;
  private readonly fetcher: Fetcher;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minGapMs: number;

  constructor(private readonly opts: HermesClientOptions = {}) {
    this.fetcher = opts.fetcher ?? ((i, init) => fetch(i, init));
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.minGapMs = opts.minGapMs ?? HERMES_MIN_GAP_MS;
  }

  private async get(path: string): Promise<HermesResponse> {
    return (await this.getJson(path)) as HermesResponse;
  }

  private async getJson(path: string): Promise<unknown> {
    const now = this.now();
    if (now < this.blockedUntil) {
      throw new HermesError(`Hermes rate-limited for ${Math.ceil((this.blockedUntil - now) / 1000)} s more`, 429);
    }
    const wait = this.lastRequestAt + this.minGapMs - now;
    if (wait > 0) await this.sleep(wait);
    this.lastRequestAt = this.now();
    const headers: Record<string, string> = {};
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;
    let res: Response;
    try {
      res = await this.fetcher(`${HERMES_BASE}${path}`, { headers, signal: AbortSignal.timeout(8_000) });
    } catch (err) {
      throw new HermesError(`Hermes request failed: ${String(err)}`, null);
    }
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'));
      const retryAfterS = Number.isFinite(ra) && ra > 0 ? ra : HERMES_DEFAULT_RETRY_AFTER_S;
      this.blockedUntil = this.now() + retryAfterS * 1000;
      await res.body?.cancel();
      throw new HermesError(`Hermes 429, retry after ${retryAfterS} s`, 429, retryAfterS);
    }
    if (res.status === 404) {
      await res.body?.cancel();
      throw new NotPublishedError(`Hermes 404 for ${path.split('?')[0]}`);
    }
    if (!res.ok) {
      const text = (await res.text()).slice(0, 200);
      throw new HermesError(`Hermes ${res.status}: ${text}`, res.status);
    }
    return await res.json();
  }

  private static query(ids: readonly Hex[]): string {
    return `${ids.map((id) => `ids[]=${id}`).join('&')}&encoding=hex&parsed=true`;
  }

  /**
   * The update(s) for `ids` published at second `t` (or the first after it, at most `maxLagS` later);
   * throws NotPublishedError if any feed's publish_time is outside that.
   */
  async updateAt(ids: readonly Hex[], t: number, maxLagS = 0): Promise<VerifiedUpdate> {
    const body = await this.get(`/v2/updates/price/${t}?${HermesClient.query(ids)}`);
    return verifyUpdate(body, ids, t, maxLagS);
  }

  /**
   * One update per second for `ids` over [start, start + n] (n <= 60), in one request:
   * Hermes `/v2/updates/price/{start}/{n}`. Each item has its own update blob(s). An empty array if Hermes has none.
   */
  async range(ids: readonly Hex[], start: number, n: number): Promise<VerifiedUpdate[]> {
    if (n < 1 || n > 60) throw new Error(`range length ${n} out of 1..60`);
    let body: unknown;
    try {
      body = await this.getJson(`/v2/updates/price/${start}/${n}?${HermesClient.query(ids)}`);
    } catch (err) {
      if (err instanceof NotPublishedError && err.kind === 'missing') return [];
      throw err;
    }
    const items = Array.isArray(body) ? (body as HermesResponse[]) : [body as HermesResponse];
    const out: VerifiedUpdate[] = [];
    for (const item of items) {
      try {
        out.push(verifyUpdate(item, ids));
      } catch {
        /* an item without every feed: skip it */
      }
    }
    return out;
  }

  /** The latest prices for `ids` in one request. */
  async latest(ids: readonly Hex[]): Promise<VerifiedUpdate> {
    const body = await this.get(`/v2/updates/price/latest?${HermesClient.query(ids)}`);
    return verifyUpdate(body, ids);
  }
}
