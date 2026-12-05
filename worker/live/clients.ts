// Chain clients and the keys the Worker holds: the relayer (names, gas drips,
// keeper) and seed-derived keys (test users 1000+n now, agents in S4).
// Keys never leave this module's callers; nothing here logs a key or the RPC URL.

import { createPublicClient, createWalletClient, http, type Account, type PublicClient, type Transport, type Chain } from 'viem';
import { mnemonicToAccount, privateKeyToAccount, type HDAccount, type PrivateKeyAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import type { Hex } from '../../core/types';

let publicCache: { url: string; client: PublicClient<Transport, Chain> } | null = null;

export function rpcUrl(env: Env): string {
  if (!env.SEPOLIA_RPC_URL) throw new Error('SEPOLIA_RPC_URL is not set');
  return env.SEPOLIA_RPC_URL;
}

export function publicClient(env: Env): PublicClient<Transport, Chain> {
  const url = rpcUrl(env);
  if (publicCache?.url !== url) {
    publicCache = { url, client: createPublicClient({ chain: sepolia, transport: http(url, { retryCount: 2, timeout: 15_000 }) }) as PublicClient<Transport, Chain> };
  }
  return publicCache.client;
}

export function walletClient(env: Env, account: Account) {
  return createWalletClient({ account, chain: sepolia, transport: http(rpcUrl(env), { retryCount: 1, timeout: 20_000 }) });
}

let relayerCache: { key: string; account: PrivateKeyAccount } | null = null;

export function relayerAccount(env: Env): PrivateKeyAccount {
  const key = env.RELAYER_PRIVATE_KEY;
  if (!key) throw new Error('RELAYER_PRIVATE_KEY is not set');
  if (relayerCache?.key !== key) relayerCache = { key, account: privateKeyToAccount(key as Hex) };
  return relayerCache.account;
}

const derived = new Map<number, HDAccount>();

/** The account at HD index `index` of AGENT_MNEMONIC (decision D41 ranges in core/chain.ts KEY_INDEX). */
export function derivedAccount(env: Env, index: number): HDAccount {
  if (!env.AGENT_MNEMONIC) throw new Error('AGENT_MNEMONIC is not set');
  if (!Number.isInteger(index) || index < 0) throw new Error(`bad key index ${index}`);
  let a = derived.get(index);
  if (!a) {
    a = mnemonicToAccount(env.AGENT_MNEMONIC, { addressIndex: index });
    derived.set(index, a);
  }
  return a;
}

export function derivedAddress(env: Env, index: number): Hex {
  return derivedAccount(env, index).address;
}
