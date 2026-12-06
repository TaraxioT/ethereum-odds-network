// Shared chain helpers: deployed addresses and the exact encodings OddsBook's sources expect.
// Encodings match contracts/src/sources/* (see docs/plans/02-contracts.md and PR #3).
import { encodeAbiParameters, parseUnits, type Hex } from 'viem';
import { deployment } from './deployment';
import { feedByLabel } from './feeds';

export { NETWORK, IS_MAINNET, BOOK_VERSION, CONTRACTS_DEPLOYED, CHAIN_LABEL, viemChain } from './deployment';

/**
 * D84: the record hook that writes both sides' records and the Titles whose hook can be handed over. Until
 * deployments/sepolia.json has them (takerRecords.*), everything below points at the contracts in service.
 */
type TakerRecords = {
  ensRecordHook: string | null;
  titles: string | null;
  titleRegistry: string | null;
  titleResolver: string | null;
  hallRegistry: string | null;
  hallResolver: string | null;
  block: number | null;
};
const taker = ((deployment as { takerRecords?: TakerRecords }).takerRecords ?? null) as TakerRecords | null;
const takerLive = !!(taker?.ensRecordHook && taker.titles && taker.titleRegistry && taker.titleResolver && taker.hallRegistry && taker.hallResolver);

/** This build's chain: Sepolia or Ethereum mainnet (core/deployment.ts picks the deployment file). */
export const CHAIN = {
  chainId: deployment.chainId,
  deployBlock: BigInt((deployment as { deployBlock?: number }).deployBlock ?? 0),
  /** Block of the v2 contracts (OddsBook v2, hook v2, Titles). */
  contractsBlock: BigInt((deployment as { contractsBlock?: number }).contractsBlock ?? 0),
  oddsBook: deployment.contracts.oddsBook as Hex,
  headToHeadSource: deployment.contracts.headToHeadSource as Hex,
  atTimeSource: deployment.contracts.atTimeSource as Hex,
  touchSource: deployment.contracts.touchSource as Hex,
  /** The record hook the book reports to (D84: the one that writes both sides, once deployed). */
  ensRecordHook: (takerLive ? taker!.ensRecordHook : deployment.contracts.ensRecordHook) as Hex,
  titles: (takerLive ? taker!.titles : deployment.contracts.titles) as Hex,
  /** D84: the hook and Titles they replaced (null before the switch). Still indexed; the old hook still names people for Cups. */
  previousHook: (takerLive ? deployment.contracts.ensRecordHook : null) as Hex | null,
  previousTitles: (takerLive ? deployment.contracts.titles : null) as Hex | null,
  /** D84: block the new hook was deployed at (the indexer reads the new contracts from there once). */
  takerRecordsBlock: BigInt((takerLive ? taker!.block : null) ?? 0),
  /** First offer and bet id on OddsBook v2; lower ids live on the legacy book. */
  firstId: BigInt(deployment.firstId),
  /** OddsBook v1 and its plug-ins: bets open there still settle there (D40, D53). */
  legacy: {
    oddsBook: deployment.legacy.oddsBook as Hex,
    headToHeadSource: deployment.legacy.headToHeadSource as Hex,
    atTimeSource: deployment.legacy.atTimeSource as Hex,
    touchSource: deployment.legacy.touchSource as Hex,
    ensRecordHook: deployment.legacy.ensRecordHook as Hex,
  },
  titleParent: deployment.titles.title.name,
  titleRegistry: (takerLive ? taker!.titleRegistry : deployment.titles.title.registry) as Hex,
  titleResolver: (takerLive ? taker!.titleResolver : deployment.titles.title.resolver) as Hex,
  hallParent: deployment.titles.hall.name,
  hallRegistry: (takerLive ? taker!.hallRegistry : deployment.titles.hall.registry) as Hex,
  hallResolver: (takerLive ? taker!.hallResolver : deployment.titles.hall.resolver) as Hex,
  /** D79: the Cups contract, or null until it is deployed (the cup routes then serve no cups). */
  cups: ((deployment.cups as { contract: string | null }).contract ?? null) as Hex | null,
  /** Block Cups was deployed at (the indexer reads its logs from there). */
  cupsBlock: BigInt((deployment.cups as { block: number | null }).block ?? 0),
  /** Every cup is a name under this one: "agentic-markets.cup.oddsdesk.eth". */
  cupParent: deployment.cups.name,
  usdc: deployment.tokens.usdc as Hex,
  pyth: deployment.pyth as Hex,
  universalResolver: deployment.ens.universalResolver as Hex,
  ensParent: deployment.ensParent.name,
  userRegistry: deployment.ensParent.registry as Hex,
  /** Retired by D62: the old people's-agent namespace (agent.<parent> is now the desk agent; people's agents are agent.<person>.<parent>). */
  agentNamespace: deployment.agentNamespace.name,
  agentRegistry: deployment.agentNamespace.registry as Hex,
  verifiableFactory: deployment.ens.verifiableFactory as Hex,
  permissionedResolverImpl: deployment.ens.permissionedResolverImpl as Hex,
  userRegistryImpl: deployment.ens.userRegistryImpl as Hex,
} as const;

/**
 * A Durable Object instance name for state tied to the ENS parent (event log, fleet, names, tokens, keeper).
 * Moving to a new parent (D60) starts these from clean state; wallets (`wallet:<label>`) keep their names.
 */
export const stateName = (base: string): string => `${base}@${deployment.ensParent.name}`;

/** The book that holds an offer or bet id: v2 from `firstId` up, the legacy book below it. */
export function bookFor(id: bigint | number | string): Hex {
  return BigInt(id) >= CHAIN.firstId ? CHAIN.oddsBook : CHAIN.legacy.oddsBook;
}

const isZeroAddr = (a: string) => /^0x0{40}$/i.test(a);

/** Both books, newest first (for reading logs and claimable balances). Mainnet has no legacy book. */
export const BOOKS: readonly Hex[] = [CHAIN.oddsBook, CHAIN.legacy.oddsBook].filter((b) => !isZeroAddr(b));

const eqAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Which settlement source an address is, on either book. */
export function sourceKind(source: string): 'headToHead' | 'atTime' | 'touch' | null {
  for (const s of [CHAIN, CHAIN.legacy]) {
    if (eqAddr(source, s.headToHeadSource)) return 'headToHead';
    if (eqAddr(source, s.atTimeSource)) return 'atTime';
    if (eqAddr(source, s.touchSource)) return 'touch';
  }
  return null;
}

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
