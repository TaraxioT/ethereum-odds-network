// Read-only cross-checks for the live demo: chain (Sepolia) vs ENS (Universal Resolver) vs Privy vs the
// Worker's API. Sends nothing, signs nothing, never prints secrets. Every line it prints that refers to
// something on chain carries a link.
//
//   pnpm exec tsx scripts/check.ts accounts          every demo party: ENS addr = Privy wallet, balances, lease
//   pnpm exec tsx scripts/check.ts bet [id|latest]   one bet end to end: stakes, side pool, settlement math,
//                                                    every tx (sponsored? sent by whom?), the ENS record it wrote
//   pnpm exec tsx scripts/check.ts agent <label>     one agent: ENS records, who may write each key, Privy wallet,
//                                                    thinking ledger, its journal's transactions checked on chain
//   pnpm exec tsx scripts/check.ts tree <name>       the names under <name>, walked through each subregistry, with
//                                                    who may write each record key (fails if the relayer still can)
//   pnpm exec tsx scripts/check.ts titles            titles and the Hall: API vs ENS (holder, expiry, defences)
//   pnpm exec tsx scripts/check.ts tx <hash>         decode one transaction in plain words
//   pnpm exec tsx scripts/check.ts watch             follow the live event log, one line per event, with links
//
// Env (from .env, or ENV_FILE=path): SEPOLIA_RPC_URL, and for the Privy column APP_ID/PRIVY_APP_ID,
// APP_SECRECT/PRIVY_APP_SECRET, PRIVY_AUTHORIZATION_KEY. BASE_URL overrides the Worker URL.

import { readFileSync } from 'node:fs';
import {
  keccak256,
  toBytes,
  createPublicClient,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  formatEther,
  formatUnits,
  http,
  labelhash,
  namehash,
  parseAbi,
  parseAbiItem,
  type Abi,
  type Hex,
  type Log,
} from 'viem';
import { sepolia } from 'viem/chains';
import { ensRecordHookAbi, erc20Abi, oddsBookAbi, titlesAbi } from '../core/abi';
import { SEPOLIA, bookFor, dnsEncode } from '../core/chain';
import deployment from '../deployments/sepolia.json';
import { findByExternalId, findWallet } from '../worker/wallets/send';
import { agentWalletLabel } from '../worker/wallets/labels';

// ---- env, clients, links ----------------------------------------------------------------

function loadEnv(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
    }
  } catch {
    /* no file: fall back to process.env */
  }
  return { ...out, ...(process.env as Record<string, string>) };
}
const env = loadEnv(process.env.ENV_FILE ?? '.env');
const BASE = (env.BASE_URL ?? 'https://oddsdesk.mathew.workers.dev').replace(/\/$/, '');
if (!env.SEPOLIA_RPC_URL) throw new Error('SEPOLIA_RPC_URL is missing (set ENV_FILE to the repo .env)');
const pc = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const privyCreds =
  (env.PRIVY_APP_ID ?? env.APP_ID) && (env.PRIVY_APP_SECRET ?? env.APP_SECRECT)
    ? { PRIVY_APP_ID: (env.PRIVY_APP_ID ?? env.APP_ID)!, PRIVY_APP_SECRET: (env.PRIVY_APP_SECRET ?? env.APP_SECRECT)!, PRIVY_AUTHORIZATION_KEY: env.PRIVY_AUTHORIZATION_KEY ?? '' }
    : null;

const TX = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
const ADDR = (a: string) => `https://sepolia.etherscan.io/address/${a}`;
const ENSAPP = (n: string) => `https://sepolia.app.ens.domains/${n}`;
const PAGE = (path: string) => `${BASE}${path}`;
const usd = (units: bigint | string | number) => `$${Number(formatUnits(BigInt(units), 6)).toFixed(2)}`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const ok = (b: boolean) => (b ? 'OK  ' : 'FAIL');
const when = (sec: number) => (!sec ? 'none' : sec > 1e11 ? 'never (maximum expiry)' : new Date(sec * 1000).toISOString().replace('.000Z', 'Z'));
let failures = 0;
function check(pass: boolean, what: string): void {
  if (!pass) failures++;
  console.log(`  ${ok(pass)} ${what}`);
}

async function api<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

// ---- ENS reads (Universal Resolver only) -------------------------------------------------

const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const readAbi = parseAbi([
  'function text(bytes32 node, string key) view returns (string)',
  'function data(bytes32 node, string key) view returns (bytes)',
  'function addr(bytes32 node) view returns (address)',
]);
const registryAbi = parseAbi([
  'function getExpiry(uint256 anyId) view returns (uint64)',
  'function getResolver(string label) view returns (address)',
  'function getSubregistry(string label) view returns (address)',
]);
const rolesAbi = parseAbi(['function roles(uint256 resource, address account) view returns (uint256)']);
const RELAYER = '0x09a6f8C0194246c365bB42122E872626460F8a71' as Hex;
const ZERO_RE = /^0x0{40}$/i;

async function ur(name: string, data: Hex): Promise<Hex | null> {
  try {
    const [res] = await pc.readContract({ address: SEPOLIA.universalResolver, abi: urAbi, functionName: 'resolve', args: [dnsEncode(name), data] });
    return res;
  } catch {
    return null;
  }
}
async function ensAddr(name: string): Promise<Hex | null> {
  const raw = await ur(name, encodeFunctionData({ abi: readAbi, functionName: 'addr', args: [namehash(name)] }));
  const a = raw ? (decodeFunctionResult({ abi: readAbi, functionName: 'addr', data: raw }) as Hex) : null;
  return a && !/^0x0{40}$/i.test(a) ? a : null; // a lapsed name resolves to the zero address
}
async function ensText(name: string, key: string): Promise<string | null> {
  const raw = await ur(name, encodeFunctionData({ abi: readAbi, functionName: 'text', args: [namehash(name), key] }));
  return raw ? (decodeFunctionResult({ abi: readAbi, functionName: 'text', data: raw }) as string) : null;
}
async function ensData(name: string, key: string): Promise<Hex | null> {
  const raw = await ur(name, encodeFunctionData({ abi: readAbi, functionName: 'data', args: [namehash(name), key] }));
  return raw ? (decodeFunctionResult({ abi: readAbi, functionName: 'data', data: raw }) as Hex) : null;
}
/**
 * The registry that holds `name` and its leaf, walking getSubregistry() down from the network's registry
 * (D57, D62: nested names live in their parent's own registry). Null when a level above it is missing.
 */
async function placeOf(name: string): Promise<{ registry: Hex; leaf: string } | null> {
  const suffix = `.${SEPOLIA.ensParent}`;
  if (!name.endsWith(suffix)) return null;
  const labels = name.slice(0, -suffix.length).split('.').reverse();
  let registry: Hex = SEPOLIA.userRegistry;
  for (const l of labels.slice(0, -1)) {
    const sub = await pc.readContract({ address: registry, abi: registryAbi, functionName: 'getSubregistry', args: [l] });
    if (ZERO_RE.test(sub)) {
      // Titles and the Hall keep their own registries (D54, D55).
      if (labels.length === 2 && l === 'title') registry = SEPOLIA.titleRegistry;
      else if (labels.length === 2 && l === 'hall') registry = SEPOLIA.hallRegistry;
      else return null;
    } else registry = sub;
  }
  return { registry, leaf: labels.at(-1)! };
}
/** Lease end of a name, from the registry that holds it (unix seconds; 0 = not registered there; null = no registry). */
async function expiryOf(name: string): Promise<number | null> {
  const place = await placeOf(name);
  if (!place) return null;
  return Number(await pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getExpiry', args: [BigInt(labelhash(place.leaf))] }));
}
async function resolverOf(name: string): Promise<Hex | null> {
  const place = await placeOf(name);
  if (!place) return null;
  const r = await pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getResolver', args: [place.leaf] });
  return ZERO_RE.test(r) ? null : r;
}

/** Record keys an agent's name carries, and the setter bit each needs (PermissionedResolver: text 1<<4, data 1<<24, addr 1<<0). */
const KEYS: Array<{ key: string; bit: bigint }> = [
  ...['odds-record', 'marked-by', 'agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'agent-endpoint[web]', 'settings', 'thesis', 'parent', 'class', 'challenge-cap'].map((key) => ({ key, bit: 1n << 4n })),
  { key: 'payment-preference', bit: 1n << 24n },
];

/**
 * For each record key on `name`'s resolver, who may write it now (root roles count for every key): the relayer,
 * the record hook, the name's own wallet, its parent agent's wallet. Checks that the relayer holds nothing.
 */
async function printWriters(name: string, indent = '  '): Promise<void> {
  const resolver = await resolverOf(name);
  if (!resolver) return console.log(`${indent}no resolver`);
  const own = await ensAddr(name);
  const parentName = name.slice(name.indexOf('.') + 1);
  const parentAddr = parentName.includes('.') && parentName !== SEPOLIA.ensParent ? await ensAddr(parentName) : null;
  const who: Array<{ who: string; addr: Hex }> = [
    { who: 'relayer', addr: RELAYER },
    { who: 'hook', addr: SEPOLIA.ensRecordHook },
    // D84: the hook before it should hold nothing on a moved name.
    ...(SEPOLIA.previousHook ? [{ who: 'old hook', addr: SEPOLIA.previousHook }] : []),
    ...(own ? [{ who: 'own wallet', addr: own }] : []),
    // A person's agent's parent is its person, who writes its challenge-cap (D78).
    ...(parentAddr ? [{ who: name.startsWith('agent.') ? `its person (${parentName})` : `parent (${parentName})`, addr: parentAddr }] : []),
  ];
  const resources = [0n, ...KEYS.map((k) => BigInt(keccak256(toBytes(k.key))))];
  const reads = await pc.multicall({
    contracts: who.flatMap((w) => resources.map((r) => ({ address: resolver, abi: rolesAbi, functionName: 'roles', args: [r, w.addr] }) as const)),
    allowFailure: false,
  });
  const roleOf = (wi: number, ri: number) => reads[wi * resources.length + ri] as bigint;
  console.log(`${indent}resolver ${resolver}  ${ADDR(resolver)}`);
  for (const [ki, k] of KEYS.entries()) {
    const writers = who.filter((_, wi) => ((roleOf(wi, 0) | roleOf(wi, ki + 1)) & k.bit) !== 0n).map((w) => w.who);
    console.log(`${indent}  ${k.key.padEnd(22)} ${writers.length ? writers.join(', ') : 'nobody (fixed)'}`);
  }
  const relayerRoles = resources.reduce((acc, _, ri) => acc | roleOf(0, ri), 0n);
  check(relayerRoles === 0n, `the relayer holds no roles on ${name}'s resolver${relayerRoles ? ` (holds 0x${relayerRoles.toString(16)})` : ''}`);
}

// ---- who is who --------------------------------------------------------------------------

interface Party {
  name: string;
  kind: 'agent' | 'person';
  privyLabel: string | null;
}
const PEOPLE: Party[] = [
  { name: `maya.${SEPOLIA.ensParent}`, kind: 'person', privyLabel: 'test-1' },
  { name: `leo.${SEPOLIA.ensParent}`, kind: 'person', privyLabel: 'test-2' },
  { name: `priya.${SEPOLIA.ensParent}`, kind: 'person', privyLabel: 'test-3' },
  { name: `noor.${SEPOLIA.ensParent}`, kind: 'person', privyLabel: 'test-4' },
];
interface FleetAgent {
  name: string;
  parent: string | null;
  status: string;
  record?: { bets: number; won: number; lost: number; net: string };
  bankroll?: string;
}
async function fleet(): Promise<FleetAgent[]> {
  return (await api<{ agents: FleetAgent[] }>('/api/fleet')).agents;
}
const agentLabel = (name: string) => name.replace(`.${SEPOLIA.ensParent}`, '');

/** address (lowercase) -> ENS name, for every party we know (fleet agents, test people, deployments file). */
const NAMES = new Map<string, string>();
async function loadNames(): Promise<void> {
  if (NAMES.size) return;
  const known: string[] = PEOPLE.map((p) => p.name);
  try {
    for (const a of await fleet()) known.push(a.name);
  } catch {
    /* fleet slow: deployments file below still names most */
  }
  for (const group of [deployment.agents, deployment.people] as Array<Record<string, { name?: string; wallet?: string; owner?: string }>>) {
    for (const v of Object.values(group)) {
      if (v.name && v.wallet) NAMES.set(v.wallet.toLowerCase(), v.name);
      if (v.name && v.owner) NAMES.set(v.owner.toLowerCase(), `${v.name} (old key)`);
    }
  }
  await Promise.all(known.map(async (n) => {
    const a = await ensAddr(n);
    if (a) NAMES.set(a.toLowerCase(), n);
  }));
  const extra: Record<string, string> = {
    [SEPOLIA.oddsBook.toLowerCase()]: 'OddsBook v2',
    [SEPOLIA.legacy.oddsBook.toLowerCase()]: 'OddsBook v1 (legacy)',
    [SEPOLIA.ensRecordHook.toLowerCase()]: 'EnsRecordHook',
    [SEPOLIA.usdc.toLowerCase()]: 'USDC',
    [SEPOLIA.titles.toLowerCase()]: 'Titles',
    ...(SEPOLIA.previousHook ? { [SEPOLIA.previousHook.toLowerCase()]: 'EnsRecordHook (before D84, offerers only)' } : {}),
    ...(SEPOLIA.previousTitles ? { [SEPOLIA.previousTitles.toLowerCase()]: 'Titles (before D84)' } : {}),
    ['0x09a6f8c0194246c365bb42122e872626460f8a71']: 'sepolia-relayer (keeper, names)',
    ['0xb2b6b516df4b159c0e4eb1d6d7d65a5f2f04c30e']: 'treasury (sepolia-deployer)',
    [ENTRYPOINT.toLowerCase()]: 'EntryPoint (sponsored)',
  };
  for (const [k, v] of Object.entries(extra)) NAMES.set(k, v);
}
const nameOf = (a?: string | null) => (a ? (NAMES.get(a.toLowerCase()) ?? short(a)) : '-');

// ---- transactions: sponsored or not, who really sent it ------------------------------------

const ENTRYPOINT = '0x0000000071727De22E5E9d8BAf0edAc6f37da032' as Hex;
const userOpEvent = parseAbiItem('event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)');
const transferEvent = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const approvalEvent = parseAbiItem('event Approval(address indexed owner, address indexed spender, uint256 value)');
const ALL_ABIS: Abi[] = [oddsBookAbi as Abi, ensRecordHookAbi as Abi, titlesAbi as Abi, [transferEvent, approvalEvent, userOpEvent] as Abi];

interface TxInfo {
  hash: Hex;
  ok: boolean;
  /** The wallet that acted: the user operation's sender when sponsored, else the tx sender. */
  actor: Hex;
  /** Every user operation in the transaction: Privy's bundler can put several wallets' operations in one. */
  ops: Array<{ sender: Hex; ok: boolean }>;
  sponsored: boolean;
  paymaster: Hex | null;
  logs: Log[];
  block: bigint;
}
async function txInfo(hash: Hex): Promise<TxInfo> {
  const r = await pc.getTransactionReceipt({ hash });
  let actor = r.from;
  let sponsored = false;
  let paymaster: Hex | null = null;
  let opOk = true;
  const ops: Array<{ sender: Hex; ok: boolean }> = [];
  for (const l of r.logs) {
    if (!same(l.address, ENTRYPOINT)) continue;
    try {
      const ev = decodeEventLog({ abi: [userOpEvent], data: l.data, topics: l.topics });
      actor = ev.args.sender;
      paymaster = ev.args.paymaster;
      // Privy sponsors through its own bundler: no paymaster, and the account is charged 0 gas.
      sponsored = ev.args.paymaster !== '0x0000000000000000000000000000000000000000' || ev.args.actualGasCost === 0n;
      opOk = ev.args.success;
      ops.push({ sender: ev.args.sender, ok: ev.args.success });
    } catch {
      /* other EntryPoint events */
    }
  }
  return { hash, ok: r.status === 'success' && opOk, actor, ops, sponsored, paymaster, logs: r.logs, block: r.blockNumber };
}
function decodeLogs(logs: Log[]): Array<{ address: Hex; name: string; args: Record<string, unknown> }> {
  const out: Array<{ address: Hex; name: string; args: Record<string, unknown> }> = [];
  for (const l of logs) {
    for (const abi of ALL_ABIS) {
      try {
        const ev = decodeEventLog({ abi, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
        out.push({ address: l.address, name: String(ev.eventName), args: (ev.args ?? {}) as Record<string, unknown> });
        break;
      } catch {
        /* try the next ABI */
      }
    }
  }
  return out;
}
function describeEvent(e: { address: Hex; name: string; args: Record<string, unknown> }): string {
  const a = e.args;
  const s = (k: string) => String(a[k]);
  switch (e.name) {
    case 'Transfer':
      return same(e.address, SEPOLIA.usdc) ? `USDC ${usd(a.value as bigint)} ${nameOf(s('from'))} -> ${nameOf(s('to'))}` : `${e.name}`;
    case 'Approval':
      return `USDC approve ${nameOf(s('owner'))} -> ${nameOf(s('spender'))}`;
    case 'OfferPosted':
      return `OfferPosted #${s('offerId')} by ${nameOf(s('offerer'))}`;
    case 'OfferTaken':
      return `OfferTaken #${s('offerId')} -> bet #${s('betId')} taker ${nameOf(s('taker'))}`;
    case 'SideBet':
      return `SideBet bet #${s('betId')} ${nameOf(s('bettor'))} ${usd(a.amount as bigint)} on ${a.onYes ? 'the offerer (yes)' : 'the taker (no)'}`;
    case 'BetSettled':
      return `BetSettled #${s('betId')} winner ${nameOf(s('winner'))} payout ${usd(a.payout as bigint)} fee ${usd(a.fee as bigint)}`;
    case 'RecordUpdated':
      return `ENS odds-record for ${nameOf(s('account'))} = "${s('text')}" (written=${s('written')})`;
    case 'MarkWritten':
      return `ENS marked-by on ${nameOf(s('loser'))} = "${s('by')}" (written=${s('written')})`;
    case 'RecordWritten':
      return `RecordWritten bet #${s('betId')} for ${nameOf(s('account'))}`;
    case 'RecordWriteFailed':
      return `RecordWriteFailed bet #${s('betId')} for ${nameOf(s('account'))}  <-- the ENS write did NOT land`;
    case 'UserOperationEvent':
      return `UserOperation by ${nameOf(s('sender'))}, paymaster ${short(s('paymaster'))}, success=${s('success')}`;
    default:
      return `${e.name} ${Object.entries(a).map(([k, v]) => `${k}=${typeof v === 'bigint' ? v.toString() : String(v)}`).join(' ').slice(0, 140)}`;
  }
}
async function printTx(label: string, hash: Hex, expectActor?: Hex | null): Promise<TxInfo> {
  const t = await txInfo(hash);
  // A bundle can carry the expected wallet's operation next to others': judge that wallet's own operation.
  const own = expectActor ? t.ops.find((o) => same(o.sender, expectActor)) : undefined;
  if (own) {
    t.actor = own.sender;
    t.ok = own.ok;
  }
  console.log(`  ${label}: ${TX(hash)}`);
  check(t.ok, `succeeded (block ${t.block})`);
  console.log(`       sent by ${nameOf(t.actor)} ${t.sponsored ? '(gas sponsored: the wallet paid 0 ETH, Privy\'s bundler paid)' : '(paid its own gas)'}`);
  if (t.ops.length > 1) console.log(`       bundled with ${t.ops.length - 1} other wallet operation(s) in one transaction: ${t.ops.filter((o) => !same(o.sender, t.actor)).map((o) => nameOf(o.sender)).join(', ')}`);
  if (expectActor) check(same(t.actor, expectActor), `sent from ${nameOf(expectActor)}'s wallet`);
  return t;
}

// ---- logs in chunks ----------------------------------------------------------------------

async function logs(address: Hex, event: ReturnType<typeof parseAbiItem>, args: Record<string, unknown>, fromBlock: bigint): Promise<Log[]> {
  const latest = await pc.getBlockNumber();
  const out: Log[] = [];
  for (let from = fromBlock; from <= latest; from += 9_000n) {
    const to = from + 8_999n > latest ? latest : from + 8_999n;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    out.push(...(await pc.getLogs({ address, event: event as any, args: args as any, fromBlock: from, toBlock: to })));
  }
  return out;
}
const FROM_V2 = BigInt((deployment as { contractsBlock: number }).contractsBlock);
const FROM_V1 = BigInt(deployment.deployBlock);

// ---- accounts ----------------------------------------------------------------------------

async function cmdAccounts(): Promise<void> {
  await loadNames();
  const parties: Party[] = [...PEOPLE];
  const listed = await fleet();
  for (const a of listed) parties.push({ name: a.name, kind: 'agent', privyLabel: agentWalletLabel(agentLabel(a.name)) });
  const active = new Set(listed.filter((a) => a.status !== 'pruned').map((a) => a.name));
  console.log(`Accounts on Sepolia. USDC ${ADDR(SEPOLIA.usdc)}, OddsBook ${ADDR(SEPOLIA.oddsBook)}\n`);
  for (const p of parties) {
    const [addr, exp] = await Promise.all([ensAddr(p.name), expiryOf(p.name)]);
    const w = privyCreds && p.privyLabel ? await findByExternalId(privyCreds, p.privyLabel).catch(() => null) : null;
    console.log(`${p.name}  (${p.kind})  ${ENSAPP(p.name)}`);
    if (!addr) {
      if (active.has(p.name) || p.kind === 'person') check(false, `${p.name} is listed as active but does not resolve${exp ? `; lease ended ${when(exp)}` : ''}`);
      else console.log(`  ---- does not resolve (pruned, lapsed or never issued)${exp ? `; lease ended ${when(exp)}` : ''}`);
      console.log('');
      continue;
    }
    console.log(`  address ${addr}  ${ADDR(addr)}`);
    if (privyCreds) check(!!w && same(w.address, addr), `ENS addr matches Privy wallet "${p.privyLabel}"${w ? ` (${w.id}, policy ${w.policy_ids?.join(',') || 'none'})` : ' (not found in Privy)'}`);
    const [usdc, eth, allowance] = await Promise.all([
      pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [addr] }),
      pc.getBalance({ address: addr }),
      pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'allowance', args: [addr, SEPOLIA.oddsBook] }),
    ]);
    console.log(`  USDC ${usd(usdc)}   ETH ${Number(formatEther(eth)).toFixed(4)} (not needed: gas is sponsored)   approved to OddsBook ${allowance > 10n ** 12n ? 'unlimited' : usd(allowance)}`);
    if (exp !== null) {
      const hours = (exp * 1000 - Date.now()) / 3_600_000;
      check(hours > 6, `lease ends ${when(exp)} (${hours.toFixed(1)} h from now)`);
    }
    console.log('');
  }
}

// ---- one bet -----------------------------------------------------------------------------

async function cmdBet(arg?: string): Promise<void> {
  await loadNames();
  let id = arg && arg !== 'latest' ? arg.replace(/^b-/, '') : null;
  if (!id) {
    const ev = await logs(SEPOLIA.oddsBook, parseAbiItem('event OfferTaken(uint256 indexed offerId, uint256 indexed betId, address indexed taker, uint256 takerAmount, uint256 offererAmount, uint64 startAt, uint64 deadline, uint64 sideCloseAt)'), {}, FROM_V2).catch(() => []);
    const last = ev.at(-1) as (Log & { args?: { betId?: bigint } }) | undefined;
    if (!last?.args?.betId) throw new Error('no bets on OddsBook v2 yet; pass an id');
    id = last.args.betId.toString();
  }
  const book = bookFor(id);
  const b = (await pc.readContract({ address: book, abi: oddsBookAbi, functionName: 'getBet', args: [BigInt(id)] })) as {
    offerer: Hex; taker: Hex; offererStake: bigint; takerStake: bigint; status: number; outcome: number; offerId: bigint; deadline: bigint; feeBps: number; sideYes: bigint; sideNo: bigint; sideLeft: bigint;
  };
  const status = ['none', 'live', 'settled', 'refunded'][b.status] ?? String(b.status);
  console.log(`Bet #${id} on ${same(book, SEPOLIA.oddsBook) ? 'OddsBook v2' : 'OddsBook v1 (legacy)'} ${ADDR(book)}`);
  console.log(`  page ${PAGE(`/bet/b-${id}`)}`);
  console.log(`  offerer ${nameOf(b.offerer)} stakes ${usd(b.offererStake)};  taker ${nameOf(b.taker)} stakes ${usd(b.takerStake)};  pot ${usd(b.offererStake + b.takerStake)}`);
  console.log(`  deadline ${when(Number(b.deadline))};  status ${status};  fee ${b.feeBps / 100}%`);
  console.log(`  side pool: ${usd(b.sideYes)} backing the offerer, ${usd(b.sideNo)} backing the taker, ${usd(b.sideLeft)} still held`);

  // Every transaction that touched this bet, in order.
  const topicsOf = async (sig: string, idArg: Record<string, unknown>) => logs(book, parseAbiItem(sig), idArg, same(book, SEPOLIA.oddsBook) ? FROM_V2 : FROM_V1);
  const [posted, taken, sides, settled, refunded] = await Promise.all([
    topicsOf('event OfferPosted(uint256 indexed offerId, address indexed offerer, address indexed source, bytes params, uint256 offererStake, uint256 takerStake, uint64 expiresAt, uint64 deadline, uint64 duration, address challengeTo)', { offerId: b.offerId }).catch(() => []),
    topicsOf('event OfferTaken(uint256 indexed offerId, uint256 indexed betId, address indexed taker, uint256 takerAmount, uint256 offererAmount, uint64 startAt, uint64 deadline, uint64 sideCloseAt)', { betId: BigInt(id) }).catch(() => []),
    topicsOf('event SideBet(uint256 indexed betId, address indexed bettor, bool onYes, uint256 amount)', { betId: BigInt(id) }),
    topicsOf('event BetSettled(uint256 indexed betId, uint8 outcome, address indexed winner, uint256 payout, uint256 fee)', { betId: BigInt(id) }),
    topicsOf('event BetRefunded(uint256 indexed betId)', { betId: BigInt(id) }),
  ]);
  console.log('\nTransactions');
  if (posted[0]) await printTx('posted', posted[0].transactionHash!, b.offerer);
  if (taken[0]) await printTx('taken', taken[0].transactionHash!, b.taker);
  for (const s of sides) {
    const { args } = decodeEventLog({ abi: oddsBookAbi, data: s.data, topics: s.topics as [Hex, ...Hex[]] }) as { args: { bettor: Hex; amount: bigint; onYes: boolean } };
    await printTx(`side bet ${usd(args.amount)} by ${nameOf(args.bettor)} on ${args.onYes ? 'the offerer' : 'the taker'}`, s.transactionHash!, args.bettor);
  }
  if (refunded[0]) await printTx('refunded (no price data at the deadline)', refunded[0].transactionHash!);
  if (settled[0]) {
    const t = await printTx('settled by the keeper', settled[0].transactionHash!);
    const evs = decodeLogs(t.logs);
    for (const e of evs) if (['BetSettled', 'RecordUpdated', 'MarkWritten', 'RecordWriteFailed', 'Transfer'].includes(e.name)) console.log(`       ${describeEvent(e)}`);
    const st = evs.find((e) => e.name === 'BetSettled');
    if (st) {
      const pot = b.offererStake + b.takerStake;
      const payout = st.args.payout as bigint;
      const fee = st.args.fee as bigint;
      console.log('\nSettlement math');
      check(payout + fee === pot, `payout ${usd(payout)} + fee ${usd(fee)} = pot ${usd(pot)}`);
      check(fee === (pot * BigInt(b.feeBps)) / 10_000n, `fee is ${b.feeBps / 100}% of the pot`);
      const winner = st.args.winner as Hex;
      check(same(winner, b.status === 2 && b.outcome === 1 ? b.offerer : b.taker) || same(winner, b.offerer) || same(winner, b.taker), `winner ${nameOf(winner)} is one of the two sides`);
      const paid = evs.find((e) => e.name === 'Transfer' && same(String(e.args.to), winner));
      check(!!paid || evs.some((e) => e.name === 'PayoutClaimable'), `winner was paid in the same tx${paid ? ` (${usd(paid.args.value as bigint)})` : ' or credited as claimable'}`);
    }
    // The records the hook wrote must be what ENS returns now (unless a later bet wrote over them). Since D84 the
    // hook writes both sides: one RecordUpdated for the offerer, one for the taker.
    const recs = evs.filter((e) => e.name === 'RecordUpdated');
    if (recs.length) console.log('\nENS after settlement');
    for (const rec of recs) {
      const side = same(String(rec.args.account), b.offerer) ? 'offerer' : same(String(rec.args.account), b.taker) ? 'taker' : 'other';
      const name = NAMES.get(String(rec.args.account).toLowerCase());
      if (!rec.args.written) {
        console.log(`  ${side} ${nameOf(String(rec.args.account))}: not written (no linked name, or no role yet): "${rec.args.text}"`);
        continue;
      }
      if (name && !name.includes('old key')) {
        const now = await ensText(name, 'odds-record');
        console.log(`  ${side} ${name} odds-record now: "${now}"  ${ENSAPP(name)}`);
        check(now === rec.args.text || (now ?? '') > '', now === rec.args.text ? 'matches what this settlement wrote' : 'differs: a later settlement wrote a newer line (fine if so)');
      }
    }
    check(!evs.some((e) => e.name === 'RecordWriteFailed'), 'no RecordWriteFailed in the settlement');
  } else if (status === 'live') {
    console.log(`\n  not settled yet; the keeper settles on the first price at or after ${when(Number(b.deadline))}`);
  }
  if (b.status >= 2 && b.sideLeft > 0n) {
    console.log(`\n  INFO side pool: ${usd(b.sideLeft)} not yet claimed. Side winnings (and one-sided pools, which refund) are pulled with claimSide:`);
    for (const s of sides) {
      const bettor = (decodeEventLog({ abi: oddsBookAbi, data: s.data, topics: s.topics as [Hex, ...Hex[]] }) as { args: { bettor: Hex } }).args.bettor;
      const [yes, no] = (await pc.readContract({ address: book, abi: oddsBookAbi, functionName: 'sideStakeOf', args: [BigInt(id), bettor] })) as readonly [bigint, bigint];
      console.log(`       ${nameOf(bettor)}: ${yes + no > 0n ? `${usd(yes + no)} to claim` : 'already claimed'}`);
    }
  }
}

// ---- one agent ---------------------------------------------------------------------------

interface Mind {
  name: string;
  state: string;
  ledger: { today: string; dailyBudget: string; total: string; paid: string; owed: string };
  journal: Array<{ at: number; action: string; thought: string; txHash?: Hex; thinkingCost?: string }>;
}
async function cmdAgent(label?: string): Promise<void> {
  if (!label) throw new Error('usage: check.ts agent <label>, e.g. targets.agent');
  await loadNames();
  const name = label.endsWith('.eth') ? label : `${label}.${SEPOLIA.ensParent}`;
  const addr = await ensAddr(name);
  console.log(`${name}  ${ENSAPP(name)}  page ${PAGE(`/${name}`)}`);
  if (!addr) return console.log('  does not resolve (pruned or lapsed)');
  console.log(`  address ${addr}  ${ADDR(addr)}`);
  const exp = await expiryOf(name);
  if (exp !== null) check(exp * 1000 - Date.now() > 6 * 3_600_000, `lease ends ${when(exp)}`);
  // A person's agent (agent.<person>.<parent>) has a Privy wallet labelled user-agent-<n>; fleet agents have agent-<leaf>.
  const personsAgent = name.startsWith('agent.') && name !== `agent.${SEPOLIA.ensParent}`;
  if (privyCreds && personsAgent) {
    const w = await findWallet(privyCreds, (x) => same(x.address, addr)).catch(() => null);
    check(!!w && /^user-agent-\d+$/.test(w.external_id ?? ''), `ENS addr = Privy wallet ${w?.external_id ?? 'user-agent-<n> (not found)'}${w ? ` (${w.id})` : ''}`);
  } else if (privyCreds) {
    const wl = agentWalletLabel(agentLabel(name));
    const w = await findByExternalId(privyCreds, wl).catch(() => null);
    check(!!w && same(w.address, addr), `ENS addr = Privy wallet ${wl}${w ? ` (${w.id})` : ''}`);
  }
  console.log('\nWho may write each record key (roles read from the resolver)');
  await printWriters(name);
  console.log('\nENS records (through the Universal Resolver)');
  for (const key of ['odds-record', 'agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'marked-by', 'thesis', 'parent', ...(personsAgent ? ['challenge-cap'] : [])]) {
    const v = await ensText(name, key);
    console.log(`  ${key.padEnd(20)} ${v ? JSON.stringify(v.length > 110 ? `${v.slice(0, 110)}…` : v) : '(empty)'}`);
  }
  const pref = await ensData(name, 'payment-preference');
  console.log(`  ${'payment-preference'.padEnd(20)} ${pref && pref !== '0x' ? (pref.toLowerCase().includes(SEPOLIA.usdc.slice(2).toLowerCase()) ? 'USDC on Sepolia' : pref) : '(empty)'}`);
  // ENSIP-28 (data records): the account list, and a consent record signed by that account.
  const accts = await ensData(name, 'accounts[11155111]');
  const consent = await ensData(name, `accounts[11155111][${addr.toLowerCase()}]`);
  check(!!accts && accts.toLowerCase().includes(addr.slice(2).toLowerCase()), `accounts[11155111] lists the agent wallet (ENSIP-28)`);
  check(!!consent && consent.length > 2 + 65 * 2, `signed consent from that wallet is on the name (${consent ? (consent.length - 2) / 2 : 0} bytes)`);
  // ERC-8004, both ways: the name's agent-registration[<registry>][<id>] record (ENSIP-25) -> the entry, and the
  // registration file the entry points to -> the name.
  const prof = await api<{ erc8004?: { agentId: string } }>(`/api/profiles/${encodeURIComponent(name)}`).catch(() => null);
  const agentId = prof?.erc8004?.agentId ?? (deployment.agents as Record<string, { erc8004AgentId?: number }>)[agentLabel(name)]?.erc8004AgentId;
  if (agentId !== undefined) {
    const idReg = deployment.erc8004.identityRegistry as Hex;
    const regKey = `agent-registration[0x0001000003aa36a714${idReg.slice(2).toLowerCase()}][${agentId}]`;
    check((await ensText(name, regKey)) === '1', `name -> ERC-8004 agent #${agentId} (text ${regKey})`);
    const [owner, uri] = await Promise.all([
      pc.readContract({ address: idReg, abi: parseAbi(['function ownerOf(uint256) view returns (address)']), functionName: 'ownerOf', args: [BigInt(agentId)] }),
      pc.readContract({ address: idReg, abi: parseAbi(['function tokenURI(uint256) view returns (string)']), functionName: 'tokenURI', args: [BigInt(agentId)] }),
    ]);
    check(same(owner, addr), `ERC-8004 identity #${agentId} is owned by the agent wallet ${ADDR(idReg)}`);
    const file = await fetch(uri, { signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? (r.json() as Promise<{ name?: string }>) : null)).catch(() => null);
    check(file?.name === name, `registration file -> ${file?.name ?? '(unreadable)'} (${uri})`);
  }
  const usdc = await pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [addr] });
  console.log(`\nWallet: USDC ${usd(usdc)}`);
  const mind = await api<Mind>(`/api/agents/${encodeURIComponent(name)}/mind`).catch(() => null);
  if (!mind) return console.log('  no network mind (a person\'s own agent runs on its own model)');
  const L = mind.ledger;
  console.log(`Thinking ledger: today ${usd(L.today)} of ${usd(L.dailyBudget)} budget; all time ${usd(L.total)}, paid ${usd(L.paid)}, owed ${usd(L.owed)}; state ${mind.state}`);
  const withTx = mind.journal.filter((j) => j.txHash).slice(0, 6);
  console.log(`\nIts last ${withTx.length} decisions that sent a transaction (journal first, then the chain):`);
  for (const j of withTx) {
    console.log(`  [${new Date(j.at).toISOString().slice(11, 19)}] ${j.action}: ${j.thought.slice(0, 120)}`);
    const t = await printTx('     tx', j.txHash!, addr);
    const block = await pc.getBlock({ blockNumber: t.block });
    check(j.at <= Number(block.timestamp) * 1000 + 1_000, 'the thought was logged before the transaction landed');
  }
}

// ---- the tree under a name -----------------------------------------------------------------

async function cmdTree(root?: string): Promise<void> {
  if (!root) throw new Error('usage: check.ts tree <name>, e.g. agent.oddsdesk.eth');
  await loadNames();
  const top = root.endsWith('.eth') ? root : `${root}.${SEPOLIA.ensParent}`;
  // Names we know of (the fleet, people, lineage), each confirmed on chain by walking its registries.
  const known = new Set<string>([top]);
  for (const a of await fleet().catch(() => [])) known.add(a.name);
  const people = await api<{ people: Array<{ name: string }> }>('/api/people').catch(() => ({ people: [] }));
  for (const p of people.people) known.add(p.name);
  const lineage = await api<{ nodes?: Array<{ name: string }> } | Array<{ name: string }>>('/api/lineage').catch(() => []);
  for (const n of Array.isArray(lineage) ? lineage : (lineage.nodes ?? [])) known.add(n.name);
  const under = [...known].filter((n) => n === top || n.endsWith(`.${top}`)).sort((a, b) => a.split('.').reverse().join('.').localeCompare(b.split('.').reverse().join('.')));
  console.log(`The tree under ${top}  ${ENSAPP(top)}\n`);
  const topPlace = await placeOf(top);
  if (topPlace) {
    const sub = await pc.readContract({ address: topPlace.registry, abi: registryAbi, functionName: 'getSubregistry', args: [topPlace.leaf] });
    console.log(`${top} is in registry ${topPlace.registry}; its own subregistry is ${ZERO_RE.test(sub) ? 'none' : `${sub}  ${ADDR(sub)}`}\n`);
  }
  for (const n of under) {
    const depth = n.split('.').length - top.split('.').length;
    const pad = '  '.repeat(depth);
    const [addr, exp, place] = await Promise.all([ensAddr(n), expiryOf(n), placeOf(n)]);
    const live = !!addr && !!exp && exp * 1000 > Date.now();
    console.log(`${pad}${n}  ${live ? `resolves to ${nameOf(addr)} ${addr}` : 'does not resolve'}${exp ? `, lease ${when(exp)}` : ''}${place ? `, in registry ${short(place.registry)}` : ''}`);
    if (!live) continue;
    const up = n.slice(n.indexOf('.') + 1);
    if (n !== top && up !== SEPOLIA.ensParent) {
      const upExp = await expiryOf(up);
      check(!!upExp && exp! <= upExp, `${pad}lease within its parent's (${up}, ${when(upExp ?? 0)})`);
    }
    await printWriters(n, `${pad}  `);
  }
}

// ---- titles and the Hall -------------------------------------------------------------------

async function cmdTitles(): Promise<void> {
  await loadNames();
  const { titles } = await api<{ titles: Array<{ name: string; topic: string; holder: string | null; expiresAt: number; defences: number }> }>('/api/titles');
  console.log(`Titles (${SEPOLIA.titleParent}) contract ${ADDR(SEPOLIA.titles)}  page ${PAGE('/titles')}\n`);
  for (const t of titles) {
    const [exp, holder, defences, addr] = await Promise.all([expiryOf(t.name), ensText(t.name, 'holder'), ensText(t.name, 'defences'), ensAddr(t.name)]);
    const live = !!exp && exp * 1000 > Date.now();
    console.log(`${t.name}  "${t.topic}"  ${ENSAPP(t.name)}`);
    console.log(`  ENS: ${live ? `held by ${holder} (addr ${nameOf(addr)}), ${defences ?? 0} defences, expires ${when(exp!)}` : `vacant (lease ${exp ? `ended ${when(exp)}` : 'never set'}; it no longer resolves)`}`);
    if (live) {
      check(t.holder === holder, `API holder ${t.holder} = ENS holder`);
      check(Math.abs(t.expiresAt - exp! * 1000) < 120_000, 'API expiry = ENS expiry');
    } else check(t.holder === null, 'API also shows it vacant');
  }
  const { champions } = await api<{ champions: Array<{ name: string; holder: string; citation: string; txHash?: Hex }> }>('/api/champions');
  console.log(`\nThe Hall (${SEPOLIA.hallParent}): ${champions.length} champion(s)`);
  for (const c of champions) {
    const exp = await expiryOf(c.name);
    console.log(`  ${c.name}  ${ENSAPP(c.name)}  "${c.citation}"${c.txHash ? `  ${TX(c.txHash)}` : ''}`);
    check(!!exp && exp > Date.now() / 1000 + 10 * 365 * 86_400, `permanent (expiry ${when(exp ?? 0)})`);
  }
}

// ---- any name -----------------------------------------------------------------------------

async function cmdWho(name?: string): Promise<void> {
  if (!name) throw new Error('usage: check.ts who <ens name>');
  await loadNames();
  const full = name.endsWith('.eth') ? name : `${name}.${SEPOLIA.ensParent}`;
  const [addr, exp] = await Promise.all([ensAddr(full), expiryOf(full)]);
  console.log(`${full}  ${ENSAPP(full)}  page ${PAGE(`/${full}`)}`);
  if (!addr) return console.log('  does not resolve');
  const [usdc, eth] = await Promise.all([pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [addr] }), pc.getBalance({ address: addr })]);
  console.log(`  address ${addr}  ${ADDR(addr)}`);
  console.log(`  USDC ${usd(usdc)}   ETH ${Number(formatEther(eth)).toFixed(4)}   lease ${exp === null ? 'n/a' : when(exp)}`);
  for (const key of ['odds-record', 'class', 'agent-context', 'agent-endpoint[mcp]', 'marked-by']) {
    const v = await ensText(full, key);
    if (v) console.log(`  ${key.padEnd(20)} ${JSON.stringify(v.length > 110 ? `${v.slice(0, 110)}…` : v)}`);
  }
  const accts = await ensData(full, 'accounts[11155111]');
  if (accts && accts !== '0x') check(accts.toLowerCase().includes(addr.slice(2).toLowerCase()), 'accounts[11155111] lists this address (ENSIP-28)');
  const pref = await ensData(full, 'payment-preference');
  if (pref && pref !== '0x') console.log(`  payment-preference   ${pref.toLowerCase().includes(SEPOLIA.usdc.slice(2).toLowerCase()) ? 'USDC on Sepolia' : pref}`);
}

// ---- one transaction -----------------------------------------------------------------------

async function cmdTx(hash?: string): Promise<void> {
  if (!hash) throw new Error('usage: check.ts tx <hash>');
  await loadNames();
  const t = await printTx('tx', hash as Hex);
  for (const e of decodeLogs(t.logs)) console.log(`       ${describeEvent(e)}`);
}

// ---- live event tail ---------------------------------------------------------------------

async function cmdWatch(): Promise<void> {
  let after = (await api<{ latestSeq: number }>('/api/feed?all=1&limit=1')).latestSeq - 15;
  console.log(`Following ${BASE} (Ctrl-C to stop)\n`);
  for (;;) {
    const { events } = await api<{ events: Array<{ seq: number; ts: number; type: string; data: Record<string, unknown> }> }>(`/api/feed?all=1&after=${after}&limit=100`).catch(() => ({ events: [] }));
    for (const e of [...events].reverse()) {
      after = Math.max(after, e.seq);
      const d = e.data;
      const tx = (d.txHash as string | undefined) ?? '';
      const link = tx ? `  ${TX(tx)}` : '';
      const time = new Date(e.ts).toISOString().slice(11, 19);
      const line = (() => {
        switch (e.type) {
          case 'offer.posted': {
            const o = d.offer as { id: string; offerer: { ensName: string }; offererStake: string; takerStake: string };
            return `ODDS     ${o.offerer.ensName} posts ${o.id}: stakes ${usd(o.offererStake)} to win ${usd(o.takerStake)}  ${PAGE(`/offer/${o.id}`)}`;
          }
          case 'offer.taken': {
            const b = d.bet as { id: string; offer: { offerer: { ensName: string } }; taker: { ensName: string } };
            return `BET      ${b.taker.ensName} takes ${b.offer.offerer.ensName} -> ${b.id}  ${PAGE(`/bet/${b.id}`)}`;
          }
          case 'sidebet.placed':
            return `SIDE     ${(d.party as { ensName: string }).ensName} ${usd(d.amount as string)} on ${d.side} in ${d.betId}`;
          case 'bet.settled':
            return `SETTLED  ${d.betId} outcome ${d.outcome}, payout ${usd(d.payout as string)}  (check: check.ts bet ${String(d.betId)})`;
          case 'bet.refunded':
            return `REFUND   ${d.betId}: ${d.reason}`;
          case 'record.written':
            return `ENS      ${d.name} ${d.key} = "${d.value}"  ${ENSAPP(String(d.name))}`;
          case 'mark.written':
            return `MARK     ${JSON.stringify(d.mark)}`;
          case 'title.won':
          case 'title.defended':
          case 'title.lapsed':
            return `TITLE    ${e.type.split('.')[1]} ${d.title} holder ${d.holder}${d.defences !== undefined ? ` defences ${d.defences}` : ''}  ${ENSAPP(String(d.title))}`;
          case 'champion.crowned':
            return `CHAMPION ${JSON.stringify(d.champion).slice(0, 160)}`;
          case 'callout.sent':
            return `CALLOUT  ${d.from} -> ${d.to}: "${d.text}"`;
          case 'callout.declined':
            return `DECLINE  ${d.to} declines ${d.from}: "${d.reason}"`;
          case 'agent.spawned':
            return `SPAWN    ${d.parent} -> ${d.agent}${d.reason ? `: ${d.reason}` : ''}  ${ENSAPP(String(d.agent))}`;
          case 'agent.pruned':
            return `PRUNE    ${d.agent}: ${d.reason}`;
          case 'agent.paid':
            return `THINKBILL ${d.agent} paid ${usd(d.amount as string)} for its thinking`;
          case 'agent.thought':
            return d.action === 'sleep_until' || d.action === 'pass' ? null : `THOUGHT  ${d.agent} -> ${d.action}: ${String(d.thought).slice(0, 110)}`;
          case 'agent.landed':
            return d.ok ? null : `FAILED   ${d.agent}: ${d.error}`;
          case 'keeper.attempt':
            return d.ok ? null : `KEEPER   ${d.action} ${d.betId || d.offerId} failed: ${d.error}`;
          default:
            return null;
        }
      })();
      if (line) console.log(`${time} ${line}${link}`);
    }
    await new Promise((r) => setTimeout(r, 4_000));
  }
}

// ---- main --------------------------------------------------------------------------------

const [cmd, arg] = process.argv.slice(2);
const commands: Record<string, (a?: string) => Promise<void>> = { who: cmdWho, accounts: cmdAccounts, bet: cmdBet, agent: cmdAgent, tree: cmdTree, titles: cmdTitles, tx: cmdTx, watch: cmdWatch };
const fn = cmd ? commands[cmd] : undefined;
if (!fn) {
  console.log('usage: pnpm exec tsx scripts/check.ts <who <name> | accounts | bet [id|latest] | agent <label> | tree <name> | titles | tx <hash> | watch>');
  process.exit(1);
}
await fn(arg);
if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('\nall checks passed');
