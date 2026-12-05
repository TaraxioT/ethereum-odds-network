// Worker entry. Static assets (the React app) are served by the assets layer;
// only the paths in `assets.run_worker_first` reach this handler.

import {
  cancelOffer,
  devReset,
  getBet,
  getFeed,
  getMe,
  getOffer,
  getOffers,
  getPeople,
  getPrices,
  getProfile,
  postOffer,
  sideBet,
  takeOffer,
} from './api';
import { ensureSeeded } from './book';
import { AGENTS_NAME } from './durable/agents';
import { EVENT_LOG_NAME } from './durable/event-log';
import { KEEPER_NAME } from './durable/keeper';
import { health } from './health';
import { bearerMatches, error, json } from './http';
import { devLogin, logout } from './session';

export { Agents } from './durable/agents';
export { EventLog } from './durable/event-log';
export { Keeper } from './durable/keeper';

type Handler = (request: Request, env: Env, ctx: ExecutionContext, params: Record<string, string>) => Response | Promise<Response>;

interface Route {
  method: string;
  pattern: URLPattern;
  handler: Handler;
}

const route = (method: string, pathname: string, handler: Handler): Route => ({
  method,
  pattern: new URLPattern({ pathname }),
  handler,
});

const routes: Route[] = [
  route('GET', '/api/health', async (_req, env) => json(await health(env))),
  route('GET', '/api/feed', (req, env) => getFeed(env, new URL(req.url))),
  route('GET', '/api/offers', (_req, env) => getOffers(env)),
  route('POST', '/api/offers', (req, env) => postOffer(req, env)),
  route('GET', '/api/offers/:id', (_req, env, _ctx, p) => getOffer(env, decodeURIComponent(p.id!))),
  route('POST', '/api/offers/:id/take', (req, env, _ctx, p) => takeOffer(req, env, decodeURIComponent(p.id!))),
  route('POST', '/api/offers/:id/cancel', (req, env, _ctx, p) => cancelOffer(req, env, decodeURIComponent(p.id!))),
  route('GET', '/api/bets/:id', (_req, env, _ctx, p) => getBet(env, decodeURIComponent(p.id!))),
  route('POST', '/api/bets/:id/side', (req, env, _ctx, p) => sideBet(req, env, decodeURIComponent(p.id!))),
  route('GET', '/api/profiles/:name', (_req, env, _ctx, p) => getProfile(env, decodeURIComponent(p.name!))),
  route('GET', '/api/people', (_req, env) => getPeople(env)),
  route('GET', '/api/prices', (req, env) => getPrices(env, new URL(req.url))),
  route('GET', '/api/me', (req, env) => getMe(req, env)),
  route('POST', '/api/logout', (req) => logout(req)),
  route('GET', '/dev/login', (req, env) => devLogin(req, env)),
  route('POST', '/dev/reset', (_req, env) => devReset(env)),
  route('GET', '/admin/status', async (req, env) => {
    if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
    const [keeper, agents] = await Promise.all([
      env.KEEPER.getByName(KEEPER_NAME).status(),
      env.AGENTS.getByName(AGENTS_NAME).status(),
    ]);
    return json({ keeper, agents, settlements: [] });
  }),
  route('GET', '/ws', async (req, env) => {
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return error(426, 'expected a WebSocket upgrade');
    }
    const log = env.EVENT_LOG.getByName(EVENT_LOG_NAME);
    // In fixtures mode, make sure the log holds a fresh sample history.
    if (env.DATA === 'fixtures') await ensureSeeded(env);
    return log.fetch(req);
  }),
];

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    let methodMismatch = false;
    for (const r of routes) {
      const match = r.pattern.exec({ pathname: url.pathname });
      if (!match) continue;
      if (r.method !== request.method && !(r.method === 'GET' && request.method === 'HEAD')) {
        methodMismatch = true;
        continue;
      }
      try {
        return await r.handler(request, env, ctx, match.pathname.groups as Record<string, string>);
      } catch (err) {
        console.error(JSON.stringify({ msg: 'route failed', path: url.pathname, error: String(err) }));
        return error(500, 'internal error');
      }
    }
    if (methodMismatch) return error(405, 'method not allowed');
    return error(404, 'not found');
  },
} satisfies ExportedHandler<Env>;
