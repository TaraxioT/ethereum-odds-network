// Titles, through a narrow adapter. Titles (ENS names that lapse unless their
// holder defends them) are built by the ENSv2 workstream; until it lands this
// adapter reports none and refuses to concede, and the mind's tools say so.
// Swap these two functions for the ENS module's own when it merges.

import type { Title } from '../../core/grid';

export async function listTitles(_env: Env): Promise<Title[]> {
  return [];
}

export async function concedeTitle(_env: Env, title: string, _holder: string): Promise<{ txHash?: string }> {
  throw new Error(`titles are not live on this network yet, so there is no ${title} to concede`);
}
