// GET /api/grid: the agents' journals, callouts and family tree, plus titles,
// the Hall and marks (core/grid.ts shapes), for the Grid and the Disc.
//
// DATA=fixtures: one sample world (core/fixtures.ts buildGridFixtures), whose
// journal, callouts and lineage are the agents' minds from buildFixtureMinds.
// DATA=live: journals from each agent's own mind (AgentMind), callouts and
// the family tree from the Agents object. Titles, champions and marks stay
// empty until the ENS titles registry reports.

import type { GridResponse } from '../core/api';
import type { JournalEntry } from '../core/grid';
import { buildGridFixtures } from '../core/fixtures';
import { run } from './api';
import { loadBook } from './book';
import { AGENTS_NAME } from './durable/agents';
import { json } from './http';
import { isLive } from './live/actions';

/** Journal entries per agent on the Grid (each agent's Disc shows its whole journal). */
const PER_AGENT = 15;

async function liveGrid(env: Env): Promise<GridResponse> {
  const agents = env.AGENTS.getByName(AGENTS_NAME);
  const [callouts, lineage, roster] = await Promise.all([agents.calloutsAt(100), agents.lineage(), agents.mindRoster()]);
  const journals = await Promise.all(
    roster.filter((a) => a.ready && a.status !== 'pruned').map((a) => env.MINDS.getByName(a.name).journalEntries(PER_AGENT).catch((): JournalEntry[] => [])),
  );
  const journal = journals.flat().sort((a, b) => b.at - a.at);
  return { now: Date.now(), journal, callouts, titles: [], titleMoments: [], champions: [], marks: [], lineage };
}

export async function getGrid(env: Env): Promise<Response> {
  if (isLive(env)) return json(await liveGrid(env));
  return run(env, async () => {
    const state = await loadBook(env);
    return json({ ...buildGridFixtures(state.fixtures), now: state.now } satisfies GridResponse);
  });
}
