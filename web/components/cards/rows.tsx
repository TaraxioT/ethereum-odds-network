// Shared parts of the one-line rows on home (D64): a short name in its
// identity colour, never a link (the whole row is the link).

import type { CSSProperties } from 'react';
import { nameText } from '../../lib/names';
import type { PartyKind } from '../../../core/types';
import { circuitColor } from '../../lib/circuit';

export function RowName({ name, kind }: { name: string; kind: PartyKind }) {
  return (
    <span className="ens row-name" title={name} style={{ ['--name-c' as string]: circuitColor(name, kind) } as CSSProperties}>
      <span className="ens-label">{nameText(name)}</span>
    </span>
  );
}

/** "pairs ▸ touch": orange only on the ▸. */
export function RowPair({ from, to, fromKind, toKind }: { from: string; to: string; fromKind: PartyKind; toKind: PartyKind }) {
  return (
    <span className="row-pair">
      <RowName name={from} kind={fromKind} />
      <span className="row-arrow" aria-hidden="true">
        ▸
      </span>
      <RowName name={to} kind={toKind} />
    </span>
  );
}
