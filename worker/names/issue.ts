// Issue a person's name <label>.odds-zzcvgh.eth on Sepolia ENSv2, signed by the relayer.
// The TypeScript twin of scripts/ens/create-agent.sh (same calls, same salts), with the
// relayer as resolver admin and the odds-record setter role granted to EnsRecordHook:
//
//   1. resolver  VerifiableFactory.deployProxy(PermissionedResolverImpl, keccak("eon:<name>:resolver"),
//                  initialize([(relayer, every setter role + admins)], [setAddress(dns, 60, user), setText(dns, "class", "Person")]))
//   2. role      resolver.grantSetterRoles(setText(dns, "odds-record" | "marked-by", ""), hook)
//   3. register  UserRegistry.register(label, user, 0x0, resolver, 0, now + 1 year)
//                (a nested name, e.g. a child agent kite.kestrel.<parent>, registers in its parent's own registry)
//   4. link      EnsRecordHook.link(user, resolver, dns)
//   5. grants    people's agents only: the agent's wallet gets the setter roles for its own keys
//                (agent-context, agent-endpoint[*], payment-preference); nothing else on its name
//   6. gas       nothing now: gas is sponsored by Privy (D50); kept so stored rows resume
//
// A stored label is the part before the parent: "quiet-otter" is quiet-otter.odds-zzcvgh.eth in the
// parent's UserRegistry; "scout.agent" is scout.agent.odds-zzcvgh.eth in the nested agent registry,
// where the network (relayer) keeps the name token and the agent holds only record-edit roles.
// Names for any wallet the Worker holds (`holder`: fleet agents, test users) also go to the
// relayer: an EIP-7702 wallet reverted when it was sent a name token. addr(60), the hook link
// and the record roles still point at the wallet.
//
// Every step first checks the chain and skips work already done, so a retry resumes.

import { encodeFunctionData, keccak256, parseAbi, toBytes, type Hex as ViemHex } from 'viem';
import { ensRecordHookAbi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import type { Hex } from '../../core/types';
import { publicClient, relayerAccount } from '../live/clients';
import { sendCalls, type Call } from '../live/tx';

export const factoryAbi = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address)',
  'function predictProxyAddress(address deployer, uint256 salt) view returns (address)',
]);

export const resolverAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function setText(bytes name, string key, string value)',
  'function setData(bytes name, string key, bytes value)',
  'function multicall(bytes[] calls) returns (bytes[] results)',
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function roles(uint256 resource, address account) view returns (uint256)',
]);

export const registryAbi = parseAbi([
  'function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)',
  'function getOwner(uint256 tokenId) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function setResolver(uint256 tokenId, address resolver)',
]);

/** Every PermissionedResolver setter role (bits 0, 4, ..., 28) plus their admin bits (<< 128). No upgrade role. */
export const RESOLVER_ROOT_ROLES = (() => {
  let m = 0n;
  for (let b = 0n; b < 32n; b += 4n) m |= 1n << b;
  return m | (m << 128n);
})();

const ROLE_SET_TEXT = 16n;
const ROLE_SET_DATA = 1n << 24n;
const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const YEAR = 365n * 24n * 3600n;

export const STEPS = ['resolver', 'role', 'register', 'link', 'grants', 'gas'] as const;
export type IssueStep = (typeof STEPS)[number];

export const fullName = (label: string, parent: string = SEPOLIA.ensParent): string => `${label}.${parent}`;

/** Text keys the record hook writes on every name: the betting record and the mark left by a callout's winner. */
export const HOOK_KEYS = ['odds-record', 'marked-by'] as const;

/** The namespace for people's agents: <leaf>.agent.<parent>, stored as the label "<leaf>.agent". */
export const AGENT_NS = 'agent';
export const agentLabel = (leaf: string): string => `${leaf}.${AGENT_NS}`;

/** Where a stored label is registered: its leaf and the UserRegistry that holds it. */
export function placeOf(label: string): { leaf: string; registry: Hex; namespaced: boolean } {
  const suffix = `.${AGENT_NS}`;
  if (label.endsWith(suffix)) return { leaf: label.slice(0, -suffix.length), registry: SEPOLIA.agentRegistry, namespaced: true };
  return { leaf: label, registry: SEPOLIA.userRegistry, namespaced: false };
}

/** Text keys a person's agent may edit on its own name (ENSIP-26), and its data key (ENSIP-31). */
export const AGENT_OWN_TEXT_KEYS = ['agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'agent-endpoint[web]'] as const;
export const AGENT_OWN_DATA_KEYS = ['payment-preference'] as const;
export const resolverSalt = (name: string): bigint => BigInt(keccak256(toBytes(`eon:${name}:resolver`)));
export const labelHash = (label: string): bigint => BigInt(keccak256(toBytes(label)));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The resolver initialize() calldata: relayer as admin, addr(60) = user and class written at deploy
 * (Person, or Agent for fleet agents and people's agents), plus any extra text records (e.g. ENSIP-26 agent-context).
 */
export function resolverInitData(admin: Hex, name: string, user: Hex, className = 'Person', texts: Record<string, string> = {}, data: Record<string, Hex> = {}): ViemHex {
  const dns = dnsEncode(name);
  return encodeFunctionData({
    abi: resolverAbi,
    functionName: 'initialize',
    args: [
      [{ account: admin, roleBitmap: RESOLVER_ROOT_ROLES }],
      [
        encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, 60n, user] }),
        encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, 'class', className] }),
        ...Object.entries(texts).map(([key, value]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, value] })),
        ...Object.entries(data).map(([key, value]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, key, value] })),
      ],
    ],
  });
}

/** Is `label` already registered under the parent (owner not zero)? */
export async function labelTakenOnChain(env: Env, label: string): Promise<boolean> {
  const place = placeOf(label);
  const owner = await publicClient(env).readContract({ address: place.registry, abi: registryAbi, functionName: 'getOwner', args: [labelHash(place.leaf)] });
  return !same(owner, ZERO);
}

export interface IssueState {
  label: string;
  address: Hex;
  resolver?: Hex | null;
  dripTx?: Hex | null;
  /** Unused since D50 (no ETH drips); kept for stored rows. */
  noDrip?: boolean;
  /** Who holds the name token (default: `address`). The relayer for wallets the Worker holds. */
  holder?: Hex;
  /** Accept an existing registration whoever holds it (fleet agents registered before D50 by their old key). */
  adopt?: boolean;
  /** ENSIP-27 class written at deploy (default "Person"; fleet agents use "Agent"). */
  className?: string;
  /** Lease length in seconds (default one year; fleet specialists get short leases the network renews). */
  leaseSeconds?: bigint;
  /** "agent" writes class=Agent instead of Person (people's agents). */
  kind?: 'person' | 'agent';
  /** Extra text records written when the resolver is deployed. */
  texts?: Record<string, string>;
  /** Data records (ENSIP-24: ENSIP-28 accounts and consent, ENSIP-31 payment preference) written at deploy. */
  data?: Record<string, Hex>;
  /** Parent name for a nested name (default: the network's parent). */
  parentName?: string;
  /** The registry the label is registered in (default: the parent's UserRegistry). */
  registry?: Hex;
}

export interface StepResult {
  step: IssueStep;
  /** Transaction hashes sent for this step (empty when it was already done). */
  txs: Hex[];
  resolver?: Hex;
  dripTx?: Hex;
}

/** Run one step for a name. Idempotent: reads the chain first. */
export async function runStep(env: Env, step: IssueStep, s: IssueState): Promise<StepResult> {
  const pc = publicClient(env);
  const relayer = relayerAccount(env);
  const name = fullName(s.label, s.parentName);
  const dns = dnsEncode(name);
  // A nested child (lineage.ts) names its registry; otherwise the label says where it lives.
  const place = s.registry ? { leaf: s.label, registry: s.registry, namespaced: false } : placeOf(s.label);
  // Names in the agent namespace stay with the network; the agent edits only its own records.
  const tokenOwner = s.holder ?? (place.namespaced ? relayer.address : s.address);
  const send = async (calls: Call[]) => (await sendCalls(env, relayer, calls)).map((t) => t.hash);

  const resolver =
    s.resolver ??
    (await pc.readContract({ address: SEPOLIA.verifiableFactory, abi: factoryAbi, functionName: 'predictProxyAddress', args: [relayer.address, resolverSalt(name)] }));

  switch (step) {
    case 'resolver': {
      const code = await pc.getCode({ address: resolver });
      if (code && code !== '0x') return { step, txs: [], resolver };
      const txs = await send([
        {
          to: SEPOLIA.verifiableFactory,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: 'deployProxy',
            args: [SEPOLIA.permissionedResolverImpl, resolverSalt(name), resolverInitData(relayer.address, name, s.address, s.className ?? (s.kind === 'agent' ? 'Agent' : 'Person'), s.texts ?? {}, s.data ?? {})],
          }),
          label: `${s.label}:resolver`,
        },
      ]);
      const after = await pc.getCode({ address: resolver });
      if (!after || after === '0x') throw new Error(`resolver missing at predicted ${resolver}`);
      return { step, txs, resolver };
    }
    case 'role': {
      const txs: Hex[] = [];
      for (const key of HOOK_KEYS) {
        const roles = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [BigInt(keccak256(toBytes(key))), SEPOLIA.ensRecordHook] });
        if ((roles & ROLE_SET_TEXT) !== 0n) continue;
        const setter = encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, ''] });
        txs.push(
          ...(await send([
            { to: resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [setter, SEPOLIA.ensRecordHook] }), label: `${s.label}:role:${key}` },
          ])),
        );
      }
      return { step, txs, resolver };
    }
    case 'register': {
      const owner = await pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getOwner', args: [labelHash(place.leaf)] });
      const txs: Hex[] = [];
      if (!same(owner, tokenOwner) && !same(owner, s.address) && !(s.adopt && !same(owner, ZERO))) {
        if (!same(owner, ZERO)) throw new Error(`${name} is already registered to ${owner}`);
        const block = await pc.getBlock();
        txs.push(
          ...(await send([
            {
              to: place.registry,
              data: encodeFunctionData({ abi: registryAbi, functionName: 'register', args: [place.leaf, tokenOwner, ZERO, resolver, 0n, block.timestamp + (s.leaseSeconds ?? YEAR)] }),
              label: `${s.label}:register`,
            },
          ])),
        );
      }
      const current = await pc.readContract({ address: place.registry, abi: registryAbi, functionName: 'getResolver', args: [place.leaf] });
      if (!same(current, resolver)) {
        txs.push(
          ...(await send([
            { to: place.registry, data: encodeFunctionData({ abi: registryAbi, functionName: 'setResolver', args: [labelHash(place.leaf), resolver] }), label: `${s.label}:setResolver` },
          ])),
        );
      }
      return { step, txs, resolver };
    }
    case 'link': {
      const [linked] = await pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'linkOf', args: [s.address] });
      if (same(linked, resolver)) return { step, txs: [], resolver };
      const txs = await send([
        { to: SEPOLIA.ensRecordHook, data: encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'link', args: [s.address, resolver, dns] }), label: `${s.label}:link` },
      ]);
      return { step, txs, resolver };
    }
    case 'grants': {
      if (s.kind !== 'agent' || !place.namespaced) return { step, txs: [], resolver };
      const want = [
        ...AGENT_OWN_TEXT_KEYS.map((key) => ({ key, bit: ROLE_SET_TEXT, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, ''] }) })),
        ...AGENT_OWN_DATA_KEYS.map((key) => ({ key, bit: ROLE_SET_DATA, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, key, '0x'] }) })),
      ];
      const have = await Promise.all(want.map((w) => pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [BigInt(keccak256(toBytes(w.key))), s.address] })));
      const missing = want.filter((w, i) => (have[i]! & w.bit) === 0n);
      if (missing.length === 0) return { step, txs: [], resolver };
      const txs = await send([
        {
          to: resolver,
          data: encodeFunctionData({
            abi: resolverAbi,
            functionName: 'multicall',
            args: [missing.map((w) => encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [w.setter, s.address] }))],
          }),
          label: `${s.label}:grants(${missing.length})`,
        },
      ]);
      return { step, txs, resolver };
    }
    case 'gas':
      // Gas is sponsored by Privy for every wallet (D50): no drip.
      return { step, txs: [], resolver };
  }
}
