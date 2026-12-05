// Who may write each ENS record on a name, read live from its resolver's
// roles, and the ERC-8004 link both ways (DATA=live, the profile's Records tab).
//
// Roles: PermissionedResolver `roles(resource, account)`. Resource 0 is the
// root (a role there counts for every key); a key's resource is
// keccak256(key). setText is bit 4, setData bit 24 (worker/names/issue.ts).
// Candidates: the network's relayer, the record hook (the settlement
// contract writes odds-record through it), the name's own wallet (its addr)
// and, for nested names, the wallet of the name one level up.
//
// ERC-8004: the name's `agent-registration[<ERC-7930 registry>][<id>]` text
// record points at an IdentityRegistry entry; the entry's tokenURI is the
// registration file, whose `name` should be this ENS name.

import { decodeFunctionResult, encodeFunctionData, keccak256, namehash, parseAbi, toBytes } from 'viem';
import type { Erc8004Link, RecordWriterAccount } from '../../core/api';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import { NETWORK_ORIGIN } from '../../core/network';
import type { Hex } from '../../core/types';
import deployment from '../../deployments/sepolia.json';
import { agentRegistrationKey } from '../agents/records';
import { registrationDoc } from '../agents/routes';
import { publicClient, relayerAccount } from './clients';

const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const recordAbi = parseAbi(['function addr(bytes32 node) view returns (address)', 'function text(bytes32 node, string key) view returns (string)']);
const rolesAbi = parseAbi(['function roles(uint256 resource, address account) view returns (uint256)']);
const identityAbi = parseAbi(['function tokenURI(uint256 tokenId) view returns (string)']);

const SET_TEXT = 1n << 4n;
const SET_DATA = 1n << 24n;
const ZERO = /^0x0{40}$/i;
const IDENTITY_REGISTRY = deployment.erc8004.identityRegistry as Hex;
const PARENT = SEPOLIA.ensParent;

/** The name one level up, when it is still under the parent (a nested name); else null. */
export function nameAbove(name: string): string | null {
  const up = name.slice(name.indexOf('.') + 1);
  return up !== PARENT && up.endsWith(`.${PARENT}`) ? up : null;
}

type Read = { status: 'success'; result: unknown } | { status: 'failure'; error: Error };

/** addr(60) and the resolver of each name, through the Universal Resolver, in one multicall. */
async function addrsAndResolvers(env: Env, names: string[]): Promise<Array<{ addr: Hex | null; resolver: Hex | null }>> {
  const res = (await publicClient(env).multicall({
    allowFailure: true,
    contracts: names.map((n) => ({
      address: SEPOLIA.universalResolver,
      abi: urAbi,
      functionName: 'resolve' as const,
      args: [dnsEncode(n), encodeFunctionData({ abi: recordAbi, functionName: 'addr', args: [namehash(n)] })] as const,
    })),
  })) as Read[];
  return res.map((r) => {
    if (r.status !== 'success') return { addr: null, resolver: null };
    const [data, resolver] = r.result as [Hex, Hex];
    const addr = decodeFunctionResult({ abi: recordAbi, functionName: 'addr', data });
    return { addr: ZERO.test(addr) ? null : addr, resolver: ZERO.test(resolver) ? null : resolver };
  });
}

/**
 * Who holds the setter role for each key on `name`'s resolver. Keys are the
 * records shown, with their kind (text or data). Returns null when the name
 * has no resolver or the reads fail.
 */
export async function recordWriters(
  env: Env,
  name: string,
  keys: Array<{ key: string; kind: 'text' | 'data' }>,
): Promise<{ resolver: Hex; writers: Record<string, RecordWriterAccount[]> } | null> {
  if (keys.length === 0) return null;
  const above = nameAbove(name);
  const [own, up] = await addrsAndResolvers(env, above ? [name, above] : [name]);
  const resolver = own?.resolver;
  if (!resolver) return null;

  const candidates: RecordWriterAccount[] = [];
  try {
    candidates.push({ who: 'relayer', address: relayerAccount(env).address });
  } catch {
    // no relayer key in this environment: leave it out
  }
  candidates.push({ who: 'hook', address: SEPOLIA.ensRecordHook });
  if (own?.addr) candidates.push({ who: 'self', address: own.addr });
  if (up?.addr) candidates.push({ who: 'parent', address: up.addr });

  // One multicall: each candidate's root roles, then its roles on each key.
  const resources = [0n, ...keys.map((k) => BigInt(keccak256(toBytes(k.key))))];
  const calls = candidates.flatMap((c) => resources.map((r) => ({ address: resolver, abi: rolesAbi, functionName: 'roles' as const, args: [r, c.address] as const })));
  const got = (await publicClient(env).multicall({ allowFailure: true, contracts: calls })) as Read[];
  const role = (ci: number, ri: number): bigint => {
    const r = got[ci * resources.length + ri];
    return r?.status === 'success' ? (r.result as bigint) : 0n;
  };

  const writers: Record<string, RecordWriterAccount[]> = {};
  keys.forEach((k, ki) => {
    const bit = k.kind === 'data' ? SET_DATA : SET_TEXT;
    writers[k.key] = candidates.filter((_, ci) => ((role(ci, 0) | role(ci, ki + 1)) & bit) !== 0n);
  });
  return { resolver, writers };
}

/** ERC-8004 agent ids this name may have: from deployments/sepolia.json, then from our own registration file. */
async function candidateIds(env: Env, name: string): Promise<string[]> {
  const ids = new Set<string>();
  for (const a of Object.values(deployment.agents as Record<string, { name?: string; erc8004AgentId?: number }>)) {
    if (a.name === name && a.erc8004AgentId) ids.add(String(a.erc8004AgentId));
  }
  if (ids.size === 0) {
    // Our own file, by the labels the route may be keyed by: the name's first label or its whole own part.
    const own = name.endsWith(`.${PARENT}`) ? name.slice(0, -PARENT.length - 1) : name;
    for (const label of new Set([own.replace(/\./g, '-'), own.split('.')[0]!])) {
      const doc = await ownRegistration(env, label);
      const regs = (doc?.registrations ?? []) as Array<{ agentId?: number | string; agentRegistry?: string }>;
      for (const r of regs) if (r.agentId !== undefined && r.agentRegistry?.toLowerCase().endsWith(IDENTITY_REGISTRY.toLowerCase())) ids.add(String(r.agentId));
      if (ids.size) break;
    }
  }
  return [...ids];
}

/** Our own registration file, from the route handler (no fetch to ourselves). */
async function ownRegistration(env: Env, label: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await registrationDoc(env, label);
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The `name` field of a registration file: our own via the route handler, anyone else's by fetch (3 s). */
async function fileName(env: Env, url: string): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const own = new URL(NETWORK_ORIGIN);
  const m = /^\/agents\/([^/]+)\/registration\.json$/.exec(u.pathname);
  if (u.host === own.host && m) {
    const doc = await ownRegistration(env, decodeURIComponent(m[1]!));
    return typeof doc?.name === 'string' ? doc.name : null;
  }
  if (u.protocol !== 'https:') return null;
  try {
    const res = await fetch(u, { signal: AbortSignal.timeout(3_000), headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const doc = (await res.json()) as { name?: unknown };
    return typeof doc.name === 'string' ? doc.name : null;
  } catch {
    return null;
  }
}

/** The ERC-8004 link for `name`, when its ENS record names a registry entry. */
export async function erc8004Link(env: Env, name: string): Promise<Erc8004Link | undefined> {
  const ids = await candidateIds(env, name);
  if (ids.length === 0) return undefined;
  const node = namehash(name);
  const calls = ids.flatMap((id) => [
    {
      address: SEPOLIA.universalResolver,
      abi: urAbi,
      functionName: 'resolve' as const,
      args: [dnsEncode(name), encodeFunctionData({ abi: recordAbi, functionName: 'text', args: [node, agentRegistrationKey(SEPOLIA.chainId, IDENTITY_REGISTRY, id)] })] as const,
    },
    { address: IDENTITY_REGISTRY, abi: identityAbi, functionName: 'tokenURI' as const, args: [BigInt(id)] as const },
  ]);
  const got = (await publicClient(env).multicall({ allowFailure: true, contracts: calls as never })) as Read[];
  for (let i = 0; i < ids.length; i++) {
    const rec = got[i * 2];
    const uri = got[i * 2 + 1];
    if (rec?.status !== 'success') continue;
    const value = decodeFunctionResult({ abi: recordAbi, functionName: 'text', data: (rec.result as [Hex, Hex])[0] });
    if (!value) continue; // the ENS name does not link this entry
    const fileUrl = uri?.status === 'success' ? String(uri.result) : '';
    const fname = fileUrl ? await fileName(env, fileUrl) : null;
    return { agentId: ids[i]!, registry: IDENTITY_REGISTRY, fileUrl, fileName: fname, linked: fname === name };
  }
  return undefined;
}
