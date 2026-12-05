// Shared chain helpers: deployed addresses and the exact encodings OddsBook's sources expect.
// Encodings match contracts/src/sources/* (see docs/plans/02-contracts.md and PR #3).
import { encodeAbiParameters, parseUnits, type Hex } from 'viem';
import deployment from '../deployments/sepolia.json';
import { feedByLabel } from './feeds';

export const SEPOLIA = {
  chainId: deployment.chainId,
  deployBlock: BigInt((deployment as { deployBlock?: number }).deployBlock ?? 0),
  oddsBook: deployment.contracts.oddsBook as Hex,
  headToHeadSource: deployment.contracts.headToHeadSource as Hex,
  atTimeSource: deployment.contracts.atTimeSource as Hex,
  touchSource: deployment.contracts.touchSource as Hex,
  ensRecordHook: deployment.contracts.ensRecordHook as Hex,
  usdc: deployment.tokens.usdc as Hex,
  pyth: deployment.pyth as Hex,
  universalResolver: deployment.ens.universalResolver as Hex,
  ensParent: deployment.ensParent.name,
  userRegistry: deployment.ensParent.registry as Hex,
  verifiableFactory: deployment.ens.verifiableFactory as Hex,
  permissionedResolverImpl: deployment.ens.permissionedResolverImpl as Hex,
  /** Cold key: owns the book and the record hook, keeps text-admin on issued resolvers. */
  deployer: deployment.v2.deployer as Hex,
  /** Hot key (Worker secret): names, gas drips, keeper; the hook's `linker`. */
  relayer: deployment.v2.relayer as Hex,
  /** Sources accept an empty proof (refund / touch No) only after deadline + this (seconds). */
  noDataDelay: deployment.v2.noDataDelay,
  /** Data window: an update counts for second T only if published in [T, T + grace]. */
  grace: deployment.v2.grace,
  /** Smallest take in micro-USDC (a whole remainder may be smaller); offers need this on each side. */
  minTake: BigInt(deployment.v2.minTake),
} as const;

/** Settlement outcome as returned by sources and emitted in BetSettled. */
export const Outcome = { Pending: 0, Yes: 1, No: 2, Refund: 3 } as const;
export const AtTimeKind = { Above: 0, Below: 1, Between: 2, UpPct: 3, DownPct: 4 } as const;
export const TouchKind = { TouchAbove: 0, TouchBelow: 1, MoveEitherPct: 2 } as const;

function feedId(label: string): Hex {
  const f = feedByLabel(label);
  if (!f) throw new Error(`unknown feed ${label}`);
  return f.id;
}

/** USD price as a decimal string ("1378.25") → 18-decimal fixed point, as the sources compare. */
export const price18 = (usd: string | number): bigint => parseUnits(String(usd), 18);

export const encodeHeadToHead = (a: string, b: string): Hex =>
  encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [feedId(a), feedId(b)]);

/** a/b are 18-dp prices for Above/Below/Between, basis points for UpPct/DownPct. */
export const encodeAtTime = (feed: string, kind: number, a: bigint, b = 0n): Hex =>
  encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'uint8' }, { type: 'int256' }, { type: 'int256' }],
    [feedId(feed), kind, a, b],
  );

/** x is an 18-dp price for TouchAbove/TouchBelow, basis points for MoveEitherPct. */
export const encodeTouch = (feed: string, kind: number, x: bigint): Hex =>
  encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint8' }, { type: 'int256' }], [feedId(feed), kind, x]);

/** Every proof is abi.encode(bytes[] startUpdate, bytes[] endUpdate); empty arrays when unused. */
export const encodeProof = (startUpdate: Hex[] = [], endUpdate: Hex[] = []): Hex =>
  encodeAbiParameters([{ type: 'bytes[]' }, { type: 'bytes[]' }], [startUpdate, endUpdate]);

/** ENS DNS wire format: each label prefixed by its length, ending in a zero byte. */
export function dnsEncode(name: string): Hex {
  const bytes: number[] = [];
  for (const label of name.split('.')) {
    const enc = new TextEncoder().encode(label);
    bytes.push(enc.length, ...enc);
  }
  bytes.push(0);
  return `0x${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** HD index ranges for keys derived from AGENT_MNEMONIC (decision D41). */
export const KEY_INDEX = {
  house: 0,
  specialist: (n: number) => n, // 1..99
  testUser: (n: number) => 1000 + n,
  userAgent: (n: number) => 100000 + n,
} as const;
