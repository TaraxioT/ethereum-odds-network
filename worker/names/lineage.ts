// Lineage: a spawned child agent is a real nested ENS name in its parent's own subregistry, e.g.
// kite.kestrel.odds-zzcvgh.eth, with its own resolver (decision D53).
//
//   1. subregistry  if the parent has none: VerifiableFactory.deployProxy(UserRegistryImpl, keccak("eon:<parent>:registry"),
//                     initialize([(relayer, REGISTRAR|UNREGISTER|RENEW|SET_SUBREGISTRY|SET_RESOLVER + admins)]))
//                   then <parent's registry>.setSubregistry(labelhash(parent label), registry)
//                   (the relayer holds root ROLE_SET_SUBREGISTRY on the network's registry; no ROLE_UPGRADE anywhere)
//   2. the child    the same steps as any name (worker/names/issue.ts): its own resolver with class=Agent,
//                   parent and thesis written at deploy, the hook's odds-record and marked-by roles, registered
//                   in the parent's subregistry, linked in the record hook.
//
// A child lives only as long as its parent: when the parent's lease lapses, the parent's subregistry stops
// resolving and so does every name under it (checked on Sepolia, docs/10-findings.md).
//
// The agent mind calls `issueChildName`; it is idempotent (every step reads the chain first), so a retry resumes.

import { encodeFunctionData, keccak256, parseAbi, toBytes } from 'viem';
import { SEPOLIA } from '../../core/chain';
import type { LineageNode } from '../../core/grid';
import type { Hex } from '../../core/types';
import { publicClient, relayerAccount } from '../live/clients';
import { parseOddsRecord } from '../live/decode';
import { ensAddress, ensText } from '../live/ens';
import { sendCalls } from '../live/tx';
import { factoryAbi, fullName, labelHash, runStep, STEPS, type IssueState, type StepResult } from './issue';
import { sanitizeLabel } from './label';

const subregistryAbi = parseAbi([
  'function getSubregistry(string label) view returns (address)',
  'function setSubregistry(uint256 anyId, address registry)',
  'function initialize((address account, uint256 roleBitmap)[] grants)',
  'function getExpiry(uint256 anyId) view returns (uint64)',
]);

const ZERO = /^0x0{40}$/i;
/** REGISTRAR(0) UNREGISTER(12) RENEW(16) SET_SUBREGISTRY(20) SET_RESOLVER(24), each with its admin. No UPGRADE. */
export const CHILD_REGISTRY_ROLES = (() => {
  const m = [0n, 12n, 16n, 20n, 24n].reduce((acc, b) => acc | (1n << b), 0n);
  return m | (m << 128n);
})();

/** Labels of `name` below the network's parent, outermost first: "kite.kestrel.<parent>" -> ["kestrel", "kite"]. */
export function labelsBelowParent(name: string): string[] {
  const suffix = `.${SEPOLIA.ensParent}`;
  if (!name.endsWith(suffix)) throw new Error(`${name} is not under ${SEPOLIA.ensParent}`);
  return name.slice(0, -suffix.length).split('.').reverse();
}

/** The registry `name` is registered in (walks subregistries down from the network's registry). */
export async function registryOf(env: Env, name: string): Promise<Hex> {
  const labels = labelsBelowParent(name);
  let registry: Hex = SEPOLIA.userRegistry;
  for (const label of labels.slice(0, -1)) {
    const sub = await publicClient(env).readContract({ address: registry, abi: subregistryAbi, functionName: 'getSubregistry', args: [label] });
    if (ZERO.test(sub)) throw new Error(`${label} has no subregistry (or its lease lapsed)`);
    registry = sub;
  }
  return registry;
}

/** Make sure `parent` (an agent's name) has its own UserRegistry; returns it. */
export async function ensureSubregistry(env: Env, parent: string): Promise<{ registry: Hex; txs: Hex[] }> {
  const pc = publicClient(env);
  const relayer = relayerAccount(env);
  const label = labelsBelowParent(parent).at(-1)!;
  const parentRegistry = await registryOf(env, parent);
  const current = await pc.readContract({ address: parentRegistry, abi: subregistryAbi, functionName: 'getSubregistry', args: [label] });
  if (!ZERO.test(current)) return { registry: current, txs: [] };

  const expiry = await pc.readContract({ address: parentRegistry, abi: subregistryAbi, functionName: 'getExpiry', args: [labelHash(label)] });
  if (BigInt(expiry) * 1000n <= BigInt(Date.now())) throw new Error(`${parent} is not registered or its lease lapsed`);

  const salt = BigInt(keccak256(toBytes(`eon:${parent}:registry`)));
  const registry = await pc.readContract({ address: SEPOLIA.verifiableFactory, abi: factoryAbi, functionName: 'predictProxyAddress', args: [relayer.address, salt] });
  const txs: Hex[] = [];
  const code = await pc.getCode({ address: registry });
  if (!code || code === '0x') {
    const init = encodeFunctionData({ abi: subregistryAbi, functionName: 'initialize', args: [[{ account: relayer.address, roleBitmap: CHILD_REGISTRY_ROLES }]] });
    const sent = await sendCalls(env, relayer, [
      { to: SEPOLIA.verifiableFactory, data: encodeFunctionData({ abi: factoryAbi, functionName: 'deployProxy', args: [SEPOLIA.userRegistryImpl, salt, init] }), label: `${label}:subregistry` },
    ]);
    txs.push(...sent.map((t) => t.hash));
  }
  const sent = await sendCalls(env, relayer, [
    { to: parentRegistry, data: encodeFunctionData({ abi: subregistryAbi, functionName: 'setSubregistry', args: [labelHash(label), registry] }), label: `${label}:setSubregistry` },
  ]);
  txs.push(...sent.map((t) => t.hash));
  return { registry, txs };
}

export interface ChildRequest {
  /** The parent agent's full name, e.g. "kestrel.odds-zzcvgh.eth". */
  parent: string;
  /** The child's label, e.g. "kite" (lower-case letters, digits, hyphens). */
  label: string;
  /** The child's wallet: addr(60) and the token owner. */
  address: Hex;
  /** The child's thesis, written by the parent agent; stored as the `thesis` text record. */
  thesis: string;
  /** Lease in seconds (default 30 days; only the network can renew it). */
  leaseSeconds?: bigint;
  /** ENSIP-26 agent-context written at deploy. */
  agentContext?: string;
}

export interface ChildResult {
  name: string;
  resolver: Hex;
  registry: Hex;
  txs: Hex[];
}

/**
 * Issue `label.parent` as a nested name with its own resolver. Called by the agent mind when an agent spawns a
 * child. Safe to call again with the same arguments: finished steps are skipped.
 */
export async function issueChildName(env: Env, req: ChildRequest): Promise<ChildResult> {
  if (sanitizeLabel(req.label) !== req.label) throw new Error(`bad label ${req.label}`);
  const { registry, txs } = await ensureSubregistry(env, req.parent);
  const state: IssueState = {
    label: req.label,
    address: req.address,
    parentName: req.parent,
    registry,
    kind: 'agent',
    className: 'Agent',
    noDrip: true,
    leaseSeconds: req.leaseSeconds ?? 30n * 24n * 3600n,
    texts: {
      parent: req.parent,
      thesis: req.thesis.slice(0, 500),
      ...(req.agentContext ? { 'agent-context': req.agentContext } : {}),
    },
  };
  let resolver: Hex | undefined;
  for (const step of STEPS) {
    const r: StepResult = await runStep(env, step, { ...state, resolver: resolver ?? null });
    resolver = r.resolver ?? resolver;
    txs.push(...r.txs);
  }
  return { name: fullName(req.label, req.parent), resolver: resolver!, registry, txs };
}

/**
 * GET /api/lineage (live): every agent name the hook linked, with its parent (the `parent` record, or the next
 * name up for a nested name) and thesis, read through the Universal Resolver. A name that no longer resolves
 * (lease lapsed or unregistered) is shown as pruned.
 */
export async function readLineage(env: Env, agents: Array<{ address: string; name: string; record: string | null }>): Promise<LineageNode[]> {
  return Promise.all(
    agents.map(async (a): Promise<LineageNode> => {
      const nested = labelsBelowParent(a.name).length > 1;
      const [addr, parentRec, thesis] = await Promise.all([
        ensAddress(env, a.name),
        ensText(env, a.name, 'parent').then((r) => r.value || null).catch(() => null),
        ensText(env, a.name, 'thesis').then((r) => r.value || null).catch(() => null),
      ]);
      const parent = parentRec ?? (nested ? a.name.slice(a.name.indexOf('.') + 1) : a.name === fullName('house') ? null : fullName('house'));
      return { name: a.name, parent, ...(thesis ? { thesis } : {}), status: addr ? 'alive' : 'pruned', net: parseOddsRecord(a.record)?.net ?? '0' };
    }),
  );
}
