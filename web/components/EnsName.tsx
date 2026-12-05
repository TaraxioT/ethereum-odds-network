// An ENS name, shown as the real name and nothing else: the name's own part
// ("versus.agent", "eth-wicks.targets.agent", "maya") bright in its owner's
// identity colour, the shared parent (".oddsdesk.eth") in the quietest text
// colour. Barlow Semi Condensed, never Michroma (names overflow). Links to the
// name's profile.

import { Fragment, type CSSProperties } from 'react';
import { Link } from 'react-router';
import type { PartyKind } from '../../core/types';
import { circuitColor, kindOf } from '../lib/circuit';
import { nameParts } from '../lib/names';

export function EnsName({ name, link = true, kind, plain }: { name: string; link?: boolean; kind?: PartyKind; /** No identity colour (e.g. inside a filled button). */ plain?: boolean }) {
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
