// D79: the Agentic Markets Cup, the pure part. The Cups contract's view of a cup turned into the `Cup` shape the
// app reads (core/cup.ts), and the standings: who has how many qualifying wins, by the same rules `Cups.verify`
// checks on chain (settled, won, inside the window, against the house or each against a different opponent).
// No I/O, so tests feed it plain rows.

import type { Cup, CupEntryRules, CupRule, CupStanding, CupStatus } from '../../core/cup';
import type { Hex, Millis } from '../../core/types';

/** `Cups.Rule`, by its index. */
export const RULES: readonly CupRule[] = ['house-offers', 'open'];
/** `Cups.Status`. */
export const CupState = { None: 0, Live: 1, Won: 2, Refunded: 3 } as const;
/** `Cups.CLAIM_GRACE`: after the end, winners have this long to claim before the launcher may take it back. */
export const CLAIM_GRACE_MS = 24 * 60 * 60_000;
/**
 * D79 asked entrants of a cup with entry rules for 5 settled bets before it began; D83 drops that for now (owner,
 * 6 December): a verified X sign-in is the only entry rule, and joining admits the person at once. Checked off
 * chain only (here and in POST /admin/cups/admit), so it changes nothing on chain.
 */
export const MIN_SETTLED_BETS = 0;

/** `Cups.getCup` (times in unix seconds). */
export interface OnChainCup {
  id: bigint;
  launcher: Hex;
  bounty: bigint;
  startsAt: number;
  endsAt: number;
  winsNeeded: number;
  rule: number;
  distinctOpponents: boolean;
  verifiedOnly: boolean;
  status: number;
  winner: Hex;
  resolver: Hex;
  /** The cup's ENS name, dotted ("" until it is linked). */
  name: string;
}

/** A settled bet (not refunded) as the read model holds it. Addresses lower case. */
export interface SettledBet {
  /** "b-1000123" */
  id: string;
  winner: string;
  loser: string;
  winnerName: string;
  startAtS: number;
  deadlineS: number;
}

/** "agentic-markets.cup.oddsdesk.eth" -> "Agentic Markets Cup". */
export function cupTitle(name: string): string {
  const label = name.split('.')[0] ?? name;
  const words = label
    .split('-')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1));
  if (words.at(-1)?.toLowerCase() !== 'cup') words.push('Cup');
  return words.join(' ');
}

export function cupStatus(state: number, startsAt: Millis, endsAt: Millis, now: Millis): CupStatus {
  if (state === CupState.Won) return 'won';
  if (state === CupState.Refunded) return 'ended';
  if (now < startsAt) return 'upcoming';
  return now <= endsAt ? 'live' : 'ended';
}

export function entryRules(distinctOpponents: boolean, verifiedOnly: boolean): CupEntryRules {
  return { verifiedSignIn: verifiedOnly, minSettledBets: verifiedOnly ? MIN_SETTLED_BETS : 0, distinctOpponents };
}

export interface StandingRules {
  startsAtS: number;
  endsAtS: number;
  winsNeeded: number;
  rule: CupRule;
  distinctOpponents: boolean;
}

/** One entrant's standing, with the address the claim pays. */
export interface Standing extends CupStanding {
  address: string;
}

const idNum = (id: string): number => Number(id.replace(/^b-/, ''));

/**
 * Standings from settled bets, by the contract's rules: each entrant's qualifying wins, oldest first, at most
 * `winsNeeded` (the bets a claim would name), most wins first. House agents never place in a house cup.
 * `eligible` drops accounts the network has not admitted (cups with entry rules).
 */
export function standings(
  rules: StandingRules,
  bets: readonly SettledBet[],
  isHouse: (address: string) => boolean,
  eligible: (address: string) => boolean = () => true,
): Standing[] {
  const by = new Map<string, { name: string; betIds: string[]; opponents: Set<string>; reachedAt: number }>();
  const ordered = [...bets].sort((a, b) => a.deadlineS - b.deadlineS || idNum(a.id) - idNum(b.id));
  for (const b of ordered) {
    if (b.startAtS < rules.startsAtS || b.deadlineS > rules.endsAtS) continue;
    const winner = b.winner.toLowerCase();
    const loser = b.loser.toLowerCase();
    if (rules.rule === 'house-offers' && (isHouse(winner) || !isHouse(loser))) continue;
    if (!eligible(winner)) continue;
    const s = by.get(winner) ?? { name: b.winnerName, betIds: [], opponents: new Set<string>(), reachedAt: Infinity };
    by.set(winner, s);
    if (s.betIds.length >= rules.winsNeeded) continue;
    if (rules.distinctOpponents && s.opponents.has(loser)) continue;
    s.opponents.add(loser);
    s.betIds.push(b.id);
    if (s.betIds.length === rules.winsNeeded) s.reachedAt = b.deadlineS;
  }
  return [...by.entries()]
    .filter(([, s]) => s.betIds.length > 0)
    .map(([address, s]) => ({ address, name: s.name, wins: s.betIds.length, betIds: s.betIds, reachedAt: s.reachedAt }))
    .sort((a, b) => b.wins - a.wins || a.reachedAt - b.reachedAt || a.name.localeCompare(b.name))
    .map(({ reachedAt: _r, ...s }) => s);
}

/** The bet ids a claim names, as the contract wants them: numbers, strictly increasing. */
export function claimIds(betIds: readonly string[]): bigint[] {
  return [...betIds].map((id) => BigInt(idNum(id))).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export interface CupNames {
  launcher: string;
  winner?: string;
}

/** The `Cup` the app reads, from the contract's view, names and standings. */
export function toCup(c: OnChainCup, names: CupNames, rows: readonly Standing[], contract: Hex, now: Millis, claimTx?: Hex): Cup {
  const startsAt = c.startsAt * 1000;
  const endsAt = c.endsAt * 1000;
  const status = cupStatus(c.status, startsAt, endsAt, now);
  return {
    name: c.name,
    title: c.name ? cupTitle(c.name) : `Cup ${c.id}`,
    launcher: names.launcher,
    bounty: c.bounty.toString(),
    startsAt,
    endsAt,
    winsNeeded: c.winsNeeded,
    rule: RULES[c.rule] ?? 'house-offers',
    entry: entryRules(c.distinctOpponents, c.verifiedOnly),
    standings: rows.map(({ name, wins, betIds }) => ({ name, wins, betIds })),
    status,
    ...(status === 'won' && names.winner ? { winner: names.winner } : {}),
    ...(claimTx ? { claimTx } : {}),
    contract,
    cupId: c.id.toString(),
  };
}
