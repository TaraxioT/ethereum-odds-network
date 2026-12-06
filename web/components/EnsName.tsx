// An ENS name, shown as the real name and nothing else: the name's own part
// ("versus.agent", "eth-wicks.targets.agent", "maya") bright in its owner's
// identity colour, the shared parent (".oddsdesk.eth") in the quietest text
// colour. Barlow Semi Condensed, never Michroma (names overflow). Links to the
// name's profile, followed by a small ↗ to the ENS explorer (D71). A name that
// is not a link (inside a button or another link) gets no ↗.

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
}: {
  name: string;
  link?: boolean;
  kind?: PartyKind;
  /** No identity colour (e.g. inside a filled button). */
  plain?: boolean;
  /** The ↗ to the ENS explorer after the name (default: when the name is a link). */
  explorer?: boolean;
}) {
  const { own, parent } = nameParts(name);
  const labels = own.split('.');
  const style = plain ? undefined : ({ ['--name-c' as string]: circuitColor(name, kind ?? kindOf(name)) } as CSSProperties);
  const body = (
    <>
      <span className="ens-label">
        {labels.map((l, i) => (
          <Fragment key={i}>
            {i > 0 && (
              <>
                .<wbr />
              </>
            )}
            {l}
          </Fragment>
        ))}
      </span>
      {/* a break opportunity: the parent may drop to its own line, the name is never cut */}
      <wbr />
      {parent && <span className="ens-parent">.{parent}</span>}
      {/* the desk agent is never the bare "agent" (D70): where the parent is hidden, it reads "Desk agent" */}
      {own === 'agent' && parent && <span className="ens-desk">Desk agent</span>}
    </>
  );
  const desk = own === 'agent' ? 'true' : undefined;
  const shown = !link ? (
    <span className="ens" title={name} style={style} data-desk={desk}>
      {body}
    </span>
  ) : (
    <Link className="ens" to={`/${name}`} title={name} aria-label={`Open ${name}'s profile`} data-action="open-profile" style={style} data-desk={desk}>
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
