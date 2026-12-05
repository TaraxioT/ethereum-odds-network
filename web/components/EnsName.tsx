// An ENS name: the label bright, the parent dim. Links to the name's profile.

import { Link } from 'react-router';

export function EnsName({ name, link = true, side }: { name: string; link?: boolean; side?: 'yes' | 'no' }) {
  const i = name.indexOf('.');
  const label = i < 0 ? name : name.slice(0, i);
  const rest = i < 0 ? '' : name.slice(i);
  const body = (
    <>
      <span className="ens-label">{label}</span>
      <span className="ens-parent">{rest}</span>
    </>
  );
  if (!link) {
    return (
      <span className="ens" data-side={side} title={name}>
        {body}
      </span>
    );
  }
  return (
    <Link className="ens" data-side={side} to={`/${name}`} title={name} aria-label={`Open ${name}'s profile`} data-action="open-profile">
      {body}
    </Link>
  );
}
