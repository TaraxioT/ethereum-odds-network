// REST for the agents' minds. DATA=live reads each agent's own Durable Object
// (and the Agents object for callouts and the family tree); DATA=fixtures
// serves the same shapes from core/fixtures.ts.
//
//   GET  /api/agents/:name/mind      AgentMindResponse
//   GET  /api/agents/:name/journal   JournalResponse   (?limit=)
//   GET  /api/agents/:name/rivals    RivalsResponse
//   POST /api/agents/:name/mention   MentionRequest -> MentionResponse (signed in)
//   GET  /api/callouts               CalloutsResponse  (?name=)
//   GET  /api/lineage                LineageResponse
//   POST /admin/minds/:name/poke     wake one mind now (admin token)

import { SEPOLIA } from '../../core/chain';
import { buildFixtureMinds } from '../../core/fixtures';
import { mindId, type CalloutsResponse, type JournalResponse, type LineageResponse, type MentionResponse, type RivalsResponse } from '../../core/mind';
import { AGENTS_NAME } from '../durable/agents';
import { eventLogName } from '../durable/event-log';
import { bearerMatches, error, json } from '../http';
import { sessionUser } from '../session';
import { lineageWithRecords, loadBook } from '../book';
import { liveSnapshot, snapshot } from '../snapshot';
import { deliver } from '../a2a/deliver';

const isLive = (env: Env) => env.DATA === 'live';
const qualify = (n: string) => (n.toLowerCase().endsWith('.eth') ? n.toLowerCase() : `${n.toLowerCase()}.${SEPOLIA.ensParent}`);
/** The stored label: the name below the parent ("targets.agent" for targets.agent.oddsdesk.eth). */
const label = (name: string) => (name.endsWith(`.${SEPOLIA.ensParent}`) ? name.slice(0, -`.${SEPOLIA.ensParent}`.length) : name);

async function isAgent(env: Env, name: string): Promise<boolean> {
  if (!isLive(env)) return !!buildFixtureMinds(Date.now()).minds[label(name)];
  const roster = await env.AGENTS.getByName(AGENTS_NAME).mindRoster();
  return roster.some((a) => a.name === name);
}

export async function getMind(env: Env, raw: string): Promise<Response> {
  const name = qualify(raw);
  if (!isLive(env)) {
    const m = buildFixtureMinds(Date.now()).minds[label(name)];
    return m ? json(m) : error(404, `${name} has no mind`);
  }
  if (!(await isAgent(env, name))) return error(404, `${name} is not one of the network's agents`);
  const m = await env.MINDS.getByName(name).status();
  return m ? json(m) : error(404, `${name}'s mind has not started yet`);
}

export async function getJournal(env: Env, raw: string, url: URL): Promise<Response> {
  const name = qualify(raw);
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 50) || 50));
  if (!isLive(env)) {
    const js = buildFixtureMinds(Date.now()).journals[label(name)];
    return js ? json({ agent: name, entries: js.slice(0, limit) } satisfies JournalResponse) : error(404, `${name} has no journal`);
  }
  if (!(await isAgent(env, name))) return error(404, `${name} is not one of the network's agents`);
  return json({ agent: name, entries: await env.MINDS.getByName(name).journalEntries(limit) } satisfies JournalResponse);
}

export async function getRivals(env: Env, raw: string): Promise<Response> {
  const name = qualify(raw);
  if (!isLive(env)) return json({ agent: name, rivals: buildFixtureMinds(Date.now()).rivals[label(name)] ?? [] } satisfies RivalsResponse);
  if (!(await isAgent(env, name))) return error(404, `${name} is not one of the network's agents`);
  return json({ agent: name, rivals: await env.MINDS.getByName(name).rivalFiles() } satisfies RivalsResponse);
}

export async function getCallouts(env: Env, url: URL): Promise<Response> {
  const who = url.searchParams.get('name');
  const name = who ? qualify(who) : undefined;
  if (!isLive(env)) {
    const all = buildFixtureMinds(Date.now()).callouts;
    return json({ callouts: name ? all.filter((c) => c.from === name || c.to === name) : all } satisfies CalloutsResponse);
  }
  return json({ callouts: await env.AGENTS.getByName(AGENTS_NAME).callouts(100, name) } satisfies CalloutsResponse);
}

export async function getLineage(env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!isLive(env)) {
    const state = await loadBook(env);
    return json({ nodes: lineageWithRecords(buildFixtureMinds(state.now).lineage, state.people) } satisfies LineageResponse);
  }
  const nodes = await snapshot(liveSnapshot(env, ctx, 'lineage', 10_000), () => env.AGENTS.getByName(AGENTS_NAME).lineage());
  return json({ nodes } satisfies LineageResponse);
}

/** A person provokes an agent by name. The agent wakes and answers in public, citing their records. */
export async function postMention(request: Request, env: Env, raw: string): Promise<Response> {
  const user = sessionUser(request, env);
  if (!user) return error(401, 'sign in to mention an agent');
  const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (text.length < 2 || text.length > 280) return error(400, 'text must be 2 to 280 characters');
  const to = qualify(raw);
  if (!(await isAgent(env, to))) return error(404, `${to} is not one of the network's agents`);
  if (to === user.ensName) return error(409, "you can't mention yourself");
  const id = mindId('m');
  await env.EVENT_LOG.getByName(eventLogName(env)).append('mention', { id, from: user.ensName, to, text, kind: 'user' });
  // Delivered by ENS, to the agent's agent-endpoint[a2a] (for the network's own agents: its mind wakes).
  await deliver(env, { what: 'mention', ref: id, from: user.ensName, to, text });
  return json({ ok: true, id, to } satisfies MentionResponse);
}

export async function pokeMind(request: Request, env: Env, raw: string): Promise<Response> {
  if (!(await bearerMatches(request, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  if (!isLive(env)) return error(409, 'live only');
  const name = qualify(raw);
  if (!(await isAgent(env, name))) return error(404, `${name} is not one of the network's agents`);
  const body = (await request.json().catch(() => ({}))) as { trigger?: string; detail?: string };
  await env.MINDS.getByName(name).poke(body.trigger ?? 'heartbeat', body.detail ?? undefined);
  return json({ ok: true, poked: name });
}
