// Shared plumbing for the Hedera scripts: keys, sending transactions through the JSON-RPC relay,
// reading Chainlink rounds, and writing to / reading from the HCS topic. Never prints keys.
import { existsSync } from 'node:fs';
import { Client, PrivateKey, TopicMessageSubmitTransaction } from '@hashgraph/sdk';
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  type Abi,
  type Account,
  type Hash,
  type Hex,
  type TransactionReceipt,
} from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { pricingSigma, probAbove } from '../../worker/agents/pricing';
import { chainlinkAtTimeSourceAbi, oddsBookAbi } from '../../core/abi';
import {
  ASSETS,
  HEDERA,
  HEDERA_KEY_INDEX,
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
  type Role,
} from '../../core/hedera';

for (const f of [process.env.ENV_FILE, '.dev.vars', '.env']) {
  if (f && existsSync(f)) process.loadEnvFile(f);
}
export const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set (put it in .env)`);
  return v;
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const now = () => Math.floor(Date.now() / 1000);
export const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

const transport = http(HEDERA.rpc, { retryCount: 5, retryDelay: 1500 });
export const pub = createPublicClient({ chain: hederaTestnet, transport });

const hex = (k: string) => (k.startsWith('0x') ? k : `0x${k}`) as Hex;
const accounts = new Map<Role, Account>();
export function account(role: Role): Account {
  let a = accounts.get(role);
  if (!a) {
    a = role === 'owner' ? privateKeyToAccount(hex(need('HEDERA_PK'))) : mnemonicToAccount(need('AGENT_MNEMONIC'), { addressIndex: HEDERA_KEY_INDEX[role] });
    accounts.set(role, a);
  }
  return a;
}
export const accountIdOf = (role: Role): string => (role === 'owner' ? HEDERA.owner.accountId : (HEDERA.agents[role].accountId ?? ''));

/** The raw key for the Hedera SDK, which signs HCS messages itself. */
function sdkKey(role: Role): PrivateKey {
  if (role === 'owner') return PrivateKey.fromStringECDSA(need('HEDERA_PK').replace(/^0x/, ''));
  const raw = mnemonicToAccount(need('AGENT_MNEMONIC'), { addressIndex: HEDERA_KEY_INDEX[role] }).getHdKey().privateKey;
  if (!raw) throw new Error('no key');
  return PrivateKey.fromBytesECDSA(raw);
}
export const sdkPublicKey = (role: Role) => sdkKey(role).publicKey;

const sdkClients = new Map<Role, Client>();
/** A Hedera SDK client that pays from the role's own account, so the network records who wrote what. */
export function sdk(role: Role): Client {
  let c = sdkClients.get(role);
  if (!c) {
    c = Client.forTestnet().setOperator(accountIdOf(role), sdkKey(role));
    sdkClients.set(role, c);
  }
  return c;
}
export const closeSdk = () => sdkClients.forEach((c) => c.close());

// ---- transactions -----------------------------------------------------------------------------

/** Hedera bills at least 80% of the gas limit, so the estimate gets a small margin and no more. */
const withMargin = (gas: bigint) => (gas * 115n) / 100n;

export async function send(
  role: Role,
  tx: { to: Hex; abi: Abi | readonly unknown[]; functionName: string; args: readonly unknown[] },
): Promise<TransactionReceipt> {
  const from = account(role);
  const gasPrice = await pub.getGasPrice();
  const gas = withMargin(await pub.estimateContractGas({ ...tx, address: tx.to, account: from.address } as never));
  const wallet = createWalletClient({ account: from, chain: hederaTestnet, transport });
  const hash: Hash = await wallet.writeContract({ ...tx, address: tx.to, gas, gasPrice, type: 'legacy' } as never);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 120_000, pollingInterval: 2_000 });
  if (r.status !== 'success') throw new Error(`the contract rejected ${tx.functionName} (transaction ${hash.slice(0, 12)}…)`);
  return r;
}

export const book = { to: HEDERA.oddsBook, abi: oddsBookAbi } as const;

export const usdBalance = async (role: Role): Promise<number> =>
  Number(await pub.readContract({ address: HEDERA.testUsd, abi: erc20Abi, functionName: 'balanceOf', args: [account(role).address] }));
export const hbarBalance = async (role: Role): Promise<number> => Number(await pub.getBalance({ address: account(role).address })) / 1e18;

/** Warn when an agent is running out of HBAR for fees. */
export async function checkFuel(role: Role) {
  const h = await hbarBalance(role);
  if (h < 5) log(`! ${role} has only ${h.toFixed(1)} HBAR left for fees; run pnpm hedera:deploy to top it up`);
  return h;
}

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

// ---- the topic --------------------------------------------------------------------------------

/** Write one message to the topic, paid for (and so signed) by `role`. Returns its sequence number. */
export async function publish(role: Role, msg: LogMsg): Promise<number> {
  if (!HEDERA.topic) throw new Error('no topic yet: run pnpm hedera:deploy');
  const client = sdk(role);
  const tx = await new TopicMessageSubmitTransaction().setTopicId(HEDERA.topic).setMessage(JSON.stringify(msg)).execute(client);
  const receipt = await tx.getReceipt(client);
  return Number(receipt.topicSequenceNumber ?? 0);
}

const raw: MirrorMessage[] = [];
/** Everything on the topic so far (new messages are fetched from the mirror node on each call). */
export async function readTopic(): Promise<{ entries: LogEntry[]; state: HederaState }> {
  if (!HEDERA.topic) return { entries: [], state: replay([]) };
  let url: string | null = topicMessagesUrl(raw.at(-1)?.sequence_number ?? 0);
  while (url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`mirror node ${r.status}`);
    const page = (await r.json()) as { messages: MirrorMessage[]; links?: { next?: string | null } };
    raw.push(...page.messages);
    url = page.links?.next ? new URL(page.links.next, HEDERA.mirror).toString() : null;
  }
  const entries = decodeTopicMessages(raw);
  return { entries, state: replay(entries) };
}

/** Wait until the mirror node shows the message with this sequence number (it lags a few seconds). */
export async function seen(seq: number) {
  for (let i = 0; i < 15; i++) {
    const { state } = await readTopic();
    if (state.lastSeq >= seq || (raw.at(-1)?.sequence_number ?? 0) >= seq) return;
    await sleep(1500);
  }
}

// ---- shared by both agents --------------------------------------------------------------------

/**
 * The formula's chance that "asset above/below line at deadline" comes true: the price is treated as a
 * random walk from the latest Chainlink price, with its size of move measured from recent updates.
 * It has no view on direction and reads no news. The quoter prices with this; the AI agent's
 * guardrails use it as a sanity check.
 */
export function formulaChance(asset: Asset, kind: KindName, line: number, deadline: number, hist: Round[]): number {
  const { sigma } = pricingSigma(`${asset}/USD`, hist.map((r) => ({ t: r.at * 1000, price: r.price })));
  const above = probAbove(hist.at(-1)!.price, line, sigma, Math.max(1, deadline - now()));
  return kind === 'above' ? above : 1 - above;
}

export const getOffer = (offer: number) => pub.readContract({ address: HEDERA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [BigInt(offer)] });
export const getBet = (bet: number) => pub.readContract({ address: HEDERA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [BigInt(bet)] });

const settledHere = new Set<number>();
/**
 * Settle every bet whose deadline passed more than `wait` seconds ago, and write the result to the
 * topic. Anyone may settle: the contract reads the Chainlink price itself, so the proof is empty.
 */
export async function settleDue(role: Role, state: HederaState, wait = 8) {
  for (const b of state.bets.values()) {
    if (b.outcome || settledHere.has(b.bet) || b.deadline + wait >= now()) continue;
    try {
      let onchain = await getBet(b.bet);
      let tx = '';
      if (onchain.status === 1) {
        tx = (await send(role, { ...book, functionName: 'settle', args: [BigInt(b.bet), '0x'] })).transactionHash;
        onchain = await getBet(b.bet);
      }
      const outcome = ([undefined, 'yes', 'no', 'refund'] as const)[onchain.outcome];
      if (!outcome) continue;
      const price = (await priceInForce(b.asset, b.deadline)) ?? 0;
      settledHere.add(b.bet);
      await publish(role, { t: 'settled', bet: b.bet, outcome, price, tx });
      log(`bet ${b.bet} settled: ${outcome} (Chainlink price at the deadline $${price})`);
    } catch (e) {
      log(`bet ${b.bet} can't be settled yet: ${short(e)}`);
    }
  }
}

/** The first line of an error, short enough to log. */
export const short = (e: unknown) => ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? String(e)).split('\n')[0]!.slice(0, 160);

export const ZERO = '0x0000000000000000000000000000000000000000' as const;
