// Issue a person's name <label>.oddsdesk.eth on Sepolia ENSv2, signed by the relayer.
// The TypeScript twin of scripts/ens/create-agent.sh (same calls, same salts), with the
// relayer as resolver admin and the odds-record setter role granted to EnsRecordHook:
//
//   1. resolver  VerifiableFactory.deployProxy(PermissionedResolverImpl, keccak("eon:<name>:resolver"),
//                  initialize([(relayer, every setter role + admins)], [setAddress(dns, 60, user), setText(dns, "class", "Person")]))
//   2. role      resolver.grantSetterRoles(setText(dns, "odds-record" | "marked-by", ""), hook)
//   3. register  UserRegistry.register(label, user, 0x0, resolver, 0, now + 1 year)
//                (a nested name, e.g. a child agent kite.kestrel.<parent>, registers in its parent's own registry)
//   4. link      EnsRecordHook.link(user, resolver, dns)
//   5. grants    agents: the agent's wallet gets the setter roles for its own keys (agent-context,
//                agent-endpoint[*], payment-preference), and a person's agent's PERSON gets `challenge-cap`
//                (D78: the most it may stake challenging a house agent); people: their wallet gets payment-preference
//   6. endpoints agents: the agent's OWN wallet writes agent-endpoint[mcp|a2a|web] (its own MCP server
//                /mcp/<name> and A2A card; worker/names/endpoints.ts); nothing for people
//   7. revoke    the relayer gives up every role it holds on the resolver (D63): from here on only the
//                hook (odds-record, marked-by) and the name's own wallet can write records
//   8. gas       nothing now: gas is sponsored by Privy (D50); kept so stored rows resume
//
// A stored label is the dotted path below the parent (worker/names/tree.ts): "quiet-otter" is
// quiet-otter.oddsdesk.eth in the parent's UserRegistry; "agent.leo" is leo's agent, agent.leo.oddsdesk.eth,
// in leo's own subregistry (created on first use), where the network (relayer) keeps the name token and the
// agent holds only record-edit roles.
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
import { ensureSubregistry, expiryOf, labelHash, leafOf, parentLabelOf, placeOn, saltFor } from './tree';
import { writeOwnEndpoints } from './endpoints';

export { labelHash } from './tree';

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
  'function revokeRootRoles(uint256 roleBitmap, address account) returns (bool)',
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

export const STEPS = ['resolver', 'role', 'register', 'link', 'grants', 'endpoints', 'revoke', 'gas'] as const;
export type IssueStep = (typeof STEPS)[number];

export const fullName = (label: string, parent: string = SEPOLIA.ensParent): string => `${label}.${parent}`;

/** Text keys the record hook writes on every name: the betting record and the mark left by a callout's winner. */
export const HOOK_KEYS = ['odds-record', 'marked-by'] as const;

/** A person's one agent (D62): agent.<person>.<parent>, stored as the label "agent.<person>". */
export const AGENT_NS = 'agent';
export const personAgentLabel = (person: string): string => `${AGENT_NS}.${person}`;

/** Text keys a person's agent may edit on its own name (ENSIP-26), and its data key (ENSIP-31). */
export const AGENT_OWN_TEXT_KEYS = ['agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'agent-endpoint[web]'] as const;
export const AGENT_OWN_DATA_KEYS = ['payment-preference'] as const;
/** D78: the text record a person writes on their own agent's name: the most it may stake challenging a house agent. */
export const CHALLENGE_CAP_KEY = 'challenge-cap';
export const resolverSalt = (name: string): bigint => saltFor(name, 'resolver');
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

/** Is `label` already registered (owner not zero)? A label whose parent has no subregistry yet is free. */
export async function labelTakenOnChain(env: Env, label: string): Promise<boolean> {
  const place = await placeOn(env, label);
  if (!place) return false;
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
  /** A person's agent: its own Privy server wallet's label, which writes its endpoints (`endpoints` step). */
  wallet?: string;
  /** A person's agent: its person's address, which gets the setter role for `challenge-cap` (D78). */
  owner?: Hex;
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
  const name = fullName(s.label);
  const dns = dnsEncode(name);
  const nested = s.label.includes('.');
  // Nested names stay with the network; the agent edits only its own records.
  const tokenOwner = s.holder ?? (nested ? relayer.address : s.address);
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
      const txs: Hex[] = [];
      const leaf = leafOf(s.label);
      const up = parentLabelOf(s.label);
      // A nested name lives in its parent's own subregistry, created on first use.
      let registry: Hex = SEPOLIA.userRegistry;
      if (up) {
        const sub = await ensureSubregistry(env, fullName(up));
        registry = sub.registry;
        txs.push(...sub.txs);
      }
      const owner = await pc.readContract({ address: registry, abi: registryAbi, functionName: 'getOwner', args: [labelHash(leaf)] });
      if (!same(owner, tokenOwner) && !same(owner, s.address) && !(s.adopt && !same(owner, ZERO))) {
        if (!same(owner, ZERO)) throw new Error(`${name} is already registered to ${owner}`);
        const block = await pc.getBlock();
        let expiry = block.timestamp + (s.leaseSeconds ?? YEAR);
        // A child never outlives its parent's lease.
        if (up) {
          const parentExpiry = BigInt(await expiryOf(env, fullName(up)));
          if (parentExpiry > 0n && parentExpiry < expiry) expiry = parentExpiry;
        }
        txs.push(
          ...(await send([
            {
              to: registry,
              data: encodeFunctionData({ abi: registryAbi, functionName: 'register', args: [leaf, tokenOwner, ZERO, resolver, 0n, expiry] }),
              label: `${s.label}:register`,
            },
          ])),
        );
      }
      const current = await pc.readContract({ address: registry, abi: registryAbi, functionName: 'getResolver', args: [leaf] });
      if (!same(current, resolver)) {
        txs.push(
          ...(await send([
            { to: registry, data: encodeFunctionData({ abi: registryAbi, functionName: 'setResolver', args: [labelHash(leaf), resolver] }), label: `${s.label}:setResolver` },
          ])),
        );
      }
      return { step, txs, resolver };
    }
    case 'link': {
      const txs: Hex[] = [];
      const [linked] = await pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'linkOf', args: [s.address] });
      if (!same(linked, resolver))
        txs.push(...(await send([{ to: SEPOLIA.ensRecordHook, data: encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'link', args: [s.address, resolver, dns] }), label: `${s.label}:link` }])));
      // D84: Cups names winners through the hook it was deployed with (Cups.NAMES is fixed), so a new name is linked
      // there too. That hook no longer gets settlements and holds no role on the new resolver; only its name lookup
      // is used. Best effort: a failure here never blocks issuing.
      if (SEPOLIA.previousHook) {
        try {
          const [prev] = await pc.readContract({ address: SEPOLIA.previousHook, abi: ensRecordHookAbi, functionName: 'linkOf', args: [s.address] });
          if (same(prev, ZERO))
            txs.push(...(await send([{ to: SEPOLIA.previousHook, data: encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'link', args: [s.address, resolver, dns] }), label: `${s.label}:link-previous` }])));
        } catch (err) {
          console.error(JSON.stringify({ msg: 'link on the previous hook failed', name, error: String(err).slice(0, 200) }));
        }
      }
      return { step, txs, resolver };
    }
    case 'grants': {
      // Agents edit their own context, endpoints and payment preference; people edit their payment preference.
      const textKeys: readonly string[] = s.kind === 'agent' ? AGENT_OWN_TEXT_KEYS : [];
      const want = [
        ...textKeys.map((key) => ({ key, bit: ROLE_SET_TEXT, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, ''] }) })),
        ...AGENT_OWN_DATA_KEYS.map((key) => ({ key, bit: ROLE_SET_DATA, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, key, '0x'] }) })),
      ].map((w) => ({ ...w, account: s.address }));
      // D78: the person (not the agent) writes the cap on their agent's challenges to the house.
      if (s.kind === 'agent' && s.owner)
        want.push({ key: CHALLENGE_CAP_KEY, bit: ROLE_SET_TEXT, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, CHALLENGE_CAP_KEY, ''] }), account: s.owner });
      const have = await Promise.all(want.map((w) => pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [BigInt(keccak256(toBytes(w.key))), w.account] })));
      const missing = want.filter((w, i) => (have[i]! & w.bit) === 0n);
      if (missing.length === 0) return { step, txs: [], resolver };
      const txs = await send([
        {
          to: resolver,
          data: encodeFunctionData({
            abi: resolverAbi,
            functionName: 'multicall',
            args: [missing.map((w) => encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [w.setter, w.account] }))],
          }),
          label: `${s.label}:grants(${missing.length})`,
        },
      ]);
      return { step, txs, resolver };
    }
    case 'endpoints': {
      // People's agents: their own wallet writes their endpoints (D63 rights, before the relayer leaves).
      if (s.kind !== 'agent' || !s.wallet) return { step, txs: [], resolver };
      const txs = await writeOwnEndpoints(env, { name, address: s.address, wallet: s.wallet, resolver });
      return { step, txs, resolver };
    }
    case 'revoke': {
      const txs = await revokeRelayerRoles(env, resolver, s.label);
      return { step, txs, resolver };
    }
    case 'gas':
      // Gas is sponsored by Privy for every wallet (D50): no drip.
      return { step, txs: [], resolver };
  }
}

/**
 * D63: the relayer gives up every role it holds on a resolver (root setter and admin bits). Afterwards only the
 * record hook and the keys granted per record can write. Idempotent; throws (and never works around it) if the
 * revoke itself reverts.
 */
export async function revokeRelayerRoles(env: Env, resolver: Hex, label: string): Promise<Hex[]> {
  const pc = publicClient(env);
  const relayer = relayerAccount(env);
  const have = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [0n, relayer.address] });
  if (have === 0n) return [];
  const sent = await sendCalls(env, relayer, [
    { to: resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: 'revokeRootRoles', args: [have, relayer.address] }), label: `${label}:revoke` },
  ]);
  const after = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [0n, relayer.address] });
  if (after !== 0n) throw new Error(`relayer still holds roles 0x${after.toString(16)} on ${resolver} after revoking`);
  return sent.map((t) => t.hash);
}
