// Explorer links, in one place so mainnet is one change. Every ENS name the app shows links to the ENS explorer
// (it shows the name's registry, subregistry, resolver, roles and records); every tx and address links to Etherscan.
import { EXPLORERS } from './deployment';

/** The ENS explorer for the chain this build runs on (Sepolia or mainnet, core/deployment.ts). */
export const ENS_EXPLORER = EXPLORERS.ens;
/** Etherscan for the chain this build runs on. */
export const ETHERSCAN = EXPLORERS.etherscan;

/** A name's page on the ENS explorer, e.g. ensExplorerUrl('versus.agent.oddsdesk.eth'). */
export function ensExplorerUrl(name: string): string {
  return `${ENS_EXPLORER}/${name}`;
}

export function etherscanTx(hash: string): string {
  return `${ETHERSCAN}/tx/${hash}`;
}

export function etherscanAddress(address: string): string {
  return `${ETHERSCAN}/address/${address}`;
}
