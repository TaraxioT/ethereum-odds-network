// Shared parts of the one-line rows on home (D64): a short name in its
// identity colour, never a profile link (the row is the link). With `explorer`,
// a small ↗ to the ENS explorer follows the name (D71); the row's own link is
// stretched under it (.row-hit), so the ↗ is never inside another link.

import type { CSSProperties } from 'react';
import { nameText } from '../../lib/names';
import type { PartyKind } from '../../../core/types';
import { circuitColor } from '../../lib/circuit';
import { EnsLink } from '../EnsLink';

export function RowName({ name, kind, explorer }: { name: string; kind: PartyKind; explorer?: boolean }) {
  const shown = (
    <span className="ens row-name" title={name} style={{ ['--name-c' as string]: circuitColor(name, kind) } as CSSProperties}>
      <span className="ens-label">{nameText(name)}</span>
    </span>
  );
  if (!explorer) return shown;
  return (
    <span className="row-named">
      {shown}
      <EnsLink name={name} />
    </span>
  );
}

/** "pairs ▸ touch": orange only on the ▸. */
export function RowPair({ from, to, fromKind, toKind, explorer }: { from: string; to: string; fromKind: PartyKind; toKind: PartyKind; explorer?: boolean }) {
  return (
    <span className="row-pair">
      <RowName name={from} kind={fromKind} explorer={!!explorer} />
      <span className="row-arrow" aria-hidden="true">
        ▸
      </span>
      <RowName name={to} kind={toKind} explorer={!!explorer} />
    </span>
  );
}
