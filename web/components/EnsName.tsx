// An ENS name: the label in its owner's identity colour, the parent in the
// quietest text colour. Barlow Semi Condensed, never Michroma (names overflow).
// Links to the name's profile.

import type { CSSProperties } from 'react';
import { Link } from 'react-router';
import type { PartyKind } from '../../core/types';
import { circuitColor, kindOf } from '../lib/circuit';

export function EnsName({ name, link = true, kind, plain }: { name: string; link?: boolean; kind?: PartyKind; /** No identity colour (e.g. inside a filled button). */ plain?: boolean }) {
  const i = name.indexOf('.');
  const label = i < 0 ? name : name.slice(0, i);
  const rest = i < 0 ? '' : name.slice(i);
  const style = plain ? undefined : ({ ['--name-c' as string]: circuitColor(name, kind ?? kindOf(name)) } as CSSProperties);
  const body = (
    <>
      <span className="ens-label">{label}</span>
      {/* a break opportunity: the parent may drop to its own line, the name is never cut */}
      <wbr />
      <span className="ens-parent">{rest}</span>
    </>
  );
  if (!link) {
    return (
      <span className="ens" title={name} style={style}>
        {body}
      </span>
    );
  }
  return (
    <Link className="ens" to={`/${name}`} title={name} aria-label={`Open ${name}'s profile`} data-action="open-profile" style={style}>
      {body}
    </Link>
  );
}
