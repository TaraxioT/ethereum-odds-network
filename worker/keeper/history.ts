// The touch history scan: before a touch bet may be settled No, the keeper reads every second of its
// window from Hermes (`/v2/updates/price/{start}/{n}`, one update per second, 60 s per request) and looks for
// a second that crossed the line. A short wick between two `latest` polls is found here, and the update for
// that exact second is the Yes proof. Results are cached per feed and chunk, so bets on the same feed share
// requests.

import type { Hex } from 'viem';
import type { VerifiedUpdate } from './hermes';
import { crosses, type BetTimes, type Plan } from './plan';

export interface RangeSource {
  range(ids: readonly Hex[], start: number, n: number): Promise<VerifiedUpdate[]>;
}

export interface Crossing {
  /** Publish time (s) of the crossing update. */
  t: number;
  /** The update blob(s) for that second (the proof's touch update). */
  data: Hex[];
  /** The price (18 dp). */
  wad: bigint;
}

/** The first update in `updates` inside [startAt, deadline] whose price for the plan's feed crosses the line. */
export function firstCrossing(plan: Plan, updates: readonly VerifiedUpdate[], bet: BetTimes, startWad?: bigint): Crossing | null {
  const feed = plan.feeds[0]!.toLowerCase();
  let best: Crossing | null = null;
  for (const u of updates) {
    const p = u.points.find((x) => x.id.toLowerCase() === feed);
    if (!p || p.publishTime < bet.startAt || p.publishTime > bet.deadline) continue;
    if (!crosses(plan, p.wad, startWad)) continue;
    if (!best || p.publishTime < best.t) best = { t: p.publishTime, data: u.data, wad: p.wad };
  }
  return best;
}

/** A small cache of range results keyed by feed and chunk start (bets on one feed share requests). */
export class RangeCache {
  private readonly map = new Map<string, { updates: VerifiedUpdate[]; at: number }>();

  constructor(private readonly max = 64) {}

  key(feed: Hex, start: number, n: number): string {
    return `${feed.toLowerCase()}:${start}:${n}`;
  }

  get(feed: Hex, start: number, n: number): VerifiedUpdate[] | undefined {
    return this.map.get(this.key(feed, start, n))?.updates;
  }

  set(feed: Hex, start: number, n: number, updates: VerifiedUpdate[]): void {
    this.map.set(this.key(feed, start, n), { updates, at: Date.now() });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
}
