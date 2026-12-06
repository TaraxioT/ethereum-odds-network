// Links out to the chain (D71): an ENS name to the ENS explorer (its registry, subregistry, resolver, roles and
// records), an address or a transaction to Etherscan. Small and plain so they sit inside facts and records;
// the arrow after each is drawn by `.chain-link` in web/styles/tree.css.

import type { ReactNode } from 'react';
import { ensExplorerUrl, etherscanAddress, etherscanTx } from '../../core/explorer';

/** "0x2e8a…Ce33" */
export const shortHex = (hex: string): string => (hex.length > 12 ? `${hex.slice(0, 6)}…${hex.slice(-4)}` : hex);

/** The name on the ENS explorer. `children` replaces the visible text (default: "ENS explorer"). */
export function ExplorerLink({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <a className="chain-link" href={ensExplorerUrl(name)} target="_blank" rel="noreferrer" data-action="open-ens-explorer" aria-label={`Open ${name} on the ENS explorer`}>
      {children ?? 'ENS explorer'}
    </a>
  );
}

/** An address on Etherscan, shortened. */
export function AddressLink({ address, what }: { address: string; what?: string }) {
  return (
    <a
      className="chain-link num"
      href={etherscanAddress(address)}
      target="_blank"
      rel="noreferrer"
      data-action="open-address"
      aria-label={`Open ${what ? `${what} ` : ''}${address} on Etherscan`}
      title={address}
    >
      {shortHex(address)}
    </a>
  );
}

/** A transaction on Etherscan, shortened. */
export function TxLink({ hash, children }: { hash: string; children?: ReactNode }) {
  return (
    <a
      className={children ? 'chain-link' : 'chain-link num'}
      href={etherscanTx(hash)}
      target="_blank"
      rel="noreferrer"
      data-action="open-tx"
      aria-label={`Open transaction ${hash.slice(0, 10)} on Etherscan`}
      title={hash}
    >
      {children ?? `tx ${shortHex(hash)}`}
    </a>
  );
}
