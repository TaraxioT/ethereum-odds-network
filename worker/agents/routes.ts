// HTTP for the fleet (DATA=live): the fleet view, the demo's review button,
// the documents agents' ENS records point to, and admin controls.

import { AGENTS_NAME } from '../durable/agents';
import { bearerMatches, error, json } from '../http';
import { agentSchema } from './records';
import { liveSnapshot, snapshot } from '../snapshot';

const agents = (env: Env) => env.AGENTS.getByName(AGENTS_NAME);

/** GET /.well-known/odds-agent-schema.json: the JSON Schema ENSIP-27 `schema` points to. */
export function schemaDoc(): Response {
  return json(agentSchema(), { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
}

/** GET /agents/:label/registration.json: the ERC-8004 agentURI document. */
export async function registrationDoc(env: Env, label: string): Promise<Response> {
  if (!/^[a-z0-9.-]{1,80}$/.test(label)) return error(404, 'not found');
  const doc = await agents(env).registration(label);
  if (!doc) return error(404, `no agent ${label}`);
  return json(doc, { headers: { 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' } });
}

/**
 * GET /api/fleet in DATA=live, from a last-good snapshot (worker/snapshot.ts): fresh for 8 s, the
 * Agents object waited on for at most 1.5 s, otherwise refreshed in the background.
 */
export async function liveFleet(env: Env, ctx?: ExecutionContext): Promise<Response> {
  const fleet = await snapshot(liveSnapshot(env, ctx, 'fleet', 8_000), () => agents(env).fleet());
  return json({ ...fleet, now: Date.now() });
}

/**
 * POST /dev/fleet/tick in DATA=live: one forced review step (spawn, prune or copy) on the next tick.
 * It spends real USDC and names, so it takes the admin bearer even while test login is on.
 */
export async function liveFleetTick(req: Request, env: Env): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  return json({ ok: true, ...(await agents(env).forceReview()) }, { status: 202 });
}

/** /admin/fleet/*: start/stop the loop, provisioning progress, verification, recent actions. */
export async function adminFleet(req: Request, env: Env, what: string): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  const a = agents(env);
  const url = new URL(req.url);
  switch (what) {
    case 'start':
      return json(await a.start());
    case 'stop':
      await a.stop();
      return json({ stopped: true });
    case 'names':
      return json(await a.names());
    case 'actions':
      return json(await a.actions(Number(url.searchParams.get('limit') ?? 50) || 50));
    case 'verify': {
      const label = url.searchParams.get('label') ?? 'agent';
      const rep = await a.verify(label);
      return rep ? json(rep) : error(404, `no agent ${label}`);
    }
    case 'quote': {
      const body = (await req.json().catch(() => null)) as { params?: unknown; durationS?: number } | null;
      if (!body?.params) return error(400, 'params is required');
      const { checkOfferParams } = await import('../live/params');
      const q = await a.quote(checkOfferParams(body.params), body.durationS);
      return q ? json(q) : error(409, 'no agent will quote that now');
    }
    case 'preference': {
      const label = url.searchParams.get('label') ?? '';
      const token = (url.searchParams.get('token') ?? '').toUpperCase();
      if (token !== 'USDC' && token !== 'ETH') return error(400, 'token must be USDC or ETH');
      const res = await a.setPreference(label, token);
      return res ? json(res) : error(404, `no agent ${label} with a resolver`);
    }
    case 'handover': {
      if (req.method !== 'POST') return error(405, 'POST');
      return json(await a.handoverAll());
    }
    case 'departments': {
      // D74: reissue the lapsed targets and versus, issue markets; closing is kept. Issuing runs on the next ticks.
      if (req.method !== 'POST') return error(405, 'POST');
      return json(await a.departments());
    }
    case 'hire': {
      // D74: a worker for every job with nobody on it, or for one job: {"job": "eth-closes"}.
      if (req.method !== 'POST') return error(405, 'POST');
      const body = (await req.json().catch(() => null)) as { job?: unknown } | null;
      const res = await a.hire(typeof body?.job === 'string' ? body.job : undefined);
      return 'error' in res ? error(400, res.error) : json(res);
    }
    case 'endpoints': {
      // Each finished agent's own wallet rewrites its agent-endpoint records to /mcp/<name> and /a2a/<name>/agent-card.json.
      if (req.method !== 'POST') return error(405, 'POST');
      return json(await a.rewriteEndpoints());
    }
    case 'agenturi': {
      // Each agent's own wallet repoints its ERC-8004 entry (setAgentURI) to /agents/<label>/registration.json.
      if (req.method !== 'POST') return error(405, 'POST');
      return json(await a.repointAgentURIs());
    }
    case 'sync': {
      if (req.method !== 'POST') return error(405, 'POST');
      const label = url.searchParams.get('label') ?? '';
      const res = await a.syncRecord(label);
      return res ? json(res) : error(404, `no agent ${label}`);
    }
    case 'payout': {
      const label = url.searchParams.get('label') ?? '';
      const bet = url.searchParams.get('bet') ?? '';
      try {
        const res = await a.payoutNow(label, bet);
        return res ? json(res) : error(404, `no agent ${label}`);
      } catch (err) {
        return error(409, String(err instanceof Error ? err.message : err).slice(0, 300));
      }
    }
    default:
      return error(404, 'not found');
  }
}
