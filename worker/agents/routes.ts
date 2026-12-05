// HTTP for the fleet (DATA=live): the fleet view, the demo's review button,
// the documents agents' ENS records point to, and admin controls.

import { AGENTS_NAME } from '../durable/agents';
import { bearerMatches, error, json } from '../http';
import { testLoginEnabled } from '../session';
import { agentSchema } from './records';

const agents = (env: Env) => env.AGENTS.getByName(AGENTS_NAME);

/** GET /.well-known/odds-agent-schema.json: the JSON Schema ENSIP-27 `schema` points to. */
export function schemaDoc(): Response {
  return json(agentSchema(), { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
}

/** GET /agents/:label/registration.json: the ERC-8004 agentURI document. */
export async function registrationDoc(env: Env, label: string): Promise<Response> {
  if (!/^[a-z0-9-]{1,40}$/.test(label)) return error(404, 'not found');
  const doc = await agents(env).registration(label);
  if (!doc) return error(404, `no agent ${label}`);
  return json(doc, { headers: { 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' } });
}

/** GET /api/fleet in DATA=live. */
export async function liveFleet(env: Env): Promise<Response> {
  return json(await agents(env).fleet());
}

/** POST /dev/fleet/tick in DATA=live: one forced review step (spawn, prune or copy) on the next tick. */
export async function liveFleetTick(req: Request, env: Env): Promise<Response> {
  if (!testLoginEnabled(env) && !(await bearerMatches(req, env.ADMIN_TOKEN))) return error(404, 'not found');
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
      const label = url.searchParams.get('label') ?? 'house';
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
      const idx = url.searchParams.get('idx');
      const res = await a.setPreference(label, token, idx ? Number(idx) : undefined);
      return res ? json(res) : error(404, `no agent ${label} with a resolver`);
    }
    case 'payout': {
      const label = url.searchParams.get('label') ?? '';
      const bet = url.searchParams.get('bet') ?? '';
      try {
        const idx = url.searchParams.get('idx');
        const res = await a.payoutNow(label, bet, idx ? Number(idx) : undefined);
        return res ? json(res) : error(404, `no agent ${label}`);
      } catch (err) {
        return error(409, String(err instanceof Error ? err.message : err).slice(0, 300));
      }
    }
    default:
      return error(404, 'not found');
  }
}
