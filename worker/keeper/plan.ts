// What a bet needs to settle: which feeds, at which seconds, and whether it is a touch-style
// bet the keeper must watch. Pure functions over the on-chain source address and params.

import { decodeAbiParameters, type Hex } from 'viem';
import { AtTimeKind, SEPOLIA, sourceKind, TouchKind } from '../../core/chain';
import { FEEDS, isMarketOpen, type MarketHours } from '../../core/feeds';
import type { TemplateId } from '../../core/types';

/** GRACE on every deployed source (checked on Sepolia: `GRACE()` = 600). */
export const GRACE_S = 600;

export type SourceKind = 'headToHead' | 'atTime' | 'touch';

export interface SourceAddresses {
  headToHeadSource: Hex;
  atTimeSource: Hex;
  touchSource: Hex;
}

export interface BetTimes {
  /** Unix seconds. */
  startAt: number;
  deadline: number;
}

export interface Plan {
  source: SourceKind;
  template: TemplateId;
  /** Feeds in the order the source reads them. */
  feeds: Hex[];
  /** Kind number inside the source (AtTimeKind or TouchKind); 0 for head-to-head. */
  kind: number;
  /** a / x: 18-dp level or basis points. */
  a: bigint;
  b: bigint;
  /** True when the proof's startUpdate must hold the first update at `startAt`. */
  needsStart: boolean;
  /** Touch-style: Yes as soon as a crossing is proven; otherwise No after deadline + GRACE. */
  touch: boolean;
}

const eq = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();

export function sourceKindOf(source: Hex, addrs: SourceAddresses = SEPOLIA): SourceKind | null {
  if (addrs === SEPOLIA) return sourceKind(source); // v2 or legacy sources
  if (eq(source, addrs.headToHeadSource)) return 'headToHead';
  if (eq(source, addrs.atTimeSource)) return 'atTime';
  if (eq(source, addrs.touchSource)) return 'touch';
  return null;
}

export function planFor(source: Hex, params: Hex, addrs: SourceAddresses = SEPOLIA): Plan {
  const kind = sourceKindOf(source, addrs);
  if (kind === 'headToHead') {
    const [fa, fb] = decodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], params);
    return { source: kind, template: 'head-to-head', feeds: [fa, fb], kind: 0, a: 0n, b: 0n, needsStart: true, touch: false };
  }
  if (kind === 'atTime') {
    const [feed, k, a, b] = decodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint8' }, { type: 'int256' }, { type: 'int256' }],
      params,
    );
    const template: TemplateId =
      k === AtTimeKind.Between ? 'range' : k === AtTimeKind.UpPct || k === AtTimeKind.DownPct ? 'moonshot' : 'above-below';
    const needsStart = k === AtTimeKind.UpPct || k === AtTimeKind.DownPct;
    return { source: kind, template, feeds: [feed], kind: k, a, b, needsStart, touch: false };
  }
  if (kind === 'touch') {
    const [feed, k, x] = decodeAbiParameters([{ type: 'bytes32' }, { type: 'uint8' }, { type: 'int256' }], params);
    const move = k === TouchKind.MoveEitherPct;
    return { source: kind, template: move ? 'big-move' : 'touch', feeds: [feed], kind: k, a: x, b: 0n, needsStart: move, touch: true };
  }
  throw new Error(`unknown settlement source ${source}`);
}

/** The exact seconds whose updates go into the proof of a deadline (non-touch) bet. */
export function proofTimes(plan: Plan, bet: BetTimes): { start?: number; end: number } {
  return plan.needsStart ? { start: bet.startAt, end: bet.deadline } : { end: bet.deadline };
}

function hoursOf(feed: Hex): MarketHours {
  return FEEDS.find((f) => eq(f.id, feed))?.marketHours ?? '24/7';
}

/** Whether Pyth publishes every feed of the plan at second `t` (non-crypto freezes when its market is closed). */
export function dataPossibleAt(plan: Plan, t: number): boolean {
  return plan.feeds.every((f) => isMarketOpen(hoursOf(f), t * 1000));
}

/** Whether every second the proof needs can have data at all. */
export function proofDataPossible(plan: Plan, bet: BetTimes): boolean {
  const { start, end } = proofTimes(plan, bet);
  return dataPossibleAt(plan, end) && (start === undefined || dataPossibleAt(plan, start));
}

/** Touch-style: does price `p` (18 dp) cross the line? `start` is the start price for big move. */
export function crosses(plan: Plan, p: bigint, start?: bigint): boolean {
  if (!plan.touch) return false;
  if (plan.kind === TouchKind.TouchAbove) return p >= plan.a;
  if (plan.kind === TouchKind.TouchBelow) return p <= plan.a;
  if (start === undefined || start <= 0n) return false;
  const move = p > start ? p - start : start - p;
  return move * 10_000n >= start * plan.a;
}
