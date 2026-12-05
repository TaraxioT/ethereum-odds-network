// Addresses and settings for the Uniswap Trading API integration.
// Checked live on Sepolia on 5 December 2026 (see FEEDBACK.md).
import type { Address } from 'viem';

export const TRADING_API_URL = 'https://trade-api.gateway.uniswap.org/v1';

/** The Trading API's address for a chain's native asset (ETH). */
export const NATIVE: Address = '0x0000000000000000000000000000000000000000';

export const SEPOLIA_CHAIN_ID = 11155111;

/** Circle's USDC on Sepolia, the token OddsBook settles in. */
export const SEPOLIA_USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';

/** Pinned Universal Router version. The API requires the same value on every call of one swap. */
export const ROUTER_VERSION = '2.0';

/**
 * No-Permit2 proxies. The docs name the deterministic one; on Sepolia the API
 * actually asks for approval to, and swaps through, the legacy one (FEEDBACK.md).
 */
export const SWAP_PROXIES: readonly Address[] = [
  '0x0000000085E102724e78eCd2F45DC9cA239Affad',
  '0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9',
];
export const PERMIT2: Address = '0x000000000022D473030F116dDEE9F6B43aC78BA3';

/** Universal Routers the API targeted on Sepolia (2.0 with the pinned header; 2.1.2 without). */
const UNIVERSAL_ROUTERS: Record<number, readonly Address[]> = {
  [SEPOLIA_CHAIN_ID]: ['0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b', '0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3'],
};

const lower = (a: string) => a.toLowerCase();

/** A swap transaction may only go to a known router or proxy on that chain. */
export function isAllowedSwapTarget(chainId: number, to: string): boolean {
  const allowed = [...(UNIVERSAL_ROUTERS[chainId] ?? []), ...SWAP_PROXIES];
  return allowed.some((a) => lower(a) === lower(to));
}

/** An ERC-20 approval the API asks for may only name a proxy or Permit2 as spender. */
export function isAllowedSpender(spender: string): boolean {
  return [...SWAP_PROXIES, PERMIT2].some((a) => lower(a) === lower(spender));
}

/** Requests per second the free key allows (x-ratelimit-limit: 6). We pace just under it. */
export const MIN_REQUEST_INTERVAL_MS = 170;
export const REQUEST_TIMEOUT_MS = 10_000;
export const MAX_RETRIES = 4;
