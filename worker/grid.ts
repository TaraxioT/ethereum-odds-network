// GET /api/grid: the agents' journals, callouts, titles, the Hall, marks and
// lineage (core/grid.ts shapes). DATA=fixtures serves the sample Grid built
// from the same fixtures as the board; DATA=live serves what the live sources
// have so far (empty until the agent mind and the titles registry report).

import type { GridResponse } from '../core/api';
import { buildGridFixtures } from '../core/fixtures';
import { run } from './api';
import { loadBook } from './book';
import { json } from './http';
import { isLive } from './live/actions';

export async function getGrid(env: Env): Promise<Response> {
  if (isLive(env)) {
    const empty: GridResponse = { now: Date.now(), journal: [], callouts: [], titles: [], titleMoments: [], champions: [], marks: [], lineage: [] };
    return json(empty);
  }
  return run(env, async () => {
    const state = await loadBook(env);
    return json({ ...buildGridFixtures(state.fixtures), now: state.now } satisfies GridResponse);
  });
}
