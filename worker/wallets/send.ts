// Creating a Privy server wallet with its policy, and one sponsored send (no Durable
// Object here, so Node scripts can use it too; worker/wallets/sender.ts serialises).
//
// A send (decision D50): simulate a single call by eth_call for a readable revert,
// then Privy `eth_sendTransaction` (one call) or `wallet_sendCalls` (several calls,
// one atomic batch) with `sponsor: true`. Privy upgrades the wallet to a Kernel
// account by EIP-7702 and sends a user operation through its bundler and paymaster;
// the answer has a user-operation hash but no transaction hash yet, so we poll
// GET /v1/transactions/:id until it has one, then read the receipt ourselves and
// check the EntryPoint's UserOperationEvent for this wallet.

import { createPublicClient, decodeErrorResult, http, numberToHex, type Abi, type Hex as ViemHex, type PublicClient } from 'viem';
import { sepolia } from 'viem/chains';
import { erc20Abi, ensRecordHookAbi, oddsBookAbi } from '../../core/abi';
import type { TxProgress } from '../../core/grid';
import type { Hex } from '../../core/types';
import { revertReason, TxError, type Call, type SentTx } from '../live/txshapes';
import { CAIP2, policyRules, rulesKey, type PolicyKind, type PolicyOptions } from './policies';
import { authPublicKey, privy, PrivyError, type PrivyCreds } from './privy';
import { userOps } from '../../core/userop';

export interface ServerWallet {
  /** Our name for it, also the Privy `external_id` (e.g. "agent-house", "test-1", "user-agent-7"). */
  label: string;
  walletId: string;
  address: Hex;
  kind: PolicyKind;
}

export interface Stored extends ServerWallet {
  policyId: string;
  rulesKey: string;
  opts: PolicyOptions;
}

export type OnProgress = (p: TxProgress) => void | Promise<void>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const POLL_MS = 1_500;
const SEND_TIMEOUT_MS = 180_000;

const KNOWN_ABIS: Abi[] = [oddsBookAbi as Abi, erc20Abi as Abi, ensRecordHookAbi as Abi];

/** What a send needs: the Privy secrets and an RPC for receipts (the Worker's Env has both). */
export type SendEnv = PrivyCreds & { SEPOLIA_RPC_URL: string };

export function credsOf(env: PrivyCreds): PrivyCreds {
  return { PRIVY_APP_ID: env.PRIVY_APP_ID, PRIVY_APP_SECRET: env.PRIVY_APP_SECRET, PRIVY_AUTHORIZATION_KEY: env.PRIVY_AUTHORIZATION_KEY };
}

let clientCache: { url: string; client: PublicClient } | null = null;
function publicClient(env: { SEPOLIA_RPC_URL: string }): PublicClient {
  if (!env.SEPOLIA_RPC_URL) throw new Error('SEPOLIA_RPC_URL is not set');
  if (clientCache?.url !== env.SEPOLIA_RPC_URL) {
    clientCache = { url: env.SEPOLIA_RPC_URL, client: createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL, { retryCount: 2, timeout: 15_000 }) }) as PublicClient };
  }
  return clientCache.client;
}

/** A readable reason from a Privy refusal: decoded custom error, the revert string, or the policy refusal. */
export function privyReason(err: unknown): string {
  if (!(err instanceof PrivyError)) return revertReason(err);
  let msg = err.body;
  try {
    const parsed = JSON.parse(err.body) as { error?: string; code?: string };
    if (parsed.code === 'policy_violation') return "refused by the wallet's policy";
    msg = parsed.error ?? err.body;
  } catch {
    /* plain text */
  }
  const data = /0x[0-9a-fA-F]{8,}/.exec(msg)?.[0];
  if (data) {
    for (const abi of KNOWN_ABIS) {
      try {
        return decodeErrorResult({ abi, data: data as ViemHex }).errorName;
      } catch {
        /* next */
      }
    }
  }
  const m = /reason:\s*(.+?)(?:\.\s*Details:|$)/i.exec(msg);
  return (m ? m[1]! : msg).slice(0, 200);
}

export const isLabel = (label: string) => /^[A-Za-z0-9_-]{1,64}$/.test(label);

interface PrivyWallet {
  id: string;
  address: Hex;
  external_id?: string | null;
  policy_ids?: string[];
}

/** Find a wallet by our external id when creation says it exists (storage lost or a race). */
export async function findByExternalId(creds: PrivyCreds, label: string): Promise<PrivyWallet | null> {
  return findWallet(creds, (w) => w.external_id === label);
}

/** The first of our Privy wallets that matches (scripts use it to find a wallet by address). */
export async function findWallet(creds: PrivyCreds, match: (w: PrivyWallet) => boolean): Promise<PrivyWallet | null> {
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ chain_type: 'ethereum', limit: '100', ...(cursor ? { cursor } : {}) });
    const res = await privy<{ data: PrivyWallet[]; next_cursor?: string | null }>(creds, { method: 'GET', path: `/v1/wallets?${q}` });
    const hit = res.data.find(match);
    if (hit) return hit;
    if (!res.next_cursor) return null;
    cursor = res.next_cursor;
  }
  return null;
}

/** Create (or recover) the wallet and its policy. */
export async function createWallet(creds: PrivyCreds, label: string, kind: PolicyKind, opts: PolicyOptions): Promise<Stored> {
  const owner = { public_key: await authPublicKey(creds) };
  const rules = policyRules(kind, opts);
  const key = await rulesKey(rules);
  const policy = await privy<{ id: string }>(creds, {
    method: 'POST',
    path: '/v1/policies',
    body: { version: '1.0', name: `odds ${kind} ${label}`.slice(0, 50), chain_type: 'ethereum', rules, owner },
    idempotencyKey: `policy-${label}-${key}`,
  });
  let wallet: PrivyWallet;
  try {
    wallet = await privy<PrivyWallet>(creds, {
      method: 'POST',
      path: '/v1/wallets',
      body: { chain_type: 'ethereum', owner, policy_ids: [policy.id], external_id: label, display_name: label },
      // Keyed by policy too: a retry after the policy changed sends a new body, and Privy
      // refuses a reused key with a different body.
      idempotencyKey: `wallet-${label}-${policy.id}`,
    });
  } catch (err) {
    const found = err instanceof PrivyError && (err.status === 409 || /exist|unique|external|idempotency/i.test(err.body)) ? await findByExternalId(creds, label) : null;
    if (!found) throw err;
    wallet = found;
    // The wallet already exists, so this is a Worker with fresh state (a new Durable Object, or a local
    // Worker sharing the Privy app). Never re-point a live wallet from here: keep the policy it has.
    // Rule changes for a known wallet go through the sender's in-place policy update instead.
    const kept = wallet.policy_ids?.[0];
    if (kept) return { label, kind, walletId: wallet.id, address: wallet.address, policyId: kept, rulesKey: key, opts };
    await privy(creds, { method: 'PATCH', path: `/v1/wallets/${wallet.id}`, body: { policy_ids: [policy.id] }, signed: true });
  }
  return { label, kind, walletId: wallet.id, address: wallet.address, policyId: policy.id, rulesKey: key, opts };
}

/** Sponsored send of `calls` from `w`, one user operation, with progress. */
export async function sponsoredSend(env: SendEnv, w: ServerWallet, calls: Call[], onProgress?: OnProgress): Promise<SentTx[]> {
  if (calls.length === 0) return [];
  const creds = credsOf(env);
  const label = calls.map((c) => c.label ?? 'tx').join('+');
  const total = calls.length;
  const say = async (p: Omit<TxProgress, 'step' | 'total' | 'label'> & Partial<TxProgress>) => {
    try {
      await onProgress?.({ step: total, total, label, at: Date.now(), ...p });
    } catch {
      /* a progress listener that went away must not fail the send */
    }
  };
  const pc = publicClient(env);
  await say({ phase: 'preparing' });
  if (calls.length === 1) {
    const c = calls[0]!;
    try {
      await pc.call({ account: w.address, to: c.to, data: c.data, ...(c.value ? { value: BigInt(c.value) } : {}) });
    } catch (err) {
      const reason = revertReason(err);
      await say({ phase: 'failed', error: reason });
      throw new TxError(label, reason);
    }
  }
  const toCall = (c: Call) => ({ to: c.to, data: c.data, ...(c.value && c.value !== '0' ? { value: numberToHex(BigInt(c.value)) } : {}) });
  const body =
    calls.length === 1
      ? { method: 'eth_sendTransaction', caip2: CAIP2, chain_type: 'ethereum', sponsor: true, params: { transaction: toCall(calls[0]!) } }
      : { method: 'wallet_sendCalls', caip2: CAIP2, chain_type: 'ethereum', sponsor: true, params: { calls: calls.map(toCall) } };
  await say({ phase: 'signing' });
  let sent: { data: { transaction_id: string; user_operation_hash?: string; hash?: string } };
  try {
    const pending = privy<typeof sent>(creds, { method: 'POST', path: `/v1/wallets/${w.walletId}/rpc`, body, signed: true });
    await say({ phase: 'sponsoring' });
    sent = await pending;
  } catch (err) {
    const reason = privyReason(err);
    await say({ phase: 'failed', error: reason });
    throw new TxError(label, reason);
  }
  const userOpHash = (sent.data.user_operation_hash || undefined) as Hex | undefined;
  await say({ phase: 'submitted', ...(userOpHash ? { userOpHash } : {}) });

  let hash: Hex | undefined = (sent.data.hash || undefined) as Hex | undefined;
  const until = Date.now() + SEND_TIMEOUT_MS;
  for (let announced = false; ; ) {
    const t = await privy<{ status: string; transaction_hash?: string; user_operation_hash?: string }>(creds, {
      method: 'GET',
      path: `/v1/transactions/${sent.data.transaction_id}`,
    }).catch(() => null);
    if (t?.transaction_hash) hash = t.transaction_hash as Hex;
    if (hash && !announced) {
      announced = true;
      await say({ phase: 'mining', txHash: hash, ...(userOpHash ? { userOpHash } : {}) });
    }
    if (t && ['execution_reverted', 'failed', 'provider_error', 'replaced'].includes(t.status)) {
      const reason = t.status === 'execution_reverted' ? 'reverted' : t.status.replace('_', ' ');
      await say({ phase: 'failed', error: reason, ...(hash ? { txHash: hash } : {}) });
      throw new TxError(label, reason, hash);
    }
    if (hash && t && (t.status === 'confirmed' || t.status === 'finalized')) break;
    if (Date.now() > until) {
      await say({ phase: 'failed', error: 'timed out waiting for the bundler' });
      throw new TxError(label, `no transaction after ${SEND_TIMEOUT_MS / 1000} s (Privy transaction ${sent.data.transaction_id})`, hash);
    }
    await sleep(POLL_MS);
  }
  const receipt = await pc.waitForTransactionReceipt({ hash: hash!, timeout: 90_000, pollingInterval: 2_000 });
  const ops = userOps(receipt).filter((op) => op.sender.toLowerCase() === w.address.toLowerCase());
  const mine = (userOpHash ? ops.find((op) => op.userOpHash.toLowerCase() === userOpHash.toLowerCase()) : undefined) ?? ops[ops.length - 1];
  if (receipt.status !== 'success' || (mine && !mine.success)) {
    await say({ phase: 'failed', error: 'reverted', txHash: hash! });
    throw new TxError(label, 'reverted', hash);
  }
  const zero = /^0x0{40}$/i;
  await say({
    phase: 'confirmed',
    txHash: hash!,
    ...(userOpHash ? { userOpHash } : {}),
    blockNumber: receipt.blockNumber.toString(),
    // The sponsor's cost from the EntryPoint's UserOperationEvent; a plain transaction has none.
    ...(mine ? { gasPaid: mine.actualGasCost.toString() } : {}),
    ...(mine && !zero.test(mine.paymaster) ? { paymaster: mine.paymaster as Hex } : {}),
  });
  return calls.map((c) => ({ label: c.label ?? 'tx', hash: hash!, blockNumber: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() }));
}

