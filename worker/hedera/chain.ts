// Hedera testnet plumbing for the server's two Hedera agents (plan 07): contract calls through the JSON-RPC
// relay, Chainlink rounds, and the HCS topic as the mirror node serves it. The topic is the agents' only
// shared memory: each agent rebuilds the state from it with `replay`. Never logs keys.
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  type Abi,
  type Hash,
  type Hex,
  type PrivateKeyAccount,
  type TransactionReceipt,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { chainlinkAtTimeSourceAbi, oddsBookAbi } from '../../core/abi';
import {
  ASSETS,
  HEDERA,
  decodeTopicMessages,
  feedOf,
  levelUsd,
  replay,
  topicMessagesUrl,
  type Asset,
  type HederaState,
  type KindName,
  type LogEntry,
  type LogMsg,
  type MirrorMessage,
} from '../../core/hedera';
import { pricingSigma, probAbove } from '../agents/pricing';
import { publish, type Writer } from './hcs';

export const now = () => Math.floor(Date.now() / 1000);

/** The first line of an error, short enough to log. */
export const short = (e: unknown) => ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? String(e)).split('\n')[0]!.slice(0, 160);

export const ZERO = '0x0000000000000000000000000000000000000000' as const;

const transport = http(HEDERA.rpc, { retryCount: 3, retryDelay: 1500, timeout: 20_000 });
export const pub = createPublicClient({ chain: hederaTestnet, transport });

// ---- the two agents ---------------------------------------------------------------------------

export type AgentRole = 'quoter' | 'aiAgent';

/** One agent as the server runs it: its EVM account (contract calls) and its Hedera account (topic messages). */
export interface Actor {
  role: AgentRole;
  account: PrivateKeyAccount;
  writer: Writer;
  log: (line: string) => void;
}

/** Same key on both sides: a Hedera ECDSA account's key is also the key of its EVM address. */
export function makeActor(role: AgentRole, key: string, log: (line: string) => void): Actor {
  const hex = (key.startsWith('0x') ? key : `0x${key}`) as Hex;
  const account = privateKeyToAccount(hex);
  const want = HEDERA.agents[role];
  if (account.address.toLowerCase() !== want.address.toLowerCase()) throw new Error(`the key set for ${role} is not the key of ${want.address}`);
  return { role, account, writer: { accountId: want.accountId, key: hex }, log };
}

export const say = (a: Actor, msg: LogMsg) => publish(a.writer, msg);

// ---- transactions -----------------------------------------------------------------------------

/** Hedera bills at least 80% of the gas limit, so the estimate gets a small margin and no more. */
const withMargin = (gas: bigint) => (gas * 115n) / 100n;

export async function send(
  a: Actor,
  tx: { to: Hex; abi: Abi | readonly unknown[]; functionName: string; args: readonly unknown[] },
): Promise<TransactionReceipt> {
  const gasPrice = await pub.getGasPrice();
  const gas = withMargin(await pub.estimateContractGas({ ...tx, address: tx.to, account: a.account.address } as never));
  const wallet = createWalletClient({ account: a.account, chain: hederaTestnet, transport });
  const hash: Hash = await wallet.writeContract({ ...tx, address: tx.to, gas, gasPrice, type: 'legacy' } as never);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 90_000, pollingInterval: 2_000 });
  if (r.status !== 'success') throw new Error(`the contract rejected ${tx.functionName} (transaction ${hash.slice(0, 12)}…)`);
  return r;
}

export const book = { to: HEDERA.oddsBook, abi: oddsBookAbi } as const;

export const usdBalance = async (address: Hex): Promise<number> =>
  Number(await pub.readContract({ address: HEDERA.testUsd, abi: erc20Abi, functionName: 'balanceOf', args: [address] }));
export const hbarBalance = async (address: Hex): Promise<number> => Number(await pub.getBalance({ address })) / 1e18;

export const getOffer = (offer: number) => pub.readContract({ address: HEDERA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [BigInt(offer)] });
export const getBet = (bet: number) => pub.readContract({ address: HEDERA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [BigInt(bet)] });

// ---- Chainlink --------------------------------------------------------------------------------

const feedAbi = [
  {
    type: 'function',
    name: 'latestRoundData',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }],
  },
  {
    type: 'function',
    name: 'getRoundData',
    stateMutability: 'view',
    inputs: [{ type: 'uint80' }],
    outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }],
  },
] as const;

/** One Chainlink update: its id, the price in dollars, and when it was published (unix seconds). */
export interface Round {
  id: bigint;
  price: number;
  at: number;
}
const rounds = new Map<string, Round>(); // a published round never changes, so it is read once

export async function latestRound(asset: Asset): Promise<Round> {
  const [id, answer, , updatedAt] = await pub.readContract({ address: feedOf(asset), abi: feedAbi, functionName: 'latestRoundData' });
  const r = { id, price: Number(answer) / 1e8, at: Number(updatedAt) };
  rounds.set(`${asset}:${id}`, r);
  return r;
}

async function roundById(asset: Asset, id: bigint): Promise<Round | null> {
  const hit = rounds.get(`${asset}:${id}`);
  if (hit) return hit;
  try {
    const [, answer, , updatedAt] = await pub.readContract({ address: feedOf(asset), abi: feedAbi, functionName: 'getRoundData', args: [id] });
    if (updatedAt === 0n) return null;
    const r = { id, price: Number(answer) / 1e8, at: Number(updatedAt) };
    rounds.set(`${asset}:${id}`, r);
    return r;
  } catch {
    return null;
  }
}

/** The last `n` Chainlink updates for an asset, oldest first. */
export async function history(asset: Asset, n = 24): Promise<Round[]> {
  const latest = await latestRound(asset);
  const out: Round[] = [latest];
  for (let i = 1; i < n; i += 6) {
    const ids = Array.from({ length: Math.min(6, n - i) }, (_, k) => latest.id - BigInt(i + k)).filter((id) => (id & 0xffffffffffffffffn) >= 1n);
    const got = await Promise.all(ids.map((id) => roundById(asset, id)));
    out.push(...got.filter((r): r is Round => r !== null));
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

export const allHistory = async (n = 24) => Object.fromEntries(await Promise.all(ASSETS.map(async (a) => [a, await history(a, n)]))) as Record<Asset, Round[]>;

/** The price the contract settled on: the Chainlink price in force at `t`. */
export async function priceInForce(asset: Asset, t: number): Promise<number | null> {
  const [found, wad] = await pub.readContract({
    address: HEDERA.source,
    abi: chainlinkAtTimeSourceAbi,
    functionName: 'priceInForce',
    args: [feedOf(asset), BigInt(t), 0n],
  });
  return found && wad > 0n ? levelUsd(wad) : null;
}

/**
 * The formula's chance that "asset above/below line at deadline" comes true: the price is treated as a
 * random walk from the latest Chainlink price, with its size of move measured from recent updates.
 * It has no view on direction and reads no news. The quoter prices with this; the AI agent's
 * guardrails use it as a sanity check.
 */
export function formulaChance(asset: Asset, kind: KindName, line: number, deadline: number, hist: Round[], t = now()): number {
  const { sigma } = pricingSigma(`${asset}/USD`, hist.map((r) => ({ t: r.at * 1000, price: r.price })));
  const above = probAbove(hist.at(-1)!.price, line, sigma, Math.max(1, deadline - t));
  return kind === 'above' ? above : 1 - above;
}

// ---- the topic --------------------------------------------------------------------------------

/** Where the raw mirror messages are kept between restarts, so a cold start doesn't re-read the whole topic. */
export interface TopicStore {
  load(): MirrorMessage[];
  save(fresh: MirrorMessage[]): void;
}

/** Everything on the topic so far; each `read` fetches only the messages after the last one it has. */
export class TopicReader {
  private raw: MirrorMessage[];
  private inflight: Promise<{ entries: LogEntry[]; state: HederaState }> | null = null;

  constructor(private store?: TopicStore) {
    this.raw = store?.load() ?? [];
  }

  read(): Promise<{ entries: LogEntry[]; state: HederaState }> {
    return (this.inflight ??= this.fetchNew().finally(() => (this.inflight = null)));
  }

  private async fetchNew() {
    if (!HEDERA.topic) return { entries: [], state: replay([]) };
    let last = this.raw.at(-1)?.sequence_number ?? 0;
    let url: string | null = topicMessagesUrl(last);
    const fresh: MirrorMessage[] = [];
    for (let pages = 0; url && pages < 40; pages++) {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`mirror node ${r.status}`);
      const page = (await r.json()) as { messages: MirrorMessage[]; links?: { next?: string | null } };
      for (const m of page.messages) {
        if (m.sequence_number <= last) continue;
        fresh.push(m);
        last = m.sequence_number;
      }
      url = page.links?.next ? new URL(page.links.next, HEDERA.mirror).toString() : null;
    }
    if (fresh.length) {
      this.raw.push(...fresh);
      this.store?.save(fresh);
    }
    const entries = decodeTopicMessages(this.raw);
    return { entries, state: replay(entries) };
  }
}

// ---- shared by both agents --------------------------------------------------------------------

/** How late Hedera's scheduled settle call may be before an agent settles the bet itself (D90). */
export const SCHEDULE_LATE = 120;

/**
 * Settle every bet whose deadline passed more than `wait` seconds ago, and write the result to the topic.
 * Anyone may settle: the contract reads the Chainlink price itself, so the proof is empty.
 * A bet with a scheduled settle call (D90) is left to Hedera: it is only read until the call has run, and
 * settled here only if the call is SCHEDULE_LATE seconds late.
 */
export async function settleDue(a: Actor, state: HederaState, settledHere: Set<number>, wait = 8) {
  for (const b of state.bets.values()) {
    if (b.outcome || settledHere.has(b.bet) || b.deadline + wait >= now()) continue;
    const scheduled = b.settlesAt;
    if (scheduled !== undefined && now() < scheduled + 3) continue;
    try {
      let onchain = await getBet(b.bet);
      let tx = '';
      if (onchain.status === 1) {
        if (scheduled !== undefined && now() < scheduled + SCHEDULE_LATE) continue;
        tx = (await send(a, { ...book, functionName: 'settle', args: [BigInt(b.bet), '0x'] })).transactionHash;
        onchain = await getBet(b.bet);
      }
      const outcome = ([undefined, 'yes', 'no', 'refund'] as const)[onchain.outcome];
      if (!outcome) continue;
      const price = (await priceInForce(b.asset, b.deadline)) ?? 0;
      settledHere.add(b.bet);
      if (scheduled !== undefined && !tx) a.log(`bet ${b.bet} was settled by Hedera's scheduled call, with no server involved`);
      await say(a, { t: 'settled', bet: b.bet, outcome, price, tx, ...(scheduled !== undefined && !tx ? { via: 'schedule' as const } : {}) });
      a.log(`bet ${b.bet} settled: ${outcome} (Chainlink price at the deadline $${price})`);
    } catch (e) {
      a.log(`bet ${b.bet} can't be settled yet: ${short(e)}`);
    }
  }
}
