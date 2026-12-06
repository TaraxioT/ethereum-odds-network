// An ENS name, always in full (D81): the first word of the name's own part in
// its identity colour ("eth-closes-3"), the rest of its own part quiet
// (".closing.agent"), the shared parent quietest (".oddsdesk.eth"). Saira Semi
// Condensed, never the display face. Links to the name's profile, followed by
// a small ↗ to the ENS explorer (D71). A name that is not a link (inside a
// button or another link) gets no ↗.

import { Fragment, type CSSProperties } from 'react';
import { Link } from 'react-router';
import type { PartyKind } from '../../core/types';
import { circuitColor, kindOf } from '../lib/circuit';
import { nameParts } from '../lib/names';
import { EnsLink } from './EnsLink';

export function EnsName({
  name,
  link = true,
  kind,
  plain,
  explorer = link,
  gone,
}: {
  name: string;
  link?: boolean;
  kind?: PartyKind;
  /** No identity colour (e.g. inside a filled button). */
  plain?: boolean;
  /** The ↗ to the ENS explorer after the name (default: when the name is a link). */
  explorer?: boolean;
  /** A pruned name: struck through and grey. */
  gone?: boolean;
}) {
  const { own, parent } = nameParts(name);
  const [first, ...rest] = own.split('.');
  const style = plain || gone ? undefined : ({ ['--name-c' as string]: circuitColor(name, kind ?? kindOf(name)) } as CSSProperties);
  const body = (
    <>
      <span className="ens-label">{first}</span>
      {rest.length > 0 && (
        <span className="ens-rest">
          {rest.map((l, i) => (
            <Fragment key={i}>
              <wbr />.{l}
            </Fragment>
          ))}
        </span>
      )}
      {/* a break opportunity: the parent may drop to its own line, the name is never cut */}
      <wbr />
      {parent && <span className="ens-parent">.{parent}</span>}
      {/* the desk agent is never the bare "agent" (D70): where the parent is hidden, it reads "Desk agent" */}
      {own === 'agent' && parent && <span className="ens-desk">Desk agent</span>}
    </>
  );
  const desk = own === 'agent' ? 'true' : undefined;
  const cls = gone ? 'ens ens-gone' : 'ens';
  const shown = !link ? (
    <span className={cls} title={name} style={style} data-desk={desk}>
      {body}
    </span>
  ) : (
    <Link className={cls} to={`/${name}`} title={name} aria-label={`Open ${name}'s profile`} data-action="open-profile" style={style} data-desk={desk}>
      {body}
    </Link>
  );
  if (!explorer || !name.includes('.')) return shown;
  // One inline box, so a grid or flex parent keeps the ↗ beside the name.
  return (
    <span className="ens-named">
      {shown}
      <EnsLink name={name} />
    </span>
  );
}
