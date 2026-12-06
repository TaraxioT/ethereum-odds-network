// GET /api/health: what is deployed and whether its dependencies answer.
// Never throws: every probe has a ~3 s timeout and reports null/false on failure.

import { BOOK_VERSION, CONTRACTS_DEPLOYED, deployment } from '../core/deployment';
import { fetchWithTimeout } from './http';

import { DEFAULT_RPC, chainRpc } from './rpc';

/** Kept for callers that predate the network split; the public RPC of this build's chain. */
export const DEFAULT_SEPOLIA_RPC = DEFAULT_RPC;
export const HERMES_ETH_USD =
  'https://hermes.pyth.network/v2/updates/price/latest?ids[]=0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace';

export interface Health {
  ok: boolean;
  commit: string;
  data: string;
  network: string;
  chainId: number;
  contracts: Record<string, string>;
  ensParent: string | null;
  /** OddsBook version on this network: 2 (Sepolia, on-chain offers) or 3 (mainnet, signed offers; D92). */
  bookVersion: 2 | 3;
  /** False until the contract addresses are in the deployment file (mainnet before its deploy). */
  contractsDeployed: boolean;
  /** Latest block number from this network's RPC from the RPC, or null if it did not answer. */
  rpcBlock: number | null;
  /** True if Pyth Hermes answered 200 for the ETH/USD latest price. */
  hermes: boolean;
}

export function commitSha(): string {
  return typeof __COMMIT_SHA__ !== 'undefined' && __COMMIT_SHA__ ? __COMMIT_SHA__ : 'unknown';
}

export async function rpcBlockNumber(rpcUrl: string): Promise<number | null> {
  const res = await fetchWithTimeout(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
  });
  if (!res) return null;
  try {
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const body = (await res.json()) as { result?: unknown };
    if (typeof body.result !== 'string' || !/^0x[0-9a-f]+$/i.test(body.result)) return null;
    return Number.parseInt(body.result, 16);
  } catch {
    return null;
  }
}

export async function hermesReachable(apiKey: string | undefined): Promise<boolean> {
  const headers: Record<string, string> = {};
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const res = await fetchWithTimeout(HERMES_ETH_USD, { headers });
  if (!res) return false;
  await res.body?.cancel();
  return res.status === 200;
}

export async function health(env: Env): Promise<Health> {
  const [rpcBlock, hermes] = await Promise.all([
    rpcBlockNumber(chainRpc(env) || DEFAULT_RPC),
    hermesReachable(env.PYTH_API_KEY),
  ]);
  return {
    ok: true,
    commit: commitSha(),
    data: env.DATA,
    network: env.NETWORK,
    chainId: Number(env.CHAIN_ID),
    contracts: deployment.contracts as Record<string, string>,
    ensParent: (deployment.ensParent as { name: string } | null)?.name ?? null,
    bookVersion: BOOK_VERSION,
    contractsDeployed: CONTRACTS_DEPLOYED,
    rpcBlock,
    hermes,
  };
}
