// D79 in DATA=live: the cups as the Cups contract holds them, with standings computed from the settled bets
// in the read model (the EventLog's chain index) by the same rules `Cups.verify` checks on chain. Names come
// from the record hook's `nameOf` (the name each account's record is written to), and the bounty's claim
// transaction from the indexed `cup.won` event.

import { cupsAbi, ensRecordHookAbi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import type { Cup } from '../../core/cup';
import type { Hex } from '../../core/types';
import { LIVE_LOG_NAME } from '../durable/event-log';
import { publicClient } from '../live/clients';
import { dnsDecode, shortAddress } from '../live/decode';
import { CupState, RULES, standings, toCup, type OnChainCup, type SettledBet, type Standing } from './model';

const ZERO = /^0x0{40}$/i;

interface RawCup {
  launcher: Hex;
  bounty: bigint;
  startsAt: bigint;
  endsAt: bigint;
  winsNeeded: number;
  rule: number;
  distinctOpponents: boolean;
  verifiedOnly: boolean;
  status: number;
  winner: Hex;
  resolver: Hex;
  dnsName: Hex;
}

/** Every cup in the contract (one multicall). Empty while Cups is not deployed. */
export async function cupsOnChain(env: Env): Promise<OnChainCup[]> {
  const cups = SEPOLIA.cups;
  if (!cups) return [];
  const pc = publicClient(env);
  const count = Number(await pc.readContract({ address: cups, abi: cupsAbi, functionName: 'cupCount' }));
  if (count === 0) return [];
  const rows = (await pc.multicall({
    allowFailure: false,
    contracts: Array.from({ length: count }, (_, i) => ({ address: cups, abi: cupsAbi, functionName: 'getCup', args: [BigInt(i + 1)] }) as const),
  })) as unknown as RawCup[];
  return rows.map((c, i) => ({
    id: BigInt(i + 1),
    launcher: c.launcher,
    bounty: c.bounty,
    startsAt: Number(c.startsAt),
    endsAt: Number(c.endsAt),
    winsNeeded: Number(c.winsNeeded),
    rule: Number(c.rule),
    distinctOpponents: c.distinctOpponents,
    verifiedOnly: c.verifiedOnly,
    status: Number(c.status),
    winner: c.winner,
    resolver: c.resolver,
    name: c.dnsName && c.dnsName !== '0x' ? dnsDecode(c.dnsName) : '',
  }));
}

/** The settled bets in [fromS, toS] from the live read model. */
async function settledBets(env: Env, fromS: number, toS: number): Promise<SettledBet[]> {
  const r = await env.EVENT_LOG.getByName(LIVE_LOG_NAME).liveCupBets(fromS, toS);
  if (!r.ok) throw new Error(`cup bets: ${r.error}`);
  return r.value;
}

/** Each cup with its standings: one read of the contract, one of the read model, and one multicall of flags and names. */
export async function readCups(env: Env, now = Date.now()): Promise<Array<{ cup: Cup; chain: OnChainCup; standings: Standing[] }>> {
  const cups = SEPOLIA.cups;
  const chain = await cupsOnChain(env);
  if (!cups || chain.length === 0) return [];
  const pc = publicClient(env);
  const fromS = Math.min(...chain.map((c) => c.startsAt));
  const toS = Math.max(...chain.map((c) => c.endsAt));
  const [bets, claims] = await Promise.all([
    settledBets(env, fromS, toS),
    env.EVENT_LOG.getByName(LIVE_LOG_NAME)
      .liveCupClaims()
      .then((r) => (r.ok ? r.value : {})),
  ]);

  // House flags for every account in a window, admissions for winners of cups with entry rules, and names.
  const accounts = [...new Set(bets.flatMap((b) => [b.winner, b.loser]))];
  const admissions = chain.flatMap((c) => (c.verifiedOnly ? [...new Set(bets.map((b) => b.winner))].map((a) => ({ cupId: c.id, a })) : []));
  const people = [...new Set(chain.flatMap((c) => [c.launcher, c.winner]).filter((a) => !ZERO.test(a)))];
  const flags = await pc.multicall({
    allowFailure: false,
    contracts: [
      ...accounts.map((a) => ({ address: cups, abi: cupsAbi, functionName: 'isHouse', args: [a as Hex] }) as const),
      ...admissions.map(({ cupId, a }) => ({ address: cups, abi: cupsAbi, functionName: 'admitted', args: [cupId, a as Hex] }) as const),
      ...people.map((a) => ({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'nameOf', args: [a] }) as const),
    ],
  });
  const house = new Set(accounts.filter((_, i) => flags[i] === true));
  const admitted = new Set(admissions.filter((_, i) => flags[accounts.length + i] === true).map(({ cupId, a }) => `${cupId}:${a}`));
  const nameOf = new Map(people.map((a, i) => [a.toLowerCase(), (flags[accounts.length + admissions.length + i] as string) || shortAddress(a)]));

  return chain.map((c) => {
    const rows = standings(
      { startsAtS: c.startsAt, endsAtS: c.endsAt, winsNeeded: c.winsNeeded, rule: RULES[c.rule] ?? 'house-offers', distinctOpponents: c.distinctOpponents },
      bets,
      (a) => house.has(a),
      c.verifiedOnly ? (a) => admitted.has(`${c.id}:${a}`) : undefined,
    );
    const names = { launcher: nameOf.get(c.launcher.toLowerCase()) ?? shortAddress(c.launcher), ...(c.status === CupState.Won ? { winner: nameOf.get(c.winner.toLowerCase()) ?? shortAddress(c.winner) } : {}) };
    return { cup: toCup(c, names, rows, cups, now, c.name ? claims[c.name] : undefined), chain: c, standings: rows };
  });
}

/** The ENS name of a cup in DNS wire format (what `Cups.linkName` stores). */
export const cupDns = (name: string): Hex => dnsEncode(name);
