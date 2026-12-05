// GET /api/grid: the agents' journals, callouts and family tree, plus titles,
// the Hall and marks (core/grid.ts shapes), for the Grid and the Disc.
//
// DATA=fixtures: one sample world (core/fixtures.ts buildGridFixtures), whose
// journal, callouts and lineage are the agents' minds from buildFixtureMinds.
// DATA=live: journals from each agent's own mind (AgentMind), callouts and
// the family tree from the Agents object. Titles are read from ENS through the
// Universal Resolver (worker/names/titles.ts); title moments, the Hall and
// marks come from the indexed Titles and record-hook logs (D54–D56).

import type { GridResponse } from '../core/api';
import type { JournalEntry } from '../core/grid';
import { buildGridFixtures } from '../core/fixtures';
import { run } from './api';
import { loadBook } from './book';
import { AGENTS_NAME } from './durable/agents';
import { json } from './http';
import { isLive } from './live/actions';
import { LIVE_LOG_NAME } from './durable/event-log';
import { readTitles } from './names/titles';

/** Journal entries per agent on the Grid (each agent's Disc shows its whole journal). */
const PER_AGENT = 15;

async function liveGrid(env: Env): Promise<GridResponse> {
  const agents = env.AGENTS.getByName(AGENTS_NAME);
  const [callouts, lineage, roster] = await Promise.all([agents.calloutsAt(100), agents.lineage(), agents.mindRoster()]);
  const journals = await Promise.all(
    roster.filter((a) => a.ready && a.status !== 'pruned').map((a) => env.MINDS.getByName(a.name).journalEntries(PER_AGENT).catch((): JournalEntry[] => [])),
  );
  const journal = journals.flat().sort((a, b) => b.at - a.at);
  const log = env.EVENT_LOG.getByName(LIVE_LOG_NAME);
  // A failing titles read must not take the Grid down: each part falls back to empty.
  const [titles, moments, champions, marks] = await Promise.all([
    readTitles(env).catch(() => []),
    log.liveTitleMoments().catch(() => null),
    log.liveChampions().catch(() => null),
    log.liveMarks().catch(() => null),
  ]);
  return {
    now: Date.now(),
    journal,
    callouts,
    titles,
    titleMoments: moments?.ok ? moments.value : [],
    champions: champions?.ok ? champions.value.champions : [],
    marks: marks?.ok ? marks.value.marks : [],
    lineage,
  };
}

export async function getGrid(env: Env): Promise<Response> {
  if (isLive(env)) return json(await liveGrid(env));
  return run(env, async () => {
    const state = await loadBook(env);
    return json({ ...buildGridFixtures(state.fixtures), now: state.now } satisfies GridResponse);
  });
}
