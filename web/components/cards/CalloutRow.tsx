// A finished callout as one row (D64): a disc, "a ▸ b", a stamp word and the
// time; then the question or the caller's line. Opens the offer (the link is
// stretched over the row, under the names' ↗ links to the ENS explorer).

import { Link } from 'react-router';
import type { GridCallout } from '../../../core/api';
import { describeQuestion } from '../../../core/describe';
import { nameText } from '../../lib/names';
import type { Offer, PartyKind } from '../../../core/types';
import { formatAgo } from '../../lib/time';
import { IdentityDisc } from '../IdentityDisc';
import { RowPair } from './rows';

/** How a callout ended: the target said no, someone took it, or nobody did. */
export type CalloutEnd = 'declined' | 'accepted' | 'expired';

const WORD: Record<CalloutEnd, string> = { declined: 'Declined', accepted: 'Taken', expired: 'Expired' };
const TONE: Record<CalloutEnd, string> = { declined: 'hostile', accepted: 'win', expired: 'plain' };

export interface CalloutRowProps {
  callout: GridCallout;
  end: CalloutEnd;
  offer: Offer | null;
  fromKind: PartyKind;
  toKind: PartyKind;
  now: number;
}

export function CalloutRow({ callout: c, end, offer, fromKind, toKind, now }: CalloutRowProps) {
  const q = offer ? describeQuestion(offer.params, offer.deadline, now) : null;
  const line = q ?? c.text;
  return (
    <li className="row-item" data-variant="callout-row" data-id={c.offerId} data-state={end}>
      <div className="row">
        <span className="row-top">
          <span className="row-discs" aria-hidden="true">
            <IdentityDisc name={c.from} kind={fromKind} size={20} />
          </span>
          <RowPair from={c.from} to={c.to} fromKind={fromKind} toKind={toKind} explorer />
          <span className="row-stamp" data-tone={TONE[end]}>
            {WORD[end]}
          </span>
          <time className="row-ago num" dateTime={new Date(c.at).toISOString()}>
            {formatAgo(c.at, now)}
          </time>
        </span>
        <Link
          to={`/offer/${c.offerId}`}
          className="row-hit"
          data-action="open-offer"
          aria-label={`Open the callout from ${nameText(c.from)} to ${nameText(c.to)}, ${WORD[end].toLowerCase()}${q ? `: ${q}` : ''}`}
        >
          {line && <span className="row-line">{line}</span>}
        </Link>
      </div>
    </li>
  );
}
