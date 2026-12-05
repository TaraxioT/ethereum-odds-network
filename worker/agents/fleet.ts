// The evolutionary loop's decisions: spawn a specialist for a family with
// demand and none, prune one whose record falls below the keep line, and copy
// the best one with one setting (its margin) changed. Pure: tested in
// test/agents-fleet.test.ts; the Agents Durable Object carries them out on chain.

import { formatUsd } from '../../core/money';
import type { AgentSettings, Family } from './records';
import { FAMILY_LABEL, HOUSE_LABEL } from './roster';

/** Keep line: a specialist with at least BAR_BETS settled bets and a net under BAR_NET is pruned. */
export const BAR_BETS = 10;
export const BAR_NET = -5_000_000n;
/** Demand: takes in this window per family; a family with SPAWN_DEMAND or more and no specialist gets one. */
export const DEMAND_WINDOW_MS = 30 * 60_000;
export const SPAWN_DEMAND = 3;

export interface MemberView {
  label: string;
  settings: AgentSettings;
  /** 'pruned' when pruned or when the registry shows the name expired or unregistered. */
  status: 'active' | 'spawning' | 'pruned';
  isHouse: boolean;
  /** From the record hook: settled bets (wins + losses), net in USDC base units. */
  won: number;
  lost: number;
  net: bigint;
  spawnedAt: number;
  /** Offers posted, takes and side bets in the last hour (a tie-break for a forced prune). */
  activity?: number;
}

export function belowBar(m: Pick<MemberView, 'won' | 'lost' | 'net'>): boolean {
  return m.won + m.lost >= BAR_BETS && m.net < BAR_NET;
}

/** Takes per family in the window. */
export function demandByFamily(takes: Array<{ family: Family; at: number }>, now: number, windowMs = DEMAND_WINDOW_MS): Map<Family, number> {
  const out = new Map<Family, number>();
  for (const t of takes) if (now - t.at <= windowMs) out.set(t.family, (out.get(t.family) ?? 0) + 1);
  return out;
}

const live = (ms: MemberView[]) => ms.filter((m) => m.status !== 'pruned');

/** A label not yet used: "bells", then "bells-2", "bells-3"... */
export function nextLabel(stem: string, taken: Set<string>): string {
  if (!taken.has(stem)) return stem;
  for (let i = 2; ; i++) if (!taken.has(`${stem}-${i}`)) return `${stem}-${i}`;
}

export interface SpawnPlan {
  kind: 'spawn';
  family: Family;
  settings: AgentSettings;
  parent: string;
  reason: string;
}
export interface PrunePlan {
  kind: 'prune';
  label: string;
  reason: string;
}
export interface CopyPlan {
  kind: 'copy';
  from: string;
  settings: AgentSettings;
  reason: string;
}
export type Plan = SpawnPlan | PrunePlan | CopyPlan;

const DEFAULT_MARGIN: Record<Family, number> = { all: 0.05, 'head-to-head': 0.04, touch: 0.04, moonshot: 0.06, rwa: 0.05, bell: 0.04 };

/**
 * Spawn for the family with the most demand and no live specialist. With
 * `forced` (the demo's review button) one take is enough.
 */
export function planSpawn(members: MemberView[], demand: Map<Family, number>, forced: boolean): SpawnPlan | null {
  const covered = new Set(live(members).filter((m) => !m.isHouse).map((m) => m.settings.family));
  const need = forced ? 1 : SPAWN_DEMAND;
  const best = [...demand.entries()].filter(([f, n]) => f !== 'all' && !covered.has(f) && n >= need).sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const [family, n] = best;
  return {
    kind: 'spawn',
    family,
    settings: { family, margin: DEFAULT_MARGIN[family], maxPot: 10 },
    parent: HOUSE_LABEL,
    reason: `${n} ${n === 1 ? 'take' : 'takes'} on ${family} questions in the last 30 minutes and no specialist for them.`,
  };
}

/**
 * Prune the worst specialist below the keep line. With `forced`, the worst
 * by net among specialists with at least one settled bet (or, if none has
 * any, the one with the fewest bets) stands in, so the demo shows a prune.
 */
export function planPrune(members: MemberView[], forced: boolean, now: number): PrunePlan | null {
  const cands = live(members).filter((m) => !m.isHouse && m.status === 'active');
  const byNet = (a: MemberView, b: MemberView) => (a.net < b.net ? -1 : a.net > b.net ? 1 : a.won + a.lost - (b.won + b.lost));
  const below = cands.filter(belowBar).sort(byNet)[0];
  const pick = below ?? (forced ? ([...cands].filter((m) => m.won + m.lost > 0).sort(byNet)[0] ?? [...cands].sort((a, b) => a.won + a.lost - (b.won + b.lost) || (a.activity ?? 0) - (b.activity ?? 0) || a.spawnedAt - b.spawnedAt)[0]) : undefined);
  if (!pick || (forced && cands.length < 2 && !below)) return null;
  const settled = pick.won + pick.lost;
  const hours = Math.max(1, Math.round((now - pick.spawnedAt) / 3_600_000));
  const reason = below
    ? `Net ${formatUsd(pick.net)} over ${settled} settled bets, below the keep line. Its name is not renewed and its funds go back to the desk agent.`
    : `Weakest specialist at review: net ${formatUsd(pick.net)} over ${settled} settled ${settled === 1 ? 'bet' : 'bets'} in about ${hours} ${hours === 1 ? 'hour' : 'hours'}${settled === 0 && pick.activity !== undefined ? `, ${pick.activity} ${pick.activity === 1 ? 'action' : 'actions'} in the last hour` : ''}. Its name is not renewed and its funds go back to the desk agent.`;
  return { kind: 'prune', label: pick.label, reason };
}

/** Copy the best live specialist with its margin changed by one point (down if it wins, up if it loses). */
export function planCopy(members: MemberView[]): CopyPlan | null {
  const cands = live(members).filter((m) => !m.isHouse && m.status === 'active');
  const best = [...cands].sort((a, b) => (a.net > b.net ? -1 : a.net < b.net ? 1 : b.won + b.lost - (a.won + a.lost)))[0];
  if (!best) return null;
  const delta = best.net >= 0n ? -0.01 : 0.01;
  const margin = Math.max(0.01, Math.round((best.settings.margin + delta) * 1000) / 1000);
  const settings = { ...best.settings, margin };
  return {
    kind: 'copy',
    from: best.label,
    settings,
    reason: `Copy of the best specialist, ${best.label} (net ${formatUsd(best.net)} over ${best.won + best.lost} settled bets), with one setting changed: margin ${Math.round(best.settings.margin * 1000) / 10}% to ${Math.round(margin * 1000) / 10}%.`,
  };
}

/**
 * One review step. Automatic reviews spawn on demand, prune below the bar
 * and then copy the best. The demo's forced review cycles spawn → prune → copy
 * (`step` = how many forced steps ran before), falling through to the next
 * step when one has nothing to do.
 */
export function planReview(members: MemberView[], demand: Map<Family, number>, now: number, forced: false | { step: number }): Plan | null {
  if (!forced) return planSpawn(members, demand, false) ?? planPrune(members, false, now);
  const order: Array<() => Plan | null> = [() => planSpawn(members, demand, true), () => planPrune(members, true, now), () => planCopy(members)];
  for (let i = 0; i < 3; i++) {
    const plan = order[(forced.step + i) % 3]!();
    if (plan) return plan;
  }
  return null;
}

/** The forced-review step to run after `plan`: the one following it in spawn → prune → copy. */
export function nextForcedStep(plan: Plan | null, step: number): number {
  if (!plan) return step + 1;
  return { spawn: 1, prune: 2, copy: 0 }[plan.kind];
}

/** Label stem for a spawn or a copy. */
export function stemFor(plan: SpawnPlan | CopyPlan): string {
  return plan.kind === 'spawn' ? FAMILY_LABEL[plan.family] : plan.from.split('.')[0]!.replace(/-\d+$/, '');
}
