// The wallet layer (decision D50): every wallet the Worker controls is a Privy
// server wallet, owned by our P-256 authorization key, held to a per-kind policy,
// with gas sponsored by Privy. There is no seed phrase and no ETH drip.
//
//   ensureWallet(env, label, kind, opts?) -> { label, walletId, address, kind }   (created on first use)
//   sendFrom(env, wallet | label, calls, onProgress?) -> SentTx[]              (sponsored, serialised per wallet)
//   signMessage(env, wallet | label, message) / signTypedData(env, wallet | label, typedData)
//
// Labels (also the Privy external_id):
//   agent-<leaf>         fleet agents: the desk agent agent.oddsdesk.eth keeps agent-house, and the
//                        specialists keep their wallets from before D62 (targets.agent -> agent-touch,
//                        versus.agent -> agent-pairs, long-shots.agent -> agent-moonshot); new ones use
//                        their leaf (closing.agent -> agent-closing, eth-dips.targets.agent -> agent-eth-dips)
//   user-agent-<n>       people's own agents
//   test-<n>             test users for automation (/dev/login?as=n)

import type { TypedDataDefinition } from 'viem';
import type { Hex } from '../../core/types';
import { agentWalletLabel } from './labels';
import { relayerAccount } from '../live/clients';
import type { Call, SentTx } from '../live/tx';
import type { PolicyKind, PolicyOptions } from './policies';
import type { OnProgress, ServerWallet } from './send';

export type { PolicyKind, PolicyOptions } from './policies';
export type { OnProgress, ServerWallet } from './send';
export type { Call, SentTx } from '../live/tx';
export { TxError } from '../live/tx';

export { agentWalletLabel } from './labels';
const isDesk = (agent: string): boolean => agentWalletLabel(agent) === 'agent-house';
export const testUserLabel = (n: number): string => `test-${n}`;
export const userAgentLabel = (n: number): string => `user-agent-${n}`;

const HOUSE = 'agent';
const stub = (env: Env, label: string) => env.TX_SENDER.getByName(`wallet:${label}`);

/** Wallets already looked up in this isolate (addresses never change). */
const known = new Map<string, ServerWallet>();

/** The wallet called `label`, created (with its policy) on first use. Passing opts updates the policy if they change it. */
export async function ensureWallet(env: Env, label: string, kind: PolicyKind, opts?: PolicyOptions): Promise<ServerWallet> {
  const hit = known.get(label);
  if (hit && !opts) return hit;
  const w = await stub(env, label).ensure(label, kind, opts ?? {});
  known.set(label, w);
  return w;
}

/** The wallet called `label` if it exists, without creating it. */
export async function findWallet(env: Env, label: string): Promise<ServerWallet | null> {
  const hit = known.get(label);
  if (hit) return hit;
  const w = await stub(env, label).info();
  if (w) known.set(label, w);
  return w;
}

/** Fleet wallets already configured in this isolate with these options (skips a Durable Object call). */
const configured = new Set<string>();

/**
 * A fleet agent's wallet (the house, a specialist or a spawned child), created on first use with its
 * policy: its own resolver once known, USDC back to the house and to its parent (`parent`, a fleet
 * label), and thinking payments to the network's operating account (D51).
 */
export async function agentWallet(env: Env, agent: string, resolver?: Hex | null, parent?: string | null): Promise<ServerWallet> {
  const label = agentWalletLabel(agent);
  const key = `${label}|${resolver ?? ''}|${parent ?? ''}`;
  if (known.has(label) && configured.has(key)) return known.get(label)!;
  const operator = env.RELAYER_PRIVATE_KEY ? relayerAccount(env).address : null;
  let w: ServerWallet;
  if (isDesk(agent)) {
    w = await ensureWallet(env, label, 'house', { ...(resolver ? { resolver } : {}), ...(operator ? { operator } : {}) });
  } else {
    const house = await agentWallet(env, HOUSE);
    const parentAddr = parent && !isDesk(parent) ? (await agentWallet(env, parent)).address : null;
    w = await ensureWallet(env, label, 'agent', {
      house: house.address,
      ...(parentAddr ? { parent: parentAddr } : {}),
      ...(resolver ? { resolver } : {}),
      ...(operator ? { operator } : {}),
    });
  }
  configured.add(key);
  return w;
}

/** Let `parent` pay `child`'s bankroll: the child's address joins the parent's policy. */
export async function allowChild(env: Env, parent: string, child: Hex): Promise<void> {
  await ensureWallet(env, agentWalletLabel(parent), isDesk(parent) ? 'house' : 'agent', { children: [child] });
}

/** D74: let a department write its worker's job: the worker's resolver joins the department's policy. */
export async function allowWorkerRecords(env: Env, department: string, resolver: Hex): Promise<void> {
  await ensureWallet(env, agentWalletLabel(department), isDesk(department) ? 'house' : 'agent', { workerResolvers: [resolver] });
}

const labelOf = (w: ServerWallet | string) => (typeof w === 'string' ? w : w.label);

/**
 * Send `calls` from the wallet, sponsored, as one user operation (several calls run as one
 * atomic batch). Sends from one wallet never overlap. Throws TxError with a readable reason.
 * Every call in the batch gets the same transaction hash.
 */
export async function sendFrom(env: Env, wallet: ServerWallet | string, calls: Call[], onProgress?: OnProgress): Promise<SentTx[]> {
  return stub(env, labelOf(wallet)).send(calls, onProgress);
}

/** personal_sign of a UTF-8 message. */
export async function signMessage(env: Env, wallet: ServerWallet | string, message: string): Promise<Hex> {
  return stub(env, labelOf(wallet)).sign({ method: 'personal_sign', params: { message, encoding: 'utf-8' } });
}

/** EIP-712 signature (eth_signTypedData_v4). BigInts are sent as decimal strings. */
export async function signTypedData(env: Env, wallet: ServerWallet | string, typed: TypedDataDefinition): Promise<Hex> {
  const plain = JSON.parse(JSON.stringify({ domain: typed.domain ?? {}, types: typed.types, message: typed.message ?? {}, primary_type: typed.primaryType }, (_, v) => (typeof v === 'bigint' ? v.toString() : v))) as Record<string, unknown>;
  const types = { ...(plain.types as Record<string, unknown>) };
  if (!('EIP712Domain' in types)) types.EIP712Domain = domainFields(plain.domain as Record<string, unknown>);
  return stub(env, labelOf(wallet)).sign({ method: 'eth_signTypedData_v4', params: { typed_data: { ...plain, types } } });
}

function domainFields(domain: Record<string, unknown>): Array<{ name: string; type: string }> {
  const order: Array<[string, string]> = [
    ['name', 'string'],
    ['version', 'string'],
    ['chainId', 'uint256'],
    ['verifyingContract', 'address'],
    ['salt', 'bytes32'],
  ];
  return order.filter(([k]) => domain[k] !== undefined).map(([name, type]) => ({ name, type }));
}
