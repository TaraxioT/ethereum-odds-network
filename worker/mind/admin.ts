// Admin for the minds and the evolution loop (D67), bearer ADMIN_TOKEN. The /control page calls these; the
// shapes are in core/api.ts. DATA=fixtures answers the reads from the fixture fleet and refuses writes (409).
//
//   GET  /admin/evolution                      -> EvolutionState
//   POST /admin/evolution {on?, intervalMin?, minAgeMin?, fleetSize?} -> EvolutionState
//   POST /admin/evolution/review               -> ReviewResult (one review now)
//   POST /admin/evolution/seed {force?, on?}   -> the genomes seeded (idempotent; starts the reviews)
//   GET  /admin/minds                          -> AdminMindsResponse
//   POST /admin/minds/:name/pause | /resume    -> { ok: true }
//   POST /admin/minds/pause-all | /resume-all  -> { ok: true; count: number }
//   POST /admin/minds/:name/brain {model, effort}  -> { ok: true; genome }
//   POST /admin/minds/:name/prune {reason}         -> { ok: true; obituary }

import type { AdminMind, AdminMindsResponse, EvolutionState } from '../../core/api';
import { CHAIN } from '../../core/chain';
import { buildFixtureMinds } from '../../core/fixtures';
import { fixtureFitness, fixtureGenome } from '../../core/fixtures-evolution';
import { defaultEvolution } from '../agents/evolution';
import { AGENTS_NAME } from '../durable/agents';
import { bearerMatches, error, json } from '../http';
import { demoPace, mainnetPace } from '../pace';
import { dailyBudget } from './limits';

const isLive = (env: Env) => env.DATA === 'live';
const qualify = (n: string) => (n.toLowerCase().endsWith('.eth') ? n.toLowerCase() : `${n.toLowerCase()}.${CHAIN.ensParent}`);
const labelOf = (name: string) => (name.endsWith(`.${CHAIN.ensParent}`) ? name.slice(0, -`.${CHAIN.ensParent}`.length) : name);
const agents = (env: Env) => env.AGENTS.getByName(AGENTS_NAME);

async function authed(req: Request, env: Env): Promise<Response | null> {
  return (await bearerMatches(req, env.ADMIN_TOKEN)) ? null : error(401, 'unauthorized');
}

async function body(req: Request): Promise<Record<string, unknown>> {
  const b = (await req.json().catch(() => ({}))) as unknown;
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

/** The fixture fleet's minds, in the admin shape (no live state to change). */
function fixtureMinds(env: Env): AdminMind[] {
  const minds = buildFixtureMinds(Date.now()).minds;
  return Object.values(minds).map((m) => {
    // The fixtures key genomes by the name's first label ("versus" for versus.agent.oddsdesk.eth).
    const leaf = m.name.split('.')[0]!;
    const genome = fixtureGenome(leaf);
    const fitness = fixtureFitness(leaf, '0');
    return {
      name: m.name,
      state: m.state,
      paused: false,
      ...(m.wakesAt ? { wakesAt: m.wakesAt } : {}),
      ...(genome ? { genome, generation: 0 } : {}),
      ...(fitness ? { fitness } : {}),
      spentToday: m.ledger.today,
      budget: toUnits(dailyBudget(m.parent === null, demoPace(env))),
    };
  });
}

const toUnits = (n: bigint) => n.toString();

/** GET | POST /admin/evolution, POST /admin/evolution/review, POST /admin/evolution/seed. */
export async function adminEvolution(req: Request, env: Env, what: '' | 'review' | 'seed'): Promise<Response> {
  const denied = await authed(req, env);
  if (denied) return denied;
  if (!isLive(env)) {
    if (what === '' && req.method === 'GET') {
      const d = defaultEvolution(demoPace(env), mainnetPace(env));
      return json({ on: d.on, intervalMin: d.intervalMin, minAgeMin: d.minAgeMin, fleetSize: d.fleetSize } satisfies EvolutionState);
    }
    return error(409, 'live only');
  }
  const a = agents(env);
  try {
    if (what === 'review') return json((await a.evolve(true)) ?? { reason: 'No review: DATA is not live.' });
    if (what === 'seed') {
      const b = await body(req);
      return json(await a.seedEvolution({ ...(b.force === true ? { force: true } : {}), ...(typeof b.on === 'boolean' ? { on: b.on } : {}) }));
    }
    if (req.method === 'GET') return json(await a.evolutionState());
    const res = await a.setEvolution(await body(req));
    return 'error' in res ? error(400, res.error) : json(res);
  } catch (err) {
    return error(409, String(err instanceof Error ? err.message : err).slice(0, 300));
  }
}

/** GET /admin/minds */
export async function adminMinds(req: Request, env: Env): Promise<Response> {
  const denied = await authed(req, env);
  if (denied) return denied;
  if (!isLive(env)) return json({ minds: fixtureMinds(env) } satisfies AdminMindsResponse);
  return json({ minds: await agents(env).adminMinds() } satisfies AdminMindsResponse);
}

/** POST /admin/minds/pause-all | /resume-all */
export async function adminMindsAll(req: Request, env: Env, action: 'pause' | 'resume'): Promise<Response> {
  const denied = await authed(req, env);
  if (denied) return denied;
  if (!isLive(env)) return error(409, 'live only');
  // Stored first: a mind hired after a pause-all starts paused (until resume-all).
  await agents(env).setMindsPaused(action === 'pause');
  const roster = (await agents(env).mindRoster()).filter((r) => r.status !== 'pruned');
  const res = await Promise.allSettled(roster.map((r) => (action === 'pause' ? env.MINDS.getByName(r.name).pause() : env.MINDS.getByName(r.name).resume())));
  return json({ ok: true, count: res.filter((r) => r.status === 'fulfilled').length, pausedAll: action === 'pause' });
}

/** POST /admin/minds/:name/pause | resume | brain | prune */
export async function adminMind(req: Request, env: Env, raw: string, action: 'pause' | 'resume' | 'brain' | 'prune'): Promise<Response> {
  const denied = await authed(req, env);
  if (denied) return denied;
  if (!isLive(env)) return error(409, 'live only');
  const name = qualify(raw);
  const label = labelOf(name);
  const roster = await agents(env).mindRoster();
  if (!roster.some((r) => r.name === name)) return error(404, `${name} is not one of the network's agents`);
  try {
    switch (action) {
      case 'pause':
        return json(await env.MINDS.getByName(name).pause());
      case 'resume':
        return json(await env.MINDS.getByName(name).resume());
      case 'brain': {
        const b = await body(req);
        const res = await agents(env).setBrain(label, b.model, b.effort);
        return 'error' in res ? error(res.status, res.error) : json(res);
      }
      case 'prune': {
        const b = await body(req);
        const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 200) : '';
        if (reason.length < 3) return error(400, 'reason is required (a few words)');
        const res = await agents(env).adminPrune(label, reason);
        return 'error' in res ? error(res.status, res.error) : json(res);
      }
    }
  } catch (err) {
    return error(409, String(err instanceof Error ? err.message : err).slice(0, 300));
  }
}
