// A rivalry (D64): every finished callout between two names folded into one
// row. Two 20px discs, "pairs ▸ touch" (each name with its model tag and a ↗ to
// the ENS explorer), the counts in mono and the latest reply. The whole row opens
// the caller's Rivals tab: its link is stretched over the row, under the ↗ links.

import { Link } from 'react-router';
import { nameText } from '../../lib/names';
import type { PartyKind } from '../../../core/types';
import { formatAgo } from '../../lib/time';
import { IdentityDisc } from '../IdentityDisc';
import { ModelTag } from '../ModelTag';
import { RowName } from './rows';

export interface Rivalry {
  /** The caller of the newest callout between the two. */
  from: string;
  to: string;
  fromKind: PartyKind;
  toKind: PartyKind;
  callouts: number;
  declined: number;
  /** Callouts that became a bet still running. */
  live: number;
  at: number;
  /** The newest public reply, else the newest caller's line. */
  line: string;
}

export function rivalryKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function RivalryRow({ rivalry: r, now }: { rivalry: Rivalry; now: number }) {
  const counts = [`${r.callouts} callout${r.callouts === 1 ? '' : 's'}`, ...(r.declined ? [`${r.declined} declined`] : []), ...(r.live ? [`${r.live} live`] : [])];
  const label = `Open the rivalry between ${nameText(r.from)} and ${nameText(r.to)}: ${counts.join(', ')}`;
  return (
    <li className="row-item" data-variant="rivalry" data-state={r.live ? 'live' : 'quiet'} data-from={r.from} data-to={r.to}>
      <div className="row">
        <span className="row-top">
          <span className="row-discs" aria-hidden="true">
            <IdentityDisc name={r.from} kind={r.fromKind} size={20} />
            <IdentityDisc name={r.to} kind={r.toKind} size={20} />
          </span>
          <span className="row-pair">
            <RowName name={r.from} kind={r.fromKind} explorer />
            <ModelTag name={r.from} />
            <span className="row-arrow" aria-hidden="true">
              ▸
            </span>
            <RowName name={r.to} kind={r.toKind} explorer />
            <ModelTag name={r.to} />
          </span>
          <time className="row-ago num" dateTime={new Date(r.at).toISOString()}>
            {formatAgo(r.at, now)}
          </time>
        </span>
        <Link to={`/${r.from}?tab=rivals`} className="row-hit" data-action="open-rivalry" aria-label={label}>
          <span className="row-counts num">{counts.join(' · ')}</span>
          {r.line && <span className="row-line">{r.line}</span>}
        </Link>
      </div>
    </li>
  );
}
