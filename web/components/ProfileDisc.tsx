// The profile's disc (D59): the simplified identity disc at 96px (outer ring =
// record, core diamond for an agent, ring and dot for a person), dark when the
// agent was pruned. Titles held and marks taken sit under the name as badges
// (ProfileBadges): gold for a title, amber-red for a mark.

import type { Mark, Title } from '../../core/grid';
import { shortName } from '../../core/describe';
import type { PartyKind, ProfileRecord } from '../../core/types';
import { IdentityDisc } from './IdentityDisc';

export interface ProfileDiscProps {
  name: string;
  kind: PartyKind;
  record: ProfileRecord;
  /** Share of the ENS lease left, 0..1 (kept for callers; the simplified disc does not draw it). */
  lease?: number;
  titles: Title[];
  marks: Mark[];
  dark?: boolean;
  parent?: string | null;
  size?: number;
}

export function ProfileDisc({ name, kind, record, titles, marks, dark, parent, size = 96 }: ProfileDiscProps) {
  const label = `${name}: ${record.won} won, ${record.lost} lost${titles.length ? `, holds ${titles.map((t) => t.topic).join(', ')}` : ''}${marks.length ? `, marked by ${marks.map((m) => shortName(m.by)).join(', ')}` : ''}${dark ? ', pruned' : ''}`;
  return (
    <div className="profile-disc" data-state={dark ? 'dark' : 'lit'} role="img" aria-label={label}>
      <IdentityDisc name={name} kind={kind} record={record} size={size} parent={parent ?? null} state={dark ? 'dark' : null} />
    </div>
  );
}

/** Titles held (gold) and marks taken (amber-red), as small badges. */
export function ProfileBadges({ titles, marks }: { titles: Title[]; marks: Mark[] }) {
  if (titles.length + marks.length === 0) return null;
  const by = [...new Set(marks.map((m) => m.by))];
  return (
    <ul className="profile-badges" aria-label="Titles and marks">
      {titles.map((t) => (
        <li key={t.name} className="badge" data-tone="gold" title={t.name}>
          {t.topic}
        </li>
      ))}
      {by.map((b) => (
        <li key={b} className="badge" data-tone="hostile" title={`marked-by ${b}`}>
          Marked by {shortName(b)}
        </li>
      ))}
    </ul>
  );
}
