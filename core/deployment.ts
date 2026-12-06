// Which chain this build runs on, and its deployment file. Two deployments share one codebase (D92):
// Sepolia (the free demo, the default) and Ethereum mainnet (real USDC). The network is fixed at build time:
// `ODDS_NETWORK=mainnet` (or `CLOUDFLARE_ENV=mainnet`) when building the `oddsdesk-mainnet` Worker; vite.config.ts
// turns it into the constant below. Scripts run under Node read ODDS_NETWORK directly.
import type { Chain } from 'viem';
import { mainnet, sepolia } from 'viem/chains';
import sepoliaDeployment from '../deployments/sepolia.json';
import mainnetDeployment from '../deployments/mainnet.json';

export type Network = 'sepolia' | 'mainnet';
export type Deployment = typeof sepoliaDeployment & { bookVersion?: number };

declare const __ODDS_NETWORK__: string | undefined;

function pick(): Network {
  const fromBuild = typeof __ODDS_NETWORK__ === 'string' ? __ODDS_NETWORK__ : undefined;
  const fromNode =
    typeof process !== 'undefined' && process.env ? (process.env.ODDS_NETWORK ?? process.env.CLOUDFLARE_ENV) : undefined;
  return (fromBuild ?? fromNode) === 'mainnet' ? 'mainnet' : 'sepolia';
}

export const NETWORK: Network = pick();
export const IS_MAINNET = NETWORK === 'mainnet';

/** The deployment file for this build: deployments/sepolia.json or deployments/mainnet.json (same shape). */
export const deployment: Deployment = IS_MAINNET
  ? (mainnetDeployment as unknown as Deployment)
  : (sepoliaDeployment as Deployment);

/** viem's chain for this build. */
export const viemChain: Chain = IS_MAINNET ? mainnet : sepolia;

/** OddsBook version this network runs: v2 on Sepolia (on-chain offers), v3 on mainnet (signed offers, D92). */
export const BOOK_VERSION: 2 | 3 = deployment.bookVersion === 3 ? 3 : 2;

const ZERO = /^0x0{40}$/i;
/** False until the mainnet contracts are deployed and their addresses written to the deployment file. */
export const CONTRACTS_DEPLOYED = !ZERO.test(deployment.contracts.oddsBook);

/** How the chain is named in text people read: "Sepolia" or "Ethereum mainnet". */
export const CHAIN_LABEL = IS_MAINNET ? 'Ethereum mainnet' : 'Sepolia';

/** Where this build's Worker is served (the mainnet Worker is `oddsdesk-mainnet`, wrangler env "mainnet"). */
export const ORIGIN = IS_MAINNET ? 'https://oddsdesk-mainnet.mathew.workers.dev' : 'https://oddsdesk.mathew.workers.dev';

/** Explorers for this chain. */
export const EXPLORERS = IS_MAINNET
  ? { ens: 'https://explorer.ens.domains', etherscan: 'https://etherscan.io' }
  : { ens: 'https://sepolia.explorer.ens.domains', etherscan: 'https://sepolia.etherscan.io' };
