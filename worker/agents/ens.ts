// An agent's ENS name and records on Sepolia, step by step, signed by the
// relayer (registry operator, hook owner, resolver admin) and by the agent's
// own Privy server wallet (sponsored gas, D50) for the records it is allowed to
// edit. The subname itself is issued with the same steps as people's names
// (worker/names/issue.ts), with class "Agent" and a short lease; the relayer
// holds the name token, the agent's wallet holds only record roles. Every step
// reads the chain first, so a retry resumes.
//
//   gas        nothing: gas is sponsored (kept so stored rows resume)
//   fund       spawned agents: USDC from the house agent
//   erc8004    IdentityRegistry.register(agentURI) from the agent's wallet (ERC-8004)
//   resolver   its own PermissionedResolver (issue.ts)
//   role       odds-record setter role for EnsRecordHook (issue.ts)
//   register   the subname, leased to the agent (issue.ts)
//   link       EnsRecordHook.link(agent, resolver, dnsName) (issue.ts)
//   records    the network's records, in one resolver multicall
//   grants     setter roles: the agent's own keys to the agent; `settings` to its parent (the desk for a
//              department, the department for a worker, D74)
//   agent      the agent's wallet writes its context, endpoints and payment preference
//   job        a worker's department writes its job on `settings` from the department's own wallet (D74)
//   sync       EnsRecordHook.sync(agent) writes the first odds-record
//   revoke     the relayer gives up every role it holds on the resolver (D63), always
//   verify     read back every record through the Universal Resolver, plus role checks by eth_call
//
// Labels are the dotted path below the parent (D62): "agent" is the desk agent, "targets.agent" a
// specialist registered in agent.oddsdesk.eth's own subregistry, "eth-dips.targets.agent" its child.

import {
  decodeAbiParameters,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  namehash,
  parseAbi,
  recoverTypedDataAddress,
  toBytes,
  type Hex as ViemHex,
} from 'viem';
import { ensRecordHookAbi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import type { Hex } from '../../core/types';
import deployment from '../../deployments/sepolia.json';
import { publicClient, relayerAccount } from '../live/clients';
import { sendCalls, type Call } from '../live/tx';
import { agentWallet, allowWorkerRecords, sendFrom, signTypedData, type ServerWallet } from '../wallets';
import { labelHash, registryAbi as issueRegistryAbi, resolverAbi as issueResolverAbi, revokeRelayerRoles, runStep } from '../names/issue';
import { expiryOf, parentLabelOf, placeOn } from '../names/tree';
import {
  AGENT_DATA_KEYS,
  AGENT_TEXT_KEYS,
  MODEL_KEY,
  CONSENT_FOR,
  agentRecords,
  consentTypedData,
  type AgentIdentity,
  type AgentSettings,
  registrationUrl,
  type RecordSpec,
} from './records';
import { HOUSE_LABEL, SPAWN_FUNDING, SPECIALIST_LEASE_S, agentContext, fullName } from './roster';
import { roleOfLabel } from './jobs';

/** D74: the desk and its departments are permanent: a year's lease, renewed whatever their record. */
export const PERMANENT_LEASE_S = 365n * 24n * 3600n;
export const isPermanent = (label: string): boolean => {
  const r = roleOfLabel(label);
  return r === 'desk' || r === 'department';
};

export const IDENTITY_REGISTRY = deployment.erc8004.identityRegistry as Hex;
export const CHAIN_ID = 11155111;

export const resolverAbi = [
  ...issueResolverAbi,
  ...parseAbi([
    'function setData(bytes name, string key, bytes value)',
    'function multicall(bytes[] calls) returns (bytes[] results)',
  ]),
] as const;

export const registryAbi = [
  ...issueRegistryAbi,
  ...parseAbi([
    'function getExpiry(uint256 anyId) view returns (uint64)',
    'function renew(uint256 anyId, uint64 newExpiry)',
    'function unregister(uint256 anyId)',
  ]),
] as const;

export const identityAbi = parseAbi([
  'function register(string agentURI) returns (uint256 agentId)',
  'function balanceOf(address owner) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  // IdentityRegistryUpgradeable 2.0.0 (Sepolia, verified source): the owner, an approved operator or the approved address.
  'function setAgentURI(uint256 agentId, string newURI)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
]);

const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const readAbi = parseAbi([
  'function text(bytes32 node, string key) view returns (string)',
  'function data(bytes32 node, string key) view returns (bytes)',
  'function addr(bytes32 node) view returns (address)',
]);

export const ROLE_SET_TEXT = 1n << 4n;
export const ROLE_SET_DATA = 1n << 24n;
const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const resource = (key: string) => BigInt(keccak256(toBytes(key)));

export const PROVISION_STEPS = ['gas', 'fund', 'erc8004', 'resolver', 'role', 'register', 'link', 'records', 'grants', 'agent', 'job', 'sync', 'revoke', 'verify'] as const;
export type ProvisionStep = (typeof PROVISION_STEPS)[number];

/** What the Agents object stores per agent while provisioning. */
export interface ProvisionState {
  label: string;
  index: number;
  settings: AgentSettings;
  parent: string | null;
  topic: string;
  resolver: Hex | null;
  agentId: string | null;
  /** True for agents spawned at run time (funded by the house, short lease). */
  spawned: boolean;
  /** A child an agent spawned: the thesis its parent wrote, stored as the `thesis` text record. */
  thesis?: string;
  /** D63: kept for stored rows; since the xrp-levels fix the relayer always gives up its roles at the end of issuing. */
  handover?: boolean;
  /** D67: an agent born at an evolution review carries its model ("glm-5.3 · low") as the `agent-model` record. */
  model?: string;
  /** D74: a worker's job line (formatJob), written by its department on `settings`. */
  job?: string;
}

export interface ProvisionResult {
  txs: Hex[];
  resolver?: Hex;
  agentId?: string;
  /** For `verify`: the read-back report. */
  report?: VerifyReport;
  /** Why a step was passed without its writes (a name revived on a resolver where the relayer holds no role). */
  note?: string;
}

/** The roles the relayer holds on a resolver (0n once it gave them up, D63). */
async function relayerRoles(env: Env, resolver: Hex): Promise<bigint> {
  return publicClient(env).readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [0n, relayerAccount(env).address] });
}

const keyOf = (r: RecordSpec) => (r.kind === 'addr' ? 'addr(60)' : r.key);

export function identityOf(address: Hex, s: ProvisionState, consent?: { expiresAt: bigint; signature: Hex }): AgentIdentity {
  return {
    name: fullName(s.label),
    address,
    context: agentContext({ label: s.label, settings: s.settings, topic: s.topic, parent: s.parent }) + (s.model ? `\nmodel: ${s.model}` : ''),
    settings: s.settings,
    parent: s.parent ? fullName(s.parent) : null,
    ...(s.thesis ? { thesis: s.thesis } : {}),
    ...(s.agentId ? { registration: { chainId: CHAIN_ID, registry: IDENTITY_REGISTRY, agentId: BigInt(s.agentId) } } : {}),
    ...(consent ? { consent } : {}),
    ...(s.model ? { model: s.model } : {}),
    ...(s.job ? { job: s.job } : {}),
    usdc: { chainId: CHAIN_ID, token: SEPOLIA.usdc },
  };
}

/** The agent's EIP-712 consent (ENSIP-28) to being listed on its own name, signed by its Privy server wallet. */
export async function signConsent(env: Env, wallet: ServerWallet, s: ProvisionState, nowS: bigint): Promise<{ expiresAt: bigint; signature: Hex }> {
  const expiresAt = nowS + CONSENT_FOR;
  const typed = consentTypedData(fullName(s.label), CHAIN_ID, CHAIN_ID, wallet.address, expiresAt);
  const signature = await signTypedData(env, wallet, typed);
  const signer = await recoverTypedDataAddress({ ...typed, signature });
  if (!same(signer, wallet.address)) throw new Error(`consent signature recovers to ${signer}, not ${wallet.address}`);
  return { expiresAt, signature };
}

// ---- reads through the Universal Resolver ------------------------------------------------

async function urCall(env: Env, name: string, data: ViemHex): Promise<ViemHex | null> {
  try {
    const [res] = await publicClient(env).readContract({ address: SEPOLIA.universalResolver, abi: urAbi, functionName: 'resolve', args: [dnsEncode(name), data] });
    return res;
  } catch {
    return null; // not resolvable (no resolver, unregistered)
  }
}

/** Read one record (as RecordSpec describes it) through the Universal Resolver. Null when unresolvable. */
export async function readRecord(env: Env, name: string, r: Pick<RecordSpec, 'kind'> & { key?: string }): Promise<string | null> {
  const node = namehash(name);
  if (r.kind === 'addr') {
    const raw = await urCall(env, name, encodeFunctionData({ abi: readAbi, functionName: 'addr', args: [node] }));
    return raw ? decodeFunctionResult({ abi: readAbi, functionName: 'addr', data: raw }) : null;
  }
  const fn = r.kind === 'text' ? 'text' : 'data';
  const raw = await urCall(env, name, encodeFunctionData({ abi: readAbi, functionName: fn, args: [node, r.key!] }));
  if (!raw) return null;
  return decodeFunctionResult({ abi: readAbi, functionName: fn, data: raw }) as string;
}

// agent-context is the agent's own words once written (rewrite_charter, its model line): any text there counts.
const matches = (r: RecordSpec, got: string | null) =>
  got !== null && (r.kind === 'text' ? got === r.value || (r.key === 'agent-context' && got.trim() !== '') : same(got, r.value));

function setterCall(dns: Hex, r: RecordSpec): ViemHex {
  if (r.kind === 'text') return encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, r.key, r.value] });
  if (r.kind === 'data') return encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, r.key, r.value] });
  return encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, 60n, r.value] });
}

// ---- registry state (records alone are not trusted: an expired name's records still resolve) --------

export interface RegistryState {
  owner: Hex;
  expiry: number;
  resolver: Hex;
  /** Registered, unexpired and owned. */
  live: boolean;
}

export async function registryState(env: Env, label: string): Promise<RegistryState> {
  const pc = publicClient(env);
  const place = await placeOn(env, label);
  // A level above it is missing (its parent's lease lapsed or was never issued): the name does not resolve.
  if (!place) return { owner: ZERO, expiry: 0, resolver: ZERO, live: false };
  const id = labelHash(place.leaf);
  const [owner, expiry, resolver] = await Promise.all([
    pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getOwner', args: [id] }),
    pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getExpiry', args: [id] }),
    pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getResolver', args: [place.leaf] }),
  ]);
  const exp = Number(expiry);
  return { owner, expiry: exp, resolver, live: !same(owner, ZERO) && exp * 1000 > Date.now() };
}

/**
 * Renew an agent's lease to now + lease, capped at its parent's lease (a child never outlives its parent).
 * The relayer holds ROLE_RENEW in every fleet registry. Null when the cap leaves nothing to extend.
 */
export async function renewLease(env: Env, label: string, leaseS = isPermanent(label) ? PERMANENT_LEASE_S : SPECIALIST_LEASE_S): Promise<Hex | null> {
  const place = await placeOn(env, label);
  if (!place) throw new Error(`${fullName(label)}: a name above it is not registered`);
  const pc = publicClient(env);
  const block = await pc.getBlock();
  let expiry = block.timestamp + leaseS;
  const up = parentLabelOf(label);
  if (up) {
    const parentExpiry = BigInt(await expiryOf(env, fullName(up)));
    if (parentExpiry < expiry) expiry = parentExpiry;
  }
  const current = await pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getExpiry', args: [labelHash(place.leaf)] });
  if (expiry <= current) return null;
  const [tx] = await sendCalls(env, relayerAccount(env), [
    { to: place.registry, data: encodeFunctionData({ abi: registryAbi, functionName: 'renew', args: [labelHash(place.leaf), expiry] }), label: `${label}:renew` },
  ]);
  return tx!.hash;
}

/** Unregister a pruned agent's name in its own registry (clears its resolver pointer; expiry becomes now). */
export async function unregisterName(env: Env, label: string): Promise<Hex> {
  const place = await placeOn(env, label);
  if (!place) throw new Error(`${fullName(label)}: a name above it is not registered`);
  const [tx] = await sendCalls(env, relayerAccount(env), [
    { to: place.registry, data: encodeFunctionData({ abi: registryAbi, functionName: 'unregister', args: [labelHash(place.leaf)] }), label: `${label}:unregister` },
  ]);
  return tx!.hash;
}

// ---- provisioning steps ------------------------------------------------------------------------

export async function provisionStep(env: Env, step: ProvisionStep, s: ProvisionState): Promise<ProvisionResult> {
  const pc = publicClient(env);
  const relayer = relayerAccount(env);
  const name = fullName(s.label);
  const dns = dnsEncode(name);
  const isHouse = s.label === HOUSE_LABEL;
  const relay = async (calls: Call[]) => (await sendCalls(env, relayer, calls)).map((t) => t.hash);
  // The resolver this row deployed, else the one derived from its name (issue.ts predicts it).
  const resolver = s.resolver;
  // The agent's Privy server wallet; its policy pins its own resolver once there is one.
  const agent = await agentWallet(env, s.label, resolver, s.parent);
  const asAgent = async (calls: Call[]) => (await sendFrom(env, agent, calls)).map((t) => t.hash);
  const issue = {
    label: s.label,
    address: agent.address,
    holder: relayer.address,
    adopt: true,
    resolver,
    noDrip: true,
    className: 'Agent',
    leaseSeconds: isPermanent(s.label) ? PERMANENT_LEASE_S : SPECIALIST_LEASE_S,
  };

  switch (step) {
    case 'gas':
      return { txs: [] }; // sponsored by Privy (D50)
    case 'fund': {
      if (isHouse) return { txs: [] };
      const bal = await pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [agent.address] });
      if (bal >= SPAWN_FUNDING / 2n) return { txs: [] };
      const house = await agentWallet(env, HOUSE_LABEL);
      const txs = (
        await sendFrom(env, house, [{ to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [agent.address, SPAWN_FUNDING] }), label: `${s.label}:fund` }])
      ).map((t) => t.hash);
      return { txs };
    }
    case 'erc8004': {
      if (s.agentId) return { txs: [], agentId: s.agentId };
      const txs = await asAgent([
        { to: IDENTITY_REGISTRY, data: encodeFunctionData({ abi: identityAbi, functionName: 'register', args: [registrationUrl(s.label)] }), label: `${s.label}:erc8004` },
      ]);
      const receipt = await pc.getTransactionReceipt({ hash: txs[0]! });
      for (const log of receipt.logs) {
        if (!same(log.address, IDENTITY_REGISTRY)) continue;
        try {
          const ev = decodeEventLog({ abi: identityAbi, topics: log.topics as [ViemHex, ...ViemHex[]], data: log.data });
          if (ev.eventName === 'Registered') return { txs, agentId: ev.args.agentId.toString() };
        } catch {
          /* another event */
        }
      }
      throw new Error('ERC-8004 register: no Registered event in the receipt');
    }
    case 'resolver':
    case 'role':
    case 'register':
    case 'link': {
      const r = await runStep(env, step, issue);
      return { txs: r.txs, ...(r.resolver ? { resolver: r.resolver } : {}) };
    }
    case 'records':
    case 'agent': {
      if (!resolver) throw new Error('no resolver yet');
      const nowS = BigInt(Math.floor(Date.now() / 1000));
      // Keep a still-valid consent rather than re-signing on every retry.
      const consent = await currentConsent(env, agent, s, nowS);
      const wanted = agentRecords(identityOf(agent.address, s, consent)).filter((r) => r.writer === (step === 'records' ? 'network' : 'agent'));
      const reads = await Promise.all(wanted.map((r) => readRecord(env, name, r)));
      let missing = wanted.filter((r, i) => !matches(r, reads[i]!));
      if (missing.length === 0) return { txs: [], resolver };
      let note: string | undefined;
      if (step === 'records' && (await relayerRoles(env, resolver)) === 0n && (await readRecord(env, name, { kind: 'addr' }))) {
        // A name revived on its old resolver (targets.agent, versus.agent): it already resolves with the records an
        // earlier issue wrote, and the relayer gave up its roles there (D63), so it can write nothing more. Done.
        return { txs: [], resolver, note: `${name} already resolves and the relayer holds no role on its resolver; left as they are: ${missing.map(keyOf).join(', ')}` };
      }
      if (step === 'agent') {
        // Only what the agent's own key may still write (a revived name keeps the roles its old issue granted).
        const ok = await Promise.all(missing.map((r) => canSet(env, resolver, agent.address, setterCall(dns, r))));
        const blocked = missing.filter((_, i) => !ok[i]);
        missing = missing.filter((_, i) => ok[i]);
        if (blocked.length) note = `${name}: its own key holds no role for ${blocked.map(keyOf).join(', ')} on its resolver, so those stay as they are`;
        if (missing.length === 0) return { txs: [], resolver, ...(note ? { note } : {}) };
      }
      const call: Call = {
        to: resolver,
        data: encodeFunctionData({ abi: resolverAbi, functionName: 'multicall', args: [missing.map((r) => setterCall(dns, r))] }),
        label: `${s.label}:${step}(${missing.length})`,
      };
      return { txs: step === 'records' ? await relay([call]) : await asAgent([call]), resolver, ...(note ? { note } : {}) };
    }
    case 'grants': {
      if (!resolver) throw new Error('no resolver yet');
      const want: Array<{ setter: ViemHex; account: Hex; key: string; bit: bigint }> = [
        ...[...AGENT_TEXT_KEYS, ...(s.model ? [MODEL_KEY] : [])].map((key) => ({ key, bit: ROLE_SET_TEXT, account: agent.address, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, ''] }) })),
        ...AGENT_DATA_KEYS.map((key) => ({ key, bit: ROLE_SET_DATA, account: agent.address, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, key, '0x'] }) })),
      ];
      if (!isHouse) {
        // Agents share rights (D74): the parent edits its child's settings: the desk a department's, a department
        // its worker's (the job it writes in the `job` step).
        const holder = (await agentWallet(env, s.parent ?? HOUSE_LABEL)).address;
        want.push({ key: 'settings', bit: ROLE_SET_TEXT, account: holder, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, 'settings', ''] }) });
      }
      const have = await Promise.all(want.map((w) => pc.readContract({ address: resolver!, abi: resolverAbi, functionName: 'roles', args: [resource(w.key), w.account] })));
      const missing = want.filter((w, i) => (have[i]! & w.bit) === 0n);
      if (missing.length === 0) return { txs: [], resolver };
      if ((await relayerRoles(env, resolver)) === 0n) {
        // Nobody can grant on this resolver any more (the relayer gave up its admin roles, D63): pass with a note.
        return { txs: [], resolver, note: `${name}: the relayer holds no role on its resolver, so it can't grant ${missing.map((w) => `${w.key} to ${w.account.slice(0, 8)}…`).join(', ')}` };
      }
      return {
        txs: await relay([
          {
            to: resolver,
            data: encodeFunctionData({
              abi: resolverAbi,
              functionName: 'multicall',
              args: [missing.map((w) => encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [w.setter, w.account] }))],
            }),
            label: `${s.label}:grants(${missing.length})`,
          },
        ]),
        resolver,
      };
    }
    case 'job': {
      // D74: the department writes the job onto its worker's name, from its own wallet (it holds `settings` there).
      if (!s.job || !s.parent) return { txs: [] };
      if (!resolver) throw new Error('no resolver yet');
      const have = await readRecord(env, name, { kind: 'text', key: 'settings' });
      if (have === s.job) return { txs: [], resolver };
      await allowWorkerRecords(env, s.parent, resolver);
      const dept = await agentWallet(env, s.parent);
      const txs = (
        await sendFrom(env, dept, [{ to: resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, 'settings', s.job] }), label: `${s.label}:job` }])
      ).map((t) => t.hash);
      return { txs, resolver };
    }
    case 'sync': {
      const rec = await readRecord(env, name, { kind: 'text', key: 'odds-record' });
      if (rec) return { txs: [] };
      return { txs: await relay([{ to: SEPOLIA.ensRecordHook, data: encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'sync', args: [agent.address] }), label: `${s.label}:sync` }]) };
    }
    case 'revoke': {
      // D63, always: issuing ends with the relayer holding no role on the name's resolver (xrp-levels.closing was
      // issued while this step was still gated on a rollout flag, and kept the relayer's roles).
      if (!resolver) throw new Error('no resolver yet');
      return { txs: await revokeRelayerRoles(env, resolver, s.label), resolver };
    }
    case 'verify': {
      return { txs: [], report: await verifyAgent(env, s, agent) };
    }
  }
}

/** The consent already on the name if it is still good for 30 days, else a fresh one. */
async function currentConsent(env: Env, wallet: ServerWallet, s: ProvisionState, nowS: bigint): Promise<{ expiresAt: bigint; signature: Hex }> {
  const agent = wallet.address;
  const raw = await readRecord(env, fullName(s.label), { kind: 'data', key: `accounts[${CHAIN_ID}][${agent.toLowerCase()}]` });
  if (raw && raw !== '0x') {
    try {
      const [expiresAt, signature] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], raw as ViemHex);
      const signer = await recoverTypedDataAddress({ ...consentTypedData(fullName(s.label), CHAIN_ID, CHAIN_ID, agent, expiresAt), signature });
      if (same(signer, agent) && expiresAt > nowS + 30n * 86400n) return { expiresAt, signature };
    } catch {
      /* re-sign */
    }
  }
  return signConsent(env, wallet, s, nowS);
}

// ---- verification ---------------------------------------------------------------------------------

export interface VerifyReport {
  name: string;
  at: number;
  registry: RegistryState;
  records: Array<{ key: string; writer: string; ok: boolean; value: string | null }>;
  /** Consent recovers to the agent's address. */
  consentOk: boolean;
  /** eth_call simulations of writes from the agent's key (and its parent's key for `settings`). */
  roles: Array<{ who: string; key: string; allowed: boolean; expected: boolean }>;
  oddsRecord: string | null;
  ok: boolean;
}

/** Would this setter call from `from` succeed on the resolver now (eth_call)? */
async function canSet(env: Env, resolver: Hex, from: Hex, data: ViemHex): Promise<boolean> {
  try {
    await publicClient(env).call({ account: from, to: resolver, data });
    return true;
  } catch {
    return false;
  }
}

async function canWrite(env: Env, resolver: Hex, from: Hex, dns: Hex, key: string): Promise<boolean> {
  try {
    await publicClient(env).call({ account: from, to: resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, 'probe'] }) });
    return true;
  } catch {
    return false;
  }
}

export async function verifyAgent(env: Env, s: ProvisionState, wallet?: ServerWallet): Promise<VerifyReport> {
  const name = fullName(s.label);
  const dns = dnsEncode(name);
  const w = wallet ?? (await agentWallet(env, s.label));
  const agent = w.address;
  const registry = await registryState(env, s.label);
  const nowS = BigInt(Math.floor(Date.now() / 1000));
  const consent = await currentConsent(env, w, s, nowS);
  const wanted = agentRecords(identityOf(agent, s, consent));
  const reads = await Promise.all(wanted.map((r) => readRecord(env, name, r)));
  const records = wanted.map((r, i) => ({ key: r.kind === 'addr' ? 'addr(60)' : r.key, writer: r.writer, ok: matches(r, reads[i]!), value: reads[i]! }));
  const consentOk = same(await recoverTypedDataAddress({ ...consentTypedData(name, CHAIN_ID, CHAIN_ID, agent, consent.expiresAt), signature: consent.signature }), agent);
  const resolver = registry.resolver;
  const relayer = relayerAccount(env).address;
  const checks: Array<{ who: string; from: Hex; key: string; expected: boolean }> = [
    // D63: once issued, the relayer can write nothing on the name.
    { who: 'relayer', from: relayer, key: 'odds-record', expected: false },
    { who: 'relayer', from: relayer, key: 'agent-context', expected: false },
    { who: 'relayer', from: relayer, key: 'class', expected: false },
    { who: 'relayer', from: relayer, key: 'settings', expected: false },
    { who: 'agent', from: agent, key: 'agent-context', expected: true },
    { who: 'agent', from: agent, key: 'agent-endpoint[mcp]', expected: true },
    { who: 'agent', from: agent, key: 'odds-record', expected: false },
    { who: 'agent', from: agent, key: 'settings', expected: false },
    { who: 'agent', from: agent, key: 'class', expected: false },
    { who: 'hook', from: SEPOLIA.ensRecordHook, key: 'odds-record', expected: true },
    { who: 'hook', from: SEPOLIA.ensRecordHook, key: 'agent-context', expected: false },
  ];
  if (s.label !== HOUSE_LABEL) {
    const holder = (await agentWallet(env, s.parent ?? HOUSE_LABEL)).address;
    const who = s.parent && s.parent !== HOUSE_LABEL ? `parent ${fullName(s.parent)}` : 'desk agent';
    checks.push({ who, from: holder, key: 'settings', expected: true }, { who, from: holder, key: 'odds-record', expected: false });
  }
  const roles = await Promise.all(checks.map(async (c) => ({ who: c.who, key: c.key, expected: c.expected, allowed: same(resolver, ZERO) ? false : await canWrite(env, resolver, c.from, dns, c.key) })));
  const oddsRecord = await readRecord(env, name, { kind: 'text', key: 'odds-record' });
  return {
    name,
    at: Date.now(),
    registry,
    records,
    consentOk,
    roles,
    oddsRecord,
    ok: registry.live && records.every((r) => r.ok) && consentOk && roles.every((r) => r.allowed === r.expected),
  };
}
