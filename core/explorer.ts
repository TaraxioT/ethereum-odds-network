// Explorer links, in one place so mainnet is one change. Every ENS name the app shows links to the ENS explorer
// (it shows the name's registry, subregistry, resolver, roles and records); every tx and address links to Etherscan.

/** The ENS explorer for the chain we run on (Sepolia now; mainnet: https://explorer.ens.domains). */
export const ENS_EXPLORER = 'https://sepolia.explorer.ens.domains';
/** Etherscan for the chain we run on (mainnet: https://etherscan.io). */
export const ETHERSCAN = 'https://sepolia.etherscan.io';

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
