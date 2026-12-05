// GET /api/grid: the agents' journals, callouts and family tree, plus titles,
// the Hall and marks (core/grid.ts shapes), for the Grid and the Disc.
//
// DATA=fixtures: one sample world (core/fixtures.ts buildGridFixtures), whose
// journal, callouts and lineage are the agents' minds from buildFixtureMinds.
// DATA=live: journals from each agent's own mind (AgentMind), callouts and
// the family tree from the Agents object (nets from each name's ENS
// odds-record). Titles are read from ENS through the Universal Resolver
// (worker/names/titles.ts, a last-good snapshot); title moments, the Hall and
// marks come from the indexed Titles and record-hook logs (D54–D56).

import type { GridResponse } from '../core/api';
import type { JournalEntry, LineageNode } from '../core/grid';
import { buildGridFixtures } from '../core/fixtures';
import { run } from './api';
import { lineageWithRecords, loadBook } from './book';
import { AGENTS_NAME } from './durable/agents';
import { json } from './http';
import { isLive } from './live/actions';
import { LIVE_LOG_NAME } from './durable/event-log';
import { cachedTitles } from './names/titles';
import { liveSnapshot, snapshot, within, withinOrThrow } from './snapshot';

/** Journal entries per agent on the Grid (each agent's Disc shows its whole journal). */
const PER_AGENT = 15;
/** How long one part of the Grid (a mind, the Agents object) may take before it is left out of this read. */
const PART_MS = 4_000;

/**
 * `strict`: a busy Agents object fails the read (the snapshot then serves the last good Grid
 * instead of storing an empty one). Lenient reads (nothing stored yet) leave those parts empty.
 */
async function liveGrid(env: Env, ctx?: ExecutionContext, strict = true): Promise<GridResponse> {
  const agents = env.AGENTS.getByName(AGENTS_NAME);
  const part = <T,>(p: Promise<T>, empty: T, what: string) => (strict ? withinOrThrow(PART_MS, p, what) : within(PART_MS, p, empty));
  const [callouts, lineage, roster] = await Promise.all([
    part(agents.calloutsAt(100).then((x) => [...x]), [], 'callouts'),
    part(agents.lineage().then((x) => [...x]), [] as LineageNode[], 'lineage'),
    part(agents.mindRoster().then((x) => [...x]), [], 'roster'),
  ]);
  const journals = await Promise.all(
    roster.filter((a) => a.ready && a.status !== 'pruned').map((a) => within(PART_MS, env.MINDS.getByName(a.name).journalEntries(PER_AGENT), [] as JournalEntry[])),
  );
  const journal = journals.flat().sort((a, b) => b.at - a.at);
  const log = env.EVENT_LOG.getByName(LIVE_LOG_NAME);
  // A failing titles read must not take the Grid down: each part falls back to empty.
  const [titles, moments, champions, marks] = await Promise.all([
    cachedTitles(env, ctx).catch(() => []),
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

/**
 * GET /api/grid. DATA=live serves a last-good snapshot (worker/snapshot.ts): fresh for 5 s, the live
 * read waited on for at most 1.5 s, otherwise refreshed in the background, so a busy fleet object or
 * a slow mind never holds the page.
 */
export async function getGrid(env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (isLive(env)) {
    const grid = await snapshot(liveSnapshot(env, ctx, 'grid', 5_000), () => liveGrid(env, ctx)).catch(() => liveGrid(env, ctx, false));
    return json({ ...grid, now: Date.now() } satisfies GridResponse);
  }
  return run(env, async () => {
    const state = await loadBook(env);
    const grid = buildGridFixtures(state.fixtures);
    return json({ ...grid, lineage: lineageWithRecords(grid.lineage, state.people), now: state.now } satisfies GridResponse);
  });
}
