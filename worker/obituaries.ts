// GET /api/obituaries (D71): every pruned agent's obituary, newest first, built from the event log in both
// modes (`agent.pruned` events that carry `obituary`), so it never depends on the agents' own tables. An
// obituary written before its successor was born gets the successor from the birth that `replaces` it.
// ?name=<ens name> narrows it to one agent.

import type { ObituariesResponse } from '../core/api';
import type { EventEnvelope } from '../core/events';
import type { Obituary } from '../core/genome';
import { loadBook } from './book';
import { eventLogName } from './durable/event-log';
import { error, json } from './http';
import { liveSnapshot, snapshot } from './snapshot';

/** Obituaries from log events (any order), newest first, each with its successor when a birth names it. */
export function obituariesFrom(events: EventEnvelope[]): Obituary[] {
  const successor = new Map<string, string>();
  for (const e of events) if (e.type === 'agent.spawned' && e.data.birth?.replaces) successor.set(e.data.birth.replaces, e.data.agent);
  const byAgent = new Map<string, { seq: number; obituary: Obituary }>();
  for (const e of events) {
    if (e.type !== 'agent.pruned' || !e.data.obituary) continue;
    const prev = byAgent.get(e.data.agent);
    if (!prev || e.seq > prev.seq) byAgent.set(e.data.agent, { seq: e.seq, obituary: e.data.obituary });
  }
  return [...byAgent.values()]
    .sort((a, b) => b.obituary.diedAt - a.obituary.diedAt || b.seq - a.seq)
    .map(({ obituary: o }) => {
      const next = o.successor ?? successor.get(o.agent);
      return next ? { ...o, successor: next } : o;
    });
}

async function liveObituaries(env: Env, ctx?: ExecutionContext): Promise<Obituary[]> {
  return snapshot(liveSnapshot(env, ctx, 'obituaries', 10_000), async () =>
    obituariesFrom(await env.EVENT_LOG.getByName(eventLogName(env)).latestOfTypes(['agent.pruned', 'agent.spawned'], 500)),
  );
}

/** GET /api/obituaries[?name=] */
export async function getObituaries(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const name = new URL(request.url).searchParams.get('name')?.trim().toLowerCase() || null;
  let list: Obituary[];
  if (env.DATA === 'live') list = await liveObituaries(env, ctx);
  else if (env.DATA === 'fixtures') list = obituariesFrom((await loadBook(env)).events);
  else return error(500, `unknown DATA mode: ${env.DATA}`);
  const body: ObituariesResponse = { obituaries: name ? list.filter((o) => o.agent === name) : list };
  return json(body);
}
