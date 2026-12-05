// Read routes for titles, the Hall, marks and lineage (core/grid.ts shapes).
// DATA=fixtures: deterministic samples from core/fixtures.ts. DATA=live: titles and lineage are read from
// ENS through the Universal Resolver (plus the Titles contract for leases); the Hall and marks come from the
// indexed chain logs (ChampionCrowned, MarkWritten).

import type { ChampionsResponse, LineageResponse, MarksResponse, TitlesResponse } from '../core/api';
import { fixtureChampions, fixtureLineage, fixtureMarks, fixtureTitles } from '../core/fixtures';
import { run } from './api';
import { ensureSeeded } from './book';
import { LIVE_LOG_NAME, type LiveResult } from './durable/event-log';
import { error, json } from './http';
import { readLineage } from './names/lineage';
import { readTitles } from './names/titles';

const live = (env: Env) => env.DATA === 'live';
const log = (env: Env) => env.EVENT_LOG.getByName(LIVE_LOG_NAME);
const reply = <T>(r: LiveResult<T>): Response => (r.ok ? json(r.value) : error(r.status, r.error));

/** GET /api/titles */
export function getTitles(env: Env): Promise<Response> {
  if (live(env)) return readTitles(env).then((titles) => json({ titles } satisfies TitlesResponse));
  return run(env, async () => json({ titles: fixtureTitles(await ensureSeeded(env)) } satisfies TitlesResponse));
}

/** GET /api/champions */
export async function getChampions(env: Env): Promise<Response> {
  if (live(env)) return reply(await log(env).liveChampions());
  return run(env, async () => json({ champions: fixtureChampions(await ensureSeeded(env)) } satisfies ChampionsResponse));
}

/** GET /api/marks?name= */
export async function getMarks(env: Env, url: URL): Promise<Response> {
  const name = url.searchParams.get('name') ?? undefined;
  if (live(env)) return reply(await log(env).liveMarks(name));
  return run(env, async () => {
    const marks = fixtureMarks(await ensureSeeded(env));
    return json({ marks: name ? marks.filter((m) => m.on === name) : marks } satisfies MarksResponse);
  });
}

/** GET /api/lineage */
export async function getLineage(env: Env): Promise<Response> {
  if (live(env)) {
    const r = await log(env).liveAgentNames();
    if (!r.ok) return reply(r);
    return json({ nodes: await readLineage(env, r.value) } satisfies LineageResponse);
  }
  return run(env, async () => json({ nodes: fixtureLineage() } satisfies LineageResponse));
}
