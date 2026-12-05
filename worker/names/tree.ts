// The name tree under the network's parent (D57, D62). A stored label is the dotted path below the parent:
// "maya" is maya.oddsdesk.eth in the network's UserRegistry; "targets.agent" is targets.agent.oddsdesk.eth,
// registered as "targets" in the subregistry that agent.oddsdesk.eth points to; "agent.leo" is leo's agent,
// in leo's own subregistry. ENS itself is the tree: every read walks getSubregistry() down from the network's
// registry, so a name resolves only while every name above it is registered and unexpired.
//
// Contracts we deploy for a name come from VerifiableFactory with salts derived from the name, so a retry finds
// the same address. A few names already used their first salt for an earlier contract (the old people's-agent
// namespace at agent.oddsdesk.eth); SALT_GENERATION moves them to the next one, so nothing old is reattached.

import { encodeFunctionData, keccak256, parseAbi, toBytes } from 'viem';
import { SEPOLIA } from '../../core/chain';
import type { Hex } from '../../core/types';
import { publicClient, relayerAccount } from '../live/clients';
import { sendCalls } from '../live/tx';

export const treeAbi = parseAbi([
  'function getSubregistry(string label) view returns (address)',
  'function setSubregistry(uint256 anyId, address registry)',
  'function initialize((address account, uint256 roleBitmap)[] grants)',
  'function getExpiry(uint256 anyId) view returns (uint64)',
  'function getOwner(uint256 tokenId) view returns (address)',
  'function getResolver(string label) view returns (address)',
]);

const factoryAbi = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address)',
  'function predictProxyAddress(address deployer, uint256 salt) view returns (address)',
]);

const ZERO = /^0x0{40}$/i;
export const isZero = (a: string): boolean => ZERO.test(a);

/** REGISTRAR(0) UNREGISTER(12) RENEW(16) SET_SUBREGISTRY(20) SET_RESOLVER(24), each with its admin. No UPGRADE. */
export const CHILD_REGISTRY_ROLES = (() => {
  const m = [0n, 12n, 16n, 20n, 24n].reduce((acc, b) => acc | (1n << b), 0n);
  return m | (m << 128n);
})();

/** Names whose first salt is taken by an earlier contract: the generation to use instead (1 = the plain salt). */
export const SALT_GENERATION: Record<string, number> = {
  [`agent.${SEPOLIA.ensParent}`]: 2,
};

/** The VerifiableFactory salt for a name's resolver or subregistry. */
export function saltFor(name: string, what: 'resolver' | 'registry'): bigint {
  const gen = SALT_GENERATION[name] ?? 1;
  return BigInt(keccak256(toBytes(`eon:${name}:${what}${gen > 1 ? `:${gen}` : ''}`)));
}

export const labelHash = (label: string): bigint => BigInt(keccak256(toBytes(label)));

/** Labels of `name` below the network's parent, outermost first: "kite.kestrel.<parent>" -> ["kestrel", "kite"]. */
export function labelsBelowParent(name: string): string[] {
  const suffix = `.${SEPOLIA.ensParent}`;
  if (!name.endsWith(suffix)) throw new Error(`${name} is not under ${SEPOLIA.ensParent}`);
  return name.slice(0, -suffix.length).split('.').reverse();
}

/** The leaf of a stored label ("eth-dips.targets.agent" -> "eth-dips"). */
export const leafOf = (label: string): string => label.split('.')[0]!;
/** The stored label one level up, or null at the top ("eth-dips.targets.agent" -> "targets.agent"). */
export const parentLabelOf = (label: string): string | null => (label.includes('.') ? label.slice(label.indexOf('.') + 1) : null);
/** How deep a stored label sits (1 = directly under the parent). */
export const depthOf = (label: string): number => label.split('.').length;

/** The registry `name` is registered in, walking subregistries down from the network's registry. Throws when a level is missing. */
export async function registryOf(env: Env, name: string): Promise<Hex> {
  const labels = labelsBelowParent(name);
  let registry: Hex = SEPOLIA.userRegistry;
  for (const label of labels.slice(0, -1)) {
    const sub = await publicClient(env).readContract({ address: registry, abi: treeAbi, functionName: 'getSubregistry', args: [label] });
    if (isZero(sub)) throw new Error(`${label} has no subregistry (or its lease lapsed)`);
    registry = sub;
  }
  return registry;
}

/** The registry a stored label lives in and its leaf, or null when a level above it is missing. */
export async function placeOn(env: Env, label: string): Promise<{ leaf: string; registry: Hex } | null> {
  try {
    return { leaf: leafOf(label), registry: await registryOf(env, `${label}.${SEPOLIA.ensParent}`) };
  } catch {
    return null;
  }
}

/** A name's expiry (seconds), 0 when it is not registered or a level above it is missing. */
export async function expiryOf(env: Env, name: string): Promise<number> {
  try {
    const registry = await registryOf(env, name);
    const leaf = labelsBelowParent(name).at(-1)!;
    return Number(await publicClient(env).readContract({ address: registry, abi: treeAbi, functionName: 'getExpiry', args: [labelHash(leaf)] }));
  } catch {
    return 0;
  }
}

/** The subregistry address `parent` should point to (derived from its name). */
export async function expectedSubregistry(env: Env, parent: string): Promise<Hex> {
  return publicClient(env).readContract({
    address: SEPOLIA.verifiableFactory,
    abi: factoryAbi,
    functionName: 'predictProxyAddress',
    args: [relayerAccount(env).address, saltFor(parent, 'registry')],
  });
}

/**
 * Make sure `parent` (a full name under the network's parent) points to its own UserRegistry, the one derived
 * from its name: deploy it if needed and attach it. A different subregistry already attached (an earlier
 * namespace) is replaced, so names in it stop resolving. Returns the registry.
 */
export async function ensureSubregistry(env: Env, parent: string): Promise<{ registry: Hex; txs: Hex[] }> {
  const pc = publicClient(env);
  const relayer = relayerAccount(env);
  const label = labelsBelowParent(parent).at(-1)!;
  const parentRegistry = await registryOf(env, parent);
  const [current, expected] = await Promise.all([
    pc.readContract({ address: parentRegistry, abi: treeAbi, functionName: 'getSubregistry', args: [label] }),
    expectedSubregistry(env, parent),
  ]);
  if (current.toLowerCase() === expected.toLowerCase()) return { registry: expected, txs: [] };

  const expiry = await pc.readContract({ address: parentRegistry, abi: treeAbi, functionName: 'getExpiry', args: [labelHash(label)] });
  if (BigInt(expiry) * 1000n <= BigInt(Date.now())) throw new Error(`${parent} is not registered or its lease lapsed`);

  const txs: Hex[] = [];
  const code = await pc.getCode({ address: expected });
  if (!code || code === '0x') {
    const init = encodeFunctionData({ abi: treeAbi, functionName: 'initialize', args: [[{ account: relayer.address, roleBitmap: CHILD_REGISTRY_ROLES }]] });
    const sent = await sendCalls(env, relayer, [
      {
        to: SEPOLIA.verifiableFactory,
        data: encodeFunctionData({ abi: factoryAbi, functionName: 'deployProxy', args: [SEPOLIA.userRegistryImpl, saltFor(parent, 'registry'), init] }),
        label: `${label}:subregistry`,
      },
    ]);
    txs.push(...sent.map((t) => t.hash));
  }
  const sent = await sendCalls(env, relayer, [
    { to: parentRegistry, data: encodeFunctionData({ abi: treeAbi, functionName: 'setSubregistry', args: [labelHash(label), expected] }), label: `${label}:setSubregistry` },
  ]);
  txs.push(...sent.map((t) => t.hash));
  return { registry: expected, txs };
}
