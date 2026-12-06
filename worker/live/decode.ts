// Decoding chain data for the live read model (DATA=live): OddsBook and
// EnsRecordHook logs, and each source's `params` bytes into the OfferParams
// shape the UI uses. Pure: no I/O, so tests can feed it hand-built logs.

import { decodeAbiParameters, decodeEventLog, type Hex } from 'viem';
import { cupsAbi, ensRecordHookAbi, oddsBookAbi, titlesAbi } from '../../core/abi';
import { AtTimeKind, SEPOLIA, sourceKind, TouchKind } from '../../core/chain';
import { FEEDS } from '../../core/feeds';
import type { OfferParams } from '../../core/types';

/** A raw log as eth_getLogs returns it (viem's Log, narrowed to what we use). */
export interface RawLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
}

/** The chain events the indexer understands, with their arguments. */
export type ChainEvent =
  | { name: 'OfferPosted'; args: { offerId: bigint; offerer: Hex; source: Hex; params: Hex; offererStake: bigint; takerStake: bigint; expiresAt: bigint; deadline: bigint; duration: bigint; challengeTo: Hex } }
  | { name: 'OfferCancelled'; args: { offerId: bigint; refund: bigint } }
  | { name: 'OfferExpired'; args: { offerId: bigint; refund: bigint } }
  | { name: 'OfferTaken'; args: { offerId: bigint; betId: bigint; taker: Hex; offererStake: bigint; takerStake: bigint; startAt: bigint; deadline: bigint; sideCloseAt: bigint } }
  | { name: 'SideBet'; args: { betId: bigint; bettor: Hex; onYes: boolean; amount: bigint } }
  | { name: 'BetSettled'; args: { betId: bigint; outcome: number; winner: Hex; payout: bigint; fee: bigint } }
  | { name: 'BetRefunded'; args: { betId: bigint } }
  | { name: 'PayoutClaimable'; args: { account: Hex; amount: bigint } }
  | { name: 'RecordWritten'; args: { betId: bigint; account: Hex } }
  | { name: 'RecordWriteFailed'; args: { betId: bigint; account: Hex } }
  | { name: 'Linked'; args: { account: Hex; resolver: Hex; dnsName: Hex } }
  | { name: 'Unlinked'; args: { account: Hex } }
  | { name: 'RecordUpdated'; args: { account: Hex; text: string; written: boolean } }
  | { name: 'OfferTerms'; args: { offerId: bigint; challengeTo: Hex; exclusiveUntil: bigint; title: Hex } }
  | { name: 'MarkWritten'; args: { betId: bigint; loser: Hex; winner: Hex; by: string; written: boolean } }
  | { name: 'TitleCreated'; args: { id: Hex; label: string; topic: string; source: Hex; feedId: Hex; lease: bigint } }
  | { name: 'TitleWon'; args: { id: Hex; betId: bigint; holder: Hex; from: Hex; expiry: bigint } }
  | { name: 'TitleDefended'; args: { id: Hex; betId: bigint; holder: Hex; defences: number; expiry: bigint } }
  | { name: 'TitleLapsed'; args: { id: Hex; holder: Hex; defences: number; expiredAt: bigint } }
  | { name: 'ChampionCrowned'; args: { id: Hex; hallLabel: string; holder: Hex; defences: number; citation: string } }
  | {
      name: 'CupLaunched';
      args: { cupId: bigint; launcher: Hex; bounty: bigint; rule: number; winsNeeded: number; distinctOpponents: boolean; verifiedOnly: boolean; startsAt: bigint; endsAt: bigint };
    }
  | { name: 'CupNamed'; args: { cupId: bigint; resolver: Hex; dnsName: Hex } }
  | { name: 'CupWon'; args: { cupId: bigint; winner: Hex; bounty: bigint; betIds: readonly bigint[] } }
  | { name: 'CupRefunded'; args: { cupId: bigint; launcher: Hex; bounty: bigint } };

export type ChainEventName = ChainEvent['name'];

export type DecodedLog = ChainEvent & {
  /** `txHash:logIndex`, the idempotency key. */
  key: string;
  txHash: Hex;
  logIndex: number;
  block: bigint;
};

const BOOK_EVENTS = new Set<string>(['OfferPosted', 'OfferCancelled', 'OfferExpired', 'OfferTaken', 'SideBet', 'BetSettled', 'BetRefunded', 'PayoutClaimable', 'RecordWritten', 'RecordWriteFailed', 'OfferTerms']);
const HOOK_EVENTS = new Set<string>(['Linked', 'Unlinked', 'RecordUpdated', 'MarkWritten']);
const TITLE_EVENTS = new Set<string>(['TitleCreated', 'TitleWon', 'TitleDefended', 'TitleLapsed', 'ChampionCrowned']);
const CUP_EVENTS = new Set<string>(['CupLaunched', 'CupNamed', 'CupWon', 'CupRefunded']);

/**
 * Every contract the indexer reads: both books, every record hook (D84: the one writing both sides, and the one it
 * replaced), both Titles contracts, and Cups once it is deployed.
 */
export const INDEXED_ADDRESSES: readonly Hex[] = [
  SEPOLIA.oddsBook,
  SEPOLIA.legacy.oddsBook,
  SEPOLIA.ensRecordHook,
  ...(SEPOLIA.previousHook ? [SEPOLIA.previousHook] : []),
  SEPOLIA.legacy.ensRecordHook,
  SEPOLIA.titles,
  ...(SEPOLIA.previousTitles ? [SEPOLIA.previousTitles] : []),
  ...(SEPOLIA.cups ? [SEPOLIA.cups] : []),
];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Decode one log from either OddsBook, either EnsRecordHook, or Titles, or null if it is something we don't
 * index. Book and hook ids never collide across versions (OddsBook v2 starts at `SEPOLIA.firstId`).
 */
export function decodeLog(
  log: RawLog,
  book: Hex = SEPOLIA.oddsBook,
  hook: Hex = SEPOLIA.ensRecordHook,
  titles: Hex = SEPOLIA.titles,
  cups: Hex | null = SEPOLIA.cups,
): DecodedLog | null {
  const isBook = same(log.address, book) || same(log.address, SEPOLIA.legacy.oddsBook);
  const isHook = same(log.address, hook) || same(log.address, SEPOLIA.legacy.ensRecordHook) || (!!SEPOLIA.previousHook && same(log.address, SEPOLIA.previousHook));
  const isTitles = same(log.address, titles) || (!!SEPOLIA.previousTitles && same(log.address, SEPOLIA.previousTitles));
  const isCups = cups !== null && same(log.address, cups);
  if (!isBook && !isHook && !isTitles && !isCups) return null;
  try {
    const d = decodeEventLog({
      abi: isBook ? oddsBookAbi : isHook ? ensRecordHookAbi : isTitles ? titlesAbi : cupsAbi,
      topics: log.topics as [Hex, ...Hex[]],
      data: log.data,
    }) as unknown as { eventName: string; args: Record<string, unknown> };
    if (!(isBook ? BOOK_EVENTS : isHook ? HOOK_EVENTS : isTitles ? TITLE_EVENTS : CUP_EVENTS).has(d.eventName)) return null;
    return {
      name: d.eventName,
      args: d.args,
      key: `${log.transactionHash.toLowerCase()}:${log.logIndex}`,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
      block: log.blockNumber,
    } as DecodedLog;
  } catch {
    return null;
  }
}

/** DNS wire format ("\x05probe\x08oddsdesk\x03eth\x00") back to "probe.oddsdesk.eth". */
export function dnsDecode(wire: Hex): string {
  const hex = wire.slice(2);
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const labels: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const len = bytes[i]!;
    if (len === 0) break;
    labels.push(new TextDecoder().decode(bytes.slice(i + 1, i + 1 + len)));
    i += 1 + len;
  }
  return labels.join('.');
}

/** Feed symbol for a Pyth price id, or null if it isn't one of ours. */
export function symbolOf(id: Hex): string | null {
  return FEEDS.find((f) => same(f.id, id))?.symbol ?? null;
}

const E16 = 10n ** 16n;
/** 18-dp fixed-point USD to whole cents (rounded half up). */
export function cents18(x: bigint): number {
  const neg = x < 0n;
  const abs = neg ? -x : x;
  const c = Number((abs + E16 / 2n) / E16);
  return neg ? -c : c;
}

/**
 * A source's params bytes as OfferParams. Null for an unknown source, an
 * unknown feed or bytes that don't decode. Source kinds map to templates as in
 * docs/plans/02-contracts.md: Above/Below -> above-below, Between -> range,
 * UpPct -> relative moonshot, TouchAbove/Below -> touch, MoveEitherPct -> big move.
 * DownPct has no template of its own; it shows as a relative moonshot with a
 * negative move.
 */
export function decodeParams(source: Hex, params: Hex): OfferParams | null {
  try {
    if (sourceKind(source) === 'headToHead') {
      const [a, b] = decodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], params);
      const sa = symbolOf(a);
      const sb = symbolOf(b);
      return sa && sb ? { template: 'head-to-head', a: sa, b: sb } : null;
    }
    if (sourceKind(source) === 'atTime') {
      const [feed, kind, a, b] = decodeAbiParameters([{ type: 'bytes32' }, { type: 'uint8' }, { type: 'int256' }, { type: 'int256' }], params);
      const s = symbolOf(feed);
      if (!s) return null;
      switch (kind) {
        case AtTimeKind.Above:
          return { template: 'above-below', feed: s, lineCents: cents18(a), side: 'above' };
        case AtTimeKind.Below:
          return { template: 'above-below', feed: s, lineCents: cents18(a), side: 'below' };
        case AtTimeKind.Between:
          return { template: 'range', feed: s, lowCents: cents18(a), highCents: cents18(b) };
        case AtTimeKind.UpPct:
          return { template: 'moonshot', feed: s, lineCents: 0, moveBps: Number(a) };
        case AtTimeKind.DownPct:
          return { template: 'moonshot', feed: s, lineCents: 0, moveBps: -Number(a) };
        default:
          return null;
      }
    }
    if (sourceKind(source) === 'touch') {
      const [feed, kind, x] = decodeAbiParameters([{ type: 'bytes32' }, { type: 'uint8' }, { type: 'int256' }], params);
      const s = symbolOf(feed);
      if (!s) return null;
      switch (kind) {
        case TouchKind.TouchAbove:
          return { template: 'touch', feed: s, lineCents: cents18(x), direction: 'up' };
        case TouchKind.TouchBelow:
          return { template: 'touch', feed: s, lineCents: cents18(x), direction: 'down' };
        case TouchKind.MoveEitherPct:
          return { template: 'big-move', feed: s, moveBps: Number(x) };
        default:
          return null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** Parse an `odds-record` text (one parser for the Worker and the web app: core/odds-record.ts). */
export { parseOddsRecord } from '../../core/odds-record';

/** "0xB2b6…C30E": how an account without a name is shown. */
export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}
