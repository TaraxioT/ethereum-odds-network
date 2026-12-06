// Chain clients and the one plain key the Worker holds: the relayer (names, records,
// keeper). Every other wallet is a Privy server wallet (worker/wallets, decision D50).
// Keys never leave this module's callers; nothing here logs a key or the RPC URL.

import { createPublicClient, createWalletClient, http, type Account, type PublicClient, type Transport, type Chain } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { viemChain as chain } from '../../core/deployment';
import { RPC_SECRET, chainRpc } from '../rpc';
import type { Hex } from '../../core/types';

let publicCache: { url: string; client: PublicClient<Transport, Chain> } | null = null;

export function rpcUrl(env: Env): string {
  const url = chainRpc(env);
  if (!url) throw new Error(`${RPC_SECRET} is not set`);
  return url;
}

export function publicClient(env: Env): PublicClient<Transport, Chain> {
  const url = rpcUrl(env);
  if (publicCache?.url !== url) {
    publicCache = { url, client: createPublicClient({ chain, transport: http(url, { retryCount: 2, timeout: 15_000 }) }) as PublicClient<Transport, Chain> };
  }
  return publicCache.client;
}

export function walletClient(env: Env, account: Account) {
  return createWalletClient({ account, chain, transport: http(rpcUrl(env), { retryCount: 1, timeout: 20_000 }) });
}

let relayerCache: { key: string; account: PrivateKeyAccount } | null = null;

export function relayerAccount(env: Env): PrivateKeyAccount {
  const key = env.RELAYER_PRIVATE_KEY;
  if (!key) throw new Error('RELAYER_PRIVATE_KEY is not set');
  if (relayerCache?.key !== key) relayerCache = { key, account: privateKeyToAccount(key as Hex) };
  return relayerCache.account;
}
