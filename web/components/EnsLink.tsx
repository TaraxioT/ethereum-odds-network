// The ENS explorer, one tap from every ENS name (D71): a small ↗ after the name, or
// an "ENS ↗" chip on a profile and the bet page. The explorer shows the name's
// registry, subregistry, resolver, roles and records. It is a link of its own,
// never inside another link, so the name keeps opening the profile.

import { ensExplorerUrl } from '../../core/explorer';

export function EnsLink({ name, chip }: { name: string; /** "ENS ↗" instead of a bare ↗. */ chip?: boolean }) {
  return (
    <a
      className={chip ? 'ens-link ens-chip' : 'ens-link'}
      href={ensExplorerUrl(name)}
      target="_blank"
      rel="noreferrer"
      data-action="open-ens-explorer"
      data-name={name}
      aria-label={`Open ${name} in the ENS explorer`}
      title={`${name} in the ENS explorer`}
    >
      {chip ? (
        <>
          ENS <span aria-hidden="true">↗</span>
        </>
      ) : (
        <span aria-hidden="true">↗</span>
      )}
    </a>
  );
}
