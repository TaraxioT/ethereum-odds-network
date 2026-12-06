// D84: every live name moves to a fresh resolver, so the record hook that writes BOTH sides of a bet can hold the
// `odds-record` setter role there. On the names' current resolvers nobody can grant it any more: the relayer gave
// up its admin roles at the end of issuing (D63), and admin rights are per key, never per name. The relayer still
// holds ROLE_SET_RESOLVER on the parent's registry and on every subregistry it made, so it can swap resolvers.
//
// Per name, each step reads the chain first, so a re-run resumes where the last one stopped:
//
//   resolver  deploy the new resolver (VerifiableFactory, the name's resolver salt one generation up) with every
//             record of the old one written at deploy: addr per coin type, every text key, every data key. The
//             keys come from the old resolver's own events (TextUpdated, DataUpdated, AddressUpdated), the values
//             from reading it now; odds-record is the new hook's text for the account (PRIOR's stats carried on)
//   roles     the new hook gets `odds-record` and `marked-by`; every other per-key role the old resolver gave (the
//             name's own wallet, a parent's `settings`, a person's `challenge-cap`, ...) is granted again to the
//             same account, read from the old resolver's EACRolesChanged events. The old hook gets nothing
//   link      newHook.link(account, newResolver, dns)
//   records   re-read the old resolver and write anything that changed since the deploy (a wallet edit, a mark)
//   swap      registry.setResolver(name, newResolver)
//   revoke    the relayer gives up every role on the new resolver (D63)
//   state     the Durable Object row that stores the name's resolver points at the new one
//   wallet    the name's Privy server wallet policy allows its new resolver (agents, people's agents, test users)
//   verify    read back through the Universal Resolver: every record equal, odds-record = the hook's text, every
//             role in place, the relayer holding none
//
// Names whose current resolver already lets the new hook write (issued after the switch) are skipped. Cup names
// are not moved: Cups fixed each cup's resolver at linkName (once only) and their records don't involve the hook.
// Titles and the Hall moved with the new Titles contract (contracts/script/CutOverTakerRecords.s.sol).

import { encodeFunctionData, decodeFunctionResult, hexToString, isHex, keccak256, namehash, parseAbi, parseEventLogs, toBytes, type Hex as ViemHex, type Log } from 'viem';
import { ensRecordHookAbi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import type { Hex } from '../../core/types';
import { publicClient, relayerAccount } from '../live/clients';
import { sendCalls, type Call } from '../live/tx';
import { HOOK_KEYS, RESOLVER_ROOT_ROLES, factoryAbi, fullName, labelHash, registryAbi, resolverAbi, revokeRelayerRoles } from './issue';
import { SALT_GENERATION, placeOn } from './tree';

export const MIGRATE_STEPS = ['resolver', 'roles', 'link', 'records', 'swap', 'revoke', 'state', 'wallet', 'verify'] as const;
export type MigrateStep = (typeof MIGRATE_STEPS)[number];

const ROLE_SET_ADDR = 1n << 0n;
const ROLE_SET_TEXT = 1n << 4n;
const ROLE_SET_DATA = 1n << 24n;
const SETTER_BITS = 0x11111111n;
const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isZero = (a: string) => /^0x0{40}$/i.test(a);

/**
 * The salt of a name's resolver after D84: one generation above the one it was issued with (generation 1 is the
 * plain salt; agent.oddsdesk.eth was issued at generation 2, so it moves to 3).
 */
export function migratedResolverSalt(name: string): bigint {
  const gen = (SALT_GENERATION[name] ?? 1) + 1;
  return BigInt(keccak256(toBytes(`eon:${name}:resolver:${gen}`)));
}

const readAbi = parseAbi([
  'function resolve(bytes name, bytes data) view returns (bytes)',
  'function getRecordId(bytes32 node) view returns (uint256)',
  'function roles(uint256 resource, address account) view returns (uint256)',
  'function grantRootRoles(uint256 roleBitmap, address account) returns (bool)',
]);
const profileAbi = parseAbi([
  'function text(bytes32 node, string key) view returns (string)',
  'function data(bytes32 node, string key) view returns (bytes)',
  'function addr(bytes32 node, uint256 coinType) view returns (bytes)',
]);
const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
/** PermissionedResolver's events (ensdomains/contracts-v2; ABI of the Sepolia implementation, read 6 December 2026). */
const eventsAbi = parseAbi([
  'event TextUpdated(uint256 indexed recordId, string indexed keyHash, string key, string value)',
  'event DataUpdated(uint256 indexed recordId, string indexed keyHash, string key, bytes value)',
  'event AddressUpdated(uint256 indexed recordId, uint256 coinType, bytes addressBytes)',
  'event Cleared(uint256 indexed recordId)',
  'event ContenthashUpdated(uint256 indexed recordId, bytes hash)',
  'event NameUpdated(uint256 indexed recordId, string primaryName)',
  'event InterfaceUpdated(uint256 indexed recordId, bytes4 indexed interfaceId, address implementer)',
  'event ABIUpdated(uint256 indexed recordId, uint256 indexed contentType)',
  'event EACRolesChanged(uint256 indexed resource, address indexed account, uint256 oldRoleBitmap, uint256 newRoleBitmap)',
  'event ResourceArgument(uint256 indexed resource, bytes arg)',
  'event Initialized(uint64 version)',
]);

/** One account's roles on one resource of a resolver. `key` is the record key for a per-key resource. */
export interface Grant {
  resource: string;
  account: Hex;
  bitmap: string;
  key: string | null;
  arg: Hex | null;
}

/** Everything on a resolver for one name: its records now, and every role anyone but the relayer holds. */
export interface Snapshot {
  resolver: Hex;
  texts: Record<string, string>;
  data: Record<string, Hex>;
  /** coin type (decimal) -> address bytes */
  addrs: Record<string, Hex>;
  grants: Grant[];
  /** Record kinds this migration does not copy (contenthash, primary name, interfaces, ABI), if any were set. */
  unsupported: string[];
}

export interface StepReport {
  step: MigrateStep;
  txs: Hex[];
  note?: string;
}

export interface NameReport {
  name: string;
  account: Hex;
  from: Hex | null;
  to: Hex | null;
  status: 'migrated' | 'already' | 'skipped' | 'planned' | 'failed';
  note?: string;
  steps: StepReport[];
  copied?: { texts: string[]; data: string[]; addrs: string[]; grants: Array<{ key: string; account: Hex; bits: string }> };
  verify?: { ok: boolean; mismatches: string[] };
  error?: string;
}

export interface MigrationTarget {
  /** Stored label below the parent ("maya", "targets.agent", "agent.leo"). */
  label: string;
  /** The account the record hook links to this name. */
  account: Hex;
  /** The resolver the owning Durable Object has stored for it (may be stale). */
  stored: Hex | null;
  /** Point the owning Durable Object's row at the new resolver. */
  setState: (resolver: Hex) => Promise<void>;
  /** Let the name's own Privy server wallet write to the new resolver (no-op for wallets we don't hold). */
  setWallet: (resolver: Hex) => Promise<string | null>;
}

export interface MigrateOptions {
  dryRun?: boolean;
  /** Re-run the read-back on a name that is already done. */
  verify?: boolean;
}

// ---- reading a resolver ---------------------------------------------------------------------------------

/** Lower bound for the old resolvers' logs: every name under the parent was issued after its contracts. */
const LOGS_FROM = () => (SEPOLIA.deployBlock > 20_000n ? SEPOLIA.deployBlock - 20_000n : 0n);

async function resolverLogs(env: Env, resolver: Hex): Promise<Log[]> {
  const pc = publicClient(env);
  const head = await pc.getBlockNumber();
  try {
    return await pc.getLogs({ address: resolver, fromBlock: LOGS_FROM(), toBlock: head });
  } catch {
    // A provider that caps the range: read it in pieces.
    const out: Log[] = [];
    for (let from = LOGS_FROM(); from <= head; from += 10_000n) {
      const to = from + 9_999n < head ? from + 9_999n : head;
      out.push(...(await pc.getLogs({ address: resolver, fromBlock: from, toBlock: to })));
    }
    return out;
  }
}

async function resolveOn(env: Env, resolver: Hex, name: string, data: ViemHex): Promise<ViemHex | null> {
  try {
    return await publicClient(env).readContract({ address: resolver, abi: readAbi, functionName: 'resolve', args: [dnsEncode(name), data] });
  } catch {
    return null;
  }
}

async function readText(env: Env, resolver: Hex, name: string, key: string): Promise<string> {
  const raw = await resolveOn(env, resolver, name, encodeFunctionData({ abi: profileAbi, functionName: 'text', args: [namehash(name), key] }));
  return raw ? decodeFunctionResult({ abi: profileAbi, functionName: 'text', data: raw }) : '';
}
async function readData(env: Env, resolver: Hex, name: string, key: string): Promise<Hex> {
  const raw = await resolveOn(env, resolver, name, encodeFunctionData({ abi: profileAbi, functionName: 'data', args: [namehash(name), key] }));
  return (raw ? decodeFunctionResult({ abi: profileAbi, functionName: 'data', data: raw }) : '0x') as Hex;
}
async function readAddr(env: Env, resolver: Hex, name: string, coinType: bigint): Promise<Hex> {
  const raw = await resolveOn(env, resolver, name, encodeFunctionData({ abi: profileAbi, functionName: 'addr', args: [namehash(name), coinType] }));
  return (raw ? decodeFunctionResult({ abi: profileAbi, functionName: 'addr', data: raw }) : '0x') as Hex;
}

/** The text a key's resource argument carries, if it is printable (record keys are). */
function keyOfArg(arg: Hex | null): string | null {
  if (!arg || arg === '0x') return null;
  try {
    const s = hexToString(arg);
    return /^[\x20-\x7e]+$/.test(s) ? s : null;
  } catch {
    return null;
  }
}

/**
 * Every record `name` has on `resolver` now, and every role anyone except the relayer holds there. Keys and grants
 * come from the resolver's own events since it was created (it fails if the history doesn't reach its creation);
 * values are read from the resolver now.
 */
export async function snapshot(env: Env, resolver: Hex, name: string): Promise<Snapshot> {
  const pc = publicClient(env);
  const relayer = relayerAccount(env).address;
  const recordId = await pc.readContract({ address: resolver, abi: readAbi, functionName: 'getRecordId', args: [namehash(name)] });
  const logs = parseEventLogs({ abi: eventsAbi, logs: await resolverLogs(env, resolver) });
  if (!logs.some((l) => l.eventName === 'Initialized')) throw new Error(`${resolver}: its creation is before block ${LOGS_FROM()}, so its history is incomplete`);
  const textKeys = new Set<string>();
  const dataKeys = new Set<string>();
  const coins = new Set<bigint>();
  const unsupported = new Set<string>();
  const roles = new Map<string, { resource: bigint; account: Hex; bitmap: bigint }>();
  const args = new Map<string, Hex>();
  for (const l of logs) {
    const a = l.args as Record<string, unknown>;
    const mine = a.recordId === undefined || a.recordId === recordId;
    switch (l.eventName) {
      case 'TextUpdated':
        if (mine) textKeys.add(a.key as string);
        break;
      case 'DataUpdated':
        if (mine) dataKeys.add(a.key as string);
        break;
      case 'AddressUpdated':
        if (mine) coins.add(a.coinType as bigint);
        break;
      case 'Cleared':
        if (mine) {
          textKeys.clear();
          dataKeys.clear();
          coins.clear();
          unsupported.clear();
        }
        break;
      case 'ContenthashUpdated':
      case 'NameUpdated':
      case 'InterfaceUpdated':
      case 'ABIUpdated':
        if (mine) unsupported.add(l.eventName);
        break;
      case 'EACRolesChanged': {
        const resource = a.resource as bigint;
        const account = a.account as Hex;
        roles.set(`${resource}:${account.toLowerCase()}`, { resource, account, bitmap: a.newRoleBitmap as bigint });
        break;
      }
      case 'ResourceArgument':
        args.set((a.resource as bigint).toString(), a.arg as Hex);
        break;
    }
  }
  const texts: Record<string, string> = {};
  const data: Record<string, Hex> = {};
  const addrs: Record<string, Hex> = {};
  await Promise.all([
    ...[...textKeys].map(async (k) => {
      const v = await readText(env, resolver, name, k);
      if (v !== '') texts[k] = v;
    }),
    ...[...dataKeys].map(async (k) => {
      const v = await readData(env, resolver, name, k);
      if (v !== '0x') data[k] = v;
    }),
    ...[...coins].map(async (c) => {
      const v = await readAddr(env, resolver, name, c);
      if (v !== '0x') addrs[c.toString()] = v;
    }),
  ]);
  const grants: Grant[] = [...roles.values()]
    .filter((r) => r.bitmap !== 0n && !same(r.account, relayer))
    .map((r) => {
      const arg = args.get(r.resource.toString()) ?? null;
      return { resource: r.resource.toString(), account: r.account, bitmap: r.bitmap.toString(), arg, key: r.resource === 0n ? null : keyOfArg(arg) };
    });
  return { resolver, texts, data, addrs, grants, unsupported: [...unsupported] };
}

// ---- what to write on the new resolver --------------------------------------------------------------------

async function hookText(env: Env, account: Hex): Promise<string> {
  return publicClient(env).readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'recordText', args: [account] });
}

/** The setter calls that write `snap`'s records on a resolver for `name`, odds-record replaced by `oddsRecord`. */
function recordCalls(name: string, snap: Pick<Snapshot, 'texts' | 'data' | 'addrs'>, oddsRecord: string | null): ViemHex[] {
  const dns = dnsEncode(name);
  const texts = { ...snap.texts, ...(oddsRecord !== null ? { 'odds-record': oddsRecord } : {}) };
  return [
    ...Object.entries(snap.addrs).map(([coin, v]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, BigInt(coin), v] })),
    ...Object.entries(texts).map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, k, v] })),
    ...Object.entries(snap.data).map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, k, v] })),
  ];
}

interface Wanted {
  account: Hex;
  key: string | null;
  resource: bigint;
  bits: bigint;
  /** The grant call, or null when this migration can't make it (reported, never guessed). */
  call: ViemHex | null;
}

/** The roles the new resolver must give: the old per-key grants (old hook -> new hook) plus the new hook's keys. */
function wantedGrants(name: string, snap: Snapshot | null): { wanted: Wanted[]; skipped: string[] } {
  const dns = dnsEncode(name);
  const oldHooks = [SEPOLIA.previousHook, SEPOLIA.legacy.ensRecordHook].filter((h): h is Hex => !!h);
  const wanted: Wanted[] = [];
  const skipped: string[] = [];
  const textSetter = (key: string) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, ''] });
  for (const key of HOOK_KEYS) {
    wanted.push({ account: SEPOLIA.ensRecordHook, key, resource: BigInt(keccak256(toBytes(key))), bits: ROLE_SET_TEXT, call: encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [textSetter(key), SEPOLIA.ensRecordHook] }) });
  }
  for (const g of snap?.grants ?? []) {
    if (oldHooks.some((h) => same(h, g.account)) || same(g.account, SEPOLIA.ensRecordHook)) continue; // the hook's keys are above
    const resource = BigInt(g.resource);
    const bitmap = BigInt(g.bitmap);
    if (resource === 0n) {
      // Root roles for someone other than the relayer: copy the setter bits (the relayer administers those).
      const bits = bitmap & SETTER_BITS;
      if (bits !== bitmap) skipped.push(`root admin roles 0x${bitmap.toString(16)} of ${g.account}`);
      if (bits !== 0n) wanted.push({ account: g.account, key: null, resource, bits, call: encodeFunctionData({ abi: readAbi, functionName: 'grantRootRoles', args: [bits, g.account] }) });
      continue;
    }
    if (bitmap & ROLE_SET_TEXT) {
      if (!g.key) skipped.push(`text role on resource ${g.resource} of ${g.account} (no key)`);
      else wanted.push({ account: g.account, key: g.key, resource, bits: ROLE_SET_TEXT, call: encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [textSetter(g.key), g.account] }) });
    }
    if (bitmap & ROLE_SET_DATA) {
      if (!g.key) skipped.push(`data role on resource ${g.resource} of ${g.account} (no key)`);
      else
        wanted.push({
          account: g.account,
          key: g.key,
          resource,
          bits: ROLE_SET_DATA,
          call: encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, g.key, '0x'] }), g.account] }),
        });
    }
    if (bitmap & ROLE_SET_ADDR) {
      const coin = g.arg && isHex(g.arg) && g.arg.length === 66 ? BigInt(g.arg) : null;
      if (coin === null) skipped.push(`addr role on resource ${g.resource} of ${g.account}`);
      else
        wanted.push({
          account: g.account,
          key: `addr(${coin})`,
          resource,
          bits: ROLE_SET_ADDR,
          call: encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, coin, '0x'] }), g.account] }),
        });
    }
    const other = bitmap & ~(ROLE_SET_TEXT | ROLE_SET_DATA | ROLE_SET_ADDR);
    if (other !== 0n) skipped.push(`roles 0x${other.toString(16)} on ${g.key ?? g.resource} of ${g.account}`);
  }
  return { wanted, skipped };
}

// ---- one name -----------------------------------------------------------------------------------------------

/** Move one name to its new resolver. Idempotent; returns what it did and what it read back. */
export async function migrateName(env: Env, t: MigrationTarget, opts: MigrateOptions = {}): Promise<NameReport> {
  const pc = publicClient(env);
  const relayer = relayerAccount(env);
  const name = fullName(t.label);
  const dns = dnsEncode(name);
  const report: NameReport = { name, account: t.account, from: null, to: null, status: 'failed', steps: [] };
  const relay = async (calls: Call[]) => (await sendCalls(env, relayer, calls)).map((x) => x.hash);
  const step = (s: MigrateStep, txs: Hex[], note?: string) => report.steps.push({ step: s, txs, ...(note ? { note } : {}) });
  try {
    if (!SEPOLIA.previousHook) throw new Error('deployments/sepolia.json has no takerRecords contracts yet (D84)');
    const place = await placeOn(env, t.label);
    if (!place) return { ...report, status: 'skipped', note: 'a name above it is not registered' };
    const id = labelHash(place.leaf);
    const [owner, expiry, current] = await Promise.all([
      pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getOwner', args: [id] }),
      pc.readContract({ address: place.registry, abi: treeExpiryAbi, functionName: 'getExpiry', args: [id] }),
      pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getResolver', args: [place.leaf] }),
    ]);
    if (isZero(owner) || Number(expiry) * 1000 <= Date.now()) return { ...report, status: 'skipped', note: 'not registered or its lease lapsed (it does not resolve)' };
    const target = await pc.readContract({ address: SEPOLIA.verifiableFactory, abi: factoryAbi, functionName: 'predictProxyAddress', args: [relayer.address, migratedResolverSalt(name)] });
    report.to = target;

    const hookRole = async (resolver: Hex) =>
      ((await pc.readContract({ address: resolver, abi: readAbi, functionName: 'roles', args: [BigInt(keccak256(toBytes('odds-record'))), SEPOLIA.ensRecordHook] })) & ROLE_SET_TEXT) !== 0n;
    if (!same(current, target) && !isZero(current) && (await hookRole(current))) {
      // Issued after the switch: the new hook already writes here.
      report.from = current;
      if (t.stored && !same(t.stored, current)) await t.setState(current);
      return { ...report, status: 'already', note: 'its resolver already lets the new hook write odds-record (issued after the switch)' };
    }

    const from = !same(current, target) && !isZero(current) ? current : t.stored && !same(t.stored, target) ? t.stored : null;
    report.from = from;
    const relayerRoot = async () => {
      const code = await pc.getCode({ address: target });
      if (!code || code === '0x') return 0n;
      return pc.readContract({ address: target, abi: readAbi, functionName: 'roles', args: [0n, relayer.address] });
    };
    const [hookOwner, linked, storedOk] = await Promise.all([
      pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'owner' }),
      pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'linkOf', args: [t.account] }),
      Promise.resolve(!!t.stored && same(t.stored, target)),
    ]);
    const finished = same(current, target) && (await relayerRoot()) === 0n && storedOk && same(linked[0], target);
    if (finished && !opts.verify) return { ...report, status: 'already', note: 'already on its new resolver' };

    const snap = from ? await snapshot(env, from, name) : null;
    const { wanted, skipped } = wantedGrants(name, snap);
    if (snap)
      report.copied = {
        texts: Object.keys(snap.texts),
        data: Object.keys(snap.data),
        addrs: Object.keys(snap.addrs),
        grants: wanted.map((w) => ({ key: w.key ?? 'root', account: w.account, bits: `0x${w.bits.toString(16)}` })),
      };
    const notes = [...(snap?.unsupported.length ? [`not copied: ${snap.unsupported.join(', ')}`] : []), ...(skipped.length ? [`roles not copied: ${skipped.join('; ')}`] : [])];
    if (notes.length) report.note = notes.join(' | ');
    if (opts.dryRun) return { ...report, status: 'planned' };
    if (!same(hookOwner, relayer.address)) throw new Error(`the new hook ${SEPOLIA.ensRecordHook} is owned by ${hookOwner}, not the relayer: accept its ownership first`);

    if (!finished) {
      // resolver
      const code = await pc.getCode({ address: target });
      if (!code || code === '0x') {
        if (!snap) throw new Error(`no old resolver to copy ${name} from`);
        const init = encodeFunctionData({
          abi: resolverAbi,
          functionName: 'initialize',
          args: [[{ account: relayer.address, roleBitmap: RESOLVER_ROOT_ROLES }], recordCalls(name, snap, await hookText(env, t.account))],
        });
        const txs = await relay([
          { to: SEPOLIA.verifiableFactory, data: encodeFunctionData({ abi: factoryAbi, functionName: 'deployProxy', args: [SEPOLIA.permissionedResolverImpl, migratedResolverSalt(name), init] }), label: `${t.label}:migrate:resolver` },
        ]);
        const after = await pc.getCode({ address: target });
        if (!after || after === '0x') throw new Error(`new resolver missing at predicted ${target}`);
        step('resolver', txs);
      } else step('resolver', []);

      const canWrite = (await relayerRoot()) !== 0n;
      // roles
      const have = await Promise.all(wanted.map((w) => pc.readContract({ address: target, abi: readAbi, functionName: 'roles', args: [w.resource, w.account] })));
      const missing = wanted.filter((w, i) => (have[i]! & w.bits) !== w.bits && w.call);
      if (missing.length && !canWrite) step('roles', [], `the relayer holds no role on ${target} any more, so it can't grant: ${missing.map((w) => `${w.key ?? 'root'} to ${w.account}`).join(', ')}`);
      else if (missing.length)
        step('roles', await relay([{ to: target, data: encodeFunctionData({ abi: resolverAbi, functionName: 'multicall', args: [missing.map((w) => w.call!)] }), label: `${t.label}:migrate:roles(${missing.length})` }]));
      else step('roles', []);

      // link
      const [linkedTo] = linked;
      const here = await pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'linkedHere', args: [t.account] });
      if (here && same(linkedTo, target)) step('link', []);
      else step('link', await relay([{ to: SEPOLIA.ensRecordHook, data: encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'link', args: [t.account, target, dns] }), label: `${t.label}:migrate:link` }]));

      // records: anything written on the old resolver since the deploy, and the hook's current text
      if (snap && canWrite) {
        const fresh = await snapshot(env, snap.resolver, name);
        const want = { texts: { ...fresh.texts, 'odds-record': await hookText(env, t.account) }, data: fresh.data, addrs: fresh.addrs };
        const diff = { texts: {} as Record<string, string>, data: {} as Record<string, Hex>, addrs: {} as Record<string, Hex> };
        await Promise.all([
          ...Object.entries(want.texts).map(async ([k, v]) => {
            if ((await readText(env, target, name, k)) !== v) diff.texts[k] = v;
          }),
          ...Object.entries(want.data).map(async ([k, v]) => {
            if ((await readData(env, target, name, k)).toLowerCase() !== v.toLowerCase()) diff.data[k] = v;
          }),
          ...Object.entries(want.addrs).map(async ([c, v]) => {
            if ((await readAddr(env, target, name, BigInt(c))).toLowerCase() !== v.toLowerCase()) diff.addrs[c] = v;
          }),
        ]);
        const calls = recordCalls(name, diff, null);
        if (calls.length) step('records', await relay([{ to: target, data: encodeFunctionData({ abi: resolverAbi, functionName: 'multicall', args: [calls] }), label: `${t.label}:migrate:records(${calls.length})` }]));
        else step('records', []);
      } else step('records', [], snap ? 'the relayer already gave up its roles here' : 'no old resolver known');

      // swap
      if (same(current, target)) step('swap', []);
      else step('swap', await relay([{ to: place.registry, data: encodeFunctionData({ abi: registryAbi, functionName: 'setResolver', args: [id, target] }), label: `${t.label}:migrate:setResolver` }]));

      // revoke (D63)
      step('revoke', await revokeRelayerRoles(env, target, `${t.label}:migrate`));
    }

    // state and wallet
    if (!t.stored || !same(t.stored, target)) {
      await t.setState(target);
      step('state', [], `stored resolver ${t.stored ?? 'none'} -> ${target}`);
    } else step('state', []);
    const walletNote = await t.setWallet(target);
    step('wallet', [], walletNote ?? undefined);

    report.verify = await verifyName(env, name, t.account, target, snap, wanted);
    step('verify', [], report.verify.ok ? 'ok' : `${report.verify.mismatches.length} mismatch(es)`);
    report.status = finished ? 'already' : 'migrated';
    return report;
  } catch (err) {
    return { ...report, status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 500) };
  }
}

const treeExpiryAbi = parseAbi(['function getExpiry(uint256 anyId) view returns (uint64)']);

async function urRead(env: Env, name: string, data: ViemHex): Promise<ViemHex | null> {
  try {
    const [res] = await publicClient(env).readContract({ address: SEPOLIA.universalResolver, abi: urAbi, functionName: 'resolve', args: [dnsEncode(name), data] });
    return res;
  } catch {
    return null;
  }
}

/** Read the name back through the Universal Resolver (what everyone sees) and check the roles on its resolver. */
export async function verifyName(env: Env, name: string, account: Hex, resolver: Hex, snap: Snapshot | null, wanted: Wanted[]): Promise<{ ok: boolean; mismatches: string[] }> {
  const pc = publicClient(env);
  const node = namehash(name);
  const mismatches: string[] = [];
  const text = async (k: string) => {
    const raw = await urRead(env, name, encodeFunctionData({ abi: profileAbi, functionName: 'text', args: [node, k] }));
    return raw ? decodeFunctionResult({ abi: profileAbi, functionName: 'text', data: raw }) : null;
  };
  const resolverNow = await pc.readContract({ address: SEPOLIA.universalResolver, abi: parseAbi(['function findResolver(bytes name) view returns (address, bytes32, uint256)']), functionName: 'findResolver', args: [dnsEncode(name)] }).catch(() => null);
  if (resolverNow && !same(resolverNow[0], resolver)) mismatches.push(`the Universal Resolver finds ${resolverNow[0]}, not ${resolver}`);
  const [oddsRecord, expectedRecord] = await Promise.all([text('odds-record'), hookText(env, account)]);
  if (oddsRecord !== expectedRecord) mismatches.push(`odds-record is ${JSON.stringify(oddsRecord)}, the hook says ${JSON.stringify(expectedRecord)}`);
  if (snap) {
    await Promise.all([
      ...Object.entries(snap.texts)
        .filter(([k]) => k !== 'odds-record')
        .map(async ([k, v]) => {
          const got = await text(k);
          // A wallet may have edited its own key since: only a missing value is a fault.
          if (got === null || got === '') mismatches.push(`text ${k} is empty (was ${JSON.stringify(v.slice(0, 60))})`);
        }),
      ...Object.keys(snap.data).map(async (k) => {
        const raw = await urRead(env, name, encodeFunctionData({ abi: profileAbi, functionName: 'data', args: [node, k] }));
        const got = raw ? decodeFunctionResult({ abi: profileAbi, functionName: 'data', data: raw }) : '0x';
        if (got === '0x') mismatches.push(`data ${k} is empty`);
      }),
      ...Object.entries(snap.addrs).map(async ([c, v]) => {
        const raw = await urRead(env, name, encodeFunctionData({ abi: profileAbi, functionName: 'addr', args: [node, BigInt(c)] }));
        const got = raw ? decodeFunctionResult({ abi: profileAbi, functionName: 'addr', data: raw }) : '0x';
        if (got.toLowerCase() !== v.toLowerCase()) mismatches.push(`addr(${c}) is ${got}, was ${v}`);
      }),
    ]);
  }
  const roles = await Promise.all(wanted.map((w) => pc.readContract({ address: resolver, abi: readAbi, functionName: 'roles', args: [w.resource, w.account] })));
  wanted.forEach((w, i) => {
    if ((roles[i]! & w.bits) !== w.bits) mismatches.push(`${w.account} lacks 0x${w.bits.toString(16)} on ${w.key ?? 'root'}`);
  });
  const relayerRoles = await pc.readContract({ address: resolver, abi: readAbi, functionName: 'roles', args: [0n, relayerAccount(env).address] });
  if (relayerRoles !== 0n) mismatches.push(`the relayer still holds 0x${relayerRoles.toString(16)}`);
  return { ok: mismatches.length === 0, mismatches };
}

/** True for a value that is the zero address (used by the route to skip unwalleted rows). */
export const zeroAddress = (a: string | null | undefined): boolean => !a || isZero(a) || same(a, ZERO);
