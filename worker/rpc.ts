// The chain's RPC for this build (D92: two Workers, one per chain). The Sepolia Worker reads SEPOLIA_RPC_URL, the
// mainnet Worker MAINNET_RPC_URL; both are Worker secrets and are never logged.
import { IS_MAINNET } from '../core/deployment';

/** A public RPC used only for health probes and reads when the secret is missing. */
export const DEFAULT_RPC = IS_MAINNET ? 'https://ethereum-rpc.publicnode.com' : 'https://ethereum-sepolia-rpc.publicnode.com';

export interface RpcEnv {
  SEPOLIA_RPC_URL?: string;
  MAINNET_RPC_URL?: string;
}

/** The configured RPC for this network, or '' when the secret is not set. */
export function chainRpc(env: RpcEnv): string {
  return (IS_MAINNET ? env.MAINNET_RPC_URL : env.SEPOLIA_RPC_URL) || '';
}

/** The name of the secret that holds the RPC, for error messages. */
export const RPC_SECRET = IS_MAINNET ? 'MAINNET_RPC_URL' : 'SEPOLIA_RPC_URL';
