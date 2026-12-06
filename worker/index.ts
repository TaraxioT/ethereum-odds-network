// Worker entry. Static assets (the React app) are served by the assets layer;
// only the paths in `assets.run_worker_first` reach this handler.

import { NAMES_NAME } from './durable/names';
import {
  cancelOffer,
  devReset,
  devSettle,
  getBet,
  getOffer,
  getOffers,
  getPeople,
  getPrices,
  postOffer,
  sideBet,
  takeOffer,
} from './api';
import { adminStatus } from './admin';
import { migrateWallets } from './wallets/migrate';
import { ensureSeeded } from './book';
import { getChampions, getMarks, getTitles } from './grid-api';
import { LIVE_LOG_NAME, eventLogName } from './durable/event-log';
import { KEEPER_NAME } from './durable/keeper';
import { health } from './health';
import { bearerMatches, error, json } from './http';
import { devLogin, logout } from './session';
import { claimAgent, devFleetTick, fundAgent, getConnect, getFleet, getProfile, react, setFollow } from './social';
import { checkName, createSession, devIssueName, getConfig, getMeWithName, mintName } from './auth/session';
import { isLive, liveCancelOffer, liveClaim, livePostOffer, liveSideBet, liveTakeOffer, reportTx } from './live/actions';
import { getUniswapQuote } from './uniswap/rest';
import { betMine } from './live/mine';
import { betPayout, getPaymentPreference, setPaymentPreference } from './live/pay';
import { publicFeed } from './feed';
import { getGrid } from './grid';
import { adminFleet, liveFleet, liveFleetTick, registrationDoc, schemaDoc } from './agents/routes';
import { getAgentCard, getAgentCardFor } from './mcp/card';
import { getCallouts, getJournal, getLineage, getMind, getRivals, pokeMind, postMention } from './mind/routes';
import { adminEvolution, adminMind, adminMinds, adminMindsAll } from './mind/admin';
import { V1_ROUTES, runV1 } from './mcp/rest';
import { handleMcp } from './mcp/server';
import { checkAgentName, liveClaimAgent, liveFundAgent, liveGetConnect } from './tokens/agents';
import { authorizeGet, authorizePost } from './oauth/authorize';
import { PRM_PREFIX, agentMetadataPath, bypassProvider, oauthOrigin, providerFor } from './oauth/provider';
import { handleAgentMcp } from './mcp/agent';
import { issueApiToken, listApiTokens, revokeApiToken } from './tokens/routes';
import { getTree, liveTree } from './tree';
import { logStore, refreshSnapshot } from './snapshot';
import { readTitles } from './names/titles';
import { adminBackfillTakers, adminMigrateResolvers } from './names/migrate-route';
import { getObituaries } from './obituaries';
import { adminCups, getCup, getCups } from './cups/routes';
import { getCupMe, postCupJoin } from './cups/join';

import { AGENTS_NAME } from './durable/agents';
import { HEDERA_DESK_NAME } from './durable/hedera';
import { adminCheck, adminDesk, adminNames, getDesk, getHederaBet, getHederaDecisions, getHederaHowTo, getHederaOffers, getIdentity, getRegistration, postHederaPlayer, postHederaTx, postOwner } from './hedera/routes';
import { adminX402Check, fairOdds, getScorecard } from './hedera/paid';
export { Agents } from './durable/agents';
export { AgentMind } from './durable/mind';
export { EventLog } from './durable/event-log';
export { Keeper } from './durable/keeper';
export { HederaDesk } from './durable/hedera';
export { Names } from './durable/names';
export { TxSender } from './wallets/sender';
export { Tokens } from './tokens/store';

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
  route('GET', '/api/feed', (req, env) => publicFeed(req, env)),
  route('GET', '/api/offers', (req, env) => getOffers(env, req)),
  route('POST', '/api/offers', (req, env) => (isLive(env) ? livePostOffer(req, env) : postOffer(req, env))),
  route('GET', '/api/offers/:id', (_req, env, _ctx, p) => getOffer(env, decodeURIComponent(p.id!))),
  route('POST', '/api/offers/:id/take', (req, env, _ctx, p) => (isLive(env) ? liveTakeOffer : takeOffer)(req, env, decodeURIComponent(p.id!))),
  route('POST', '/api/offers/:id/cancel', (req, env, _ctx, p) => (isLive(env) ? liveCancelOffer : cancelOffer)(req, env, decodeURIComponent(p.id!))),
  route('GET', '/api/bets/:id', (req, env, _ctx, p) => getBet(env, decodeURIComponent(p.id!), req)),
  route('GET', '/api/bets/:id/mine', (req, env, _ctx, p) => betMine(req, env, decodeURIComponent(p.id!))),
  route('POST', '/api/bets/:id/react', (req, env, _ctx, p) => react(req, env, decodeURIComponent(p.id!))),
  route('POST', '/api/bets/:id/side', (req, env, _ctx, p) => (isLive(env) ? liveSideBet : sideBet)(req, env, decodeURIComponent(p.id!))),
  route('POST', '/api/bets/:id/payout', (req, env, _ctx, p) => (isLive(env) ? betPayout(req, env, decodeURIComponent(p.id!)) : error(409, 'payouts in another token are live-only'))),
  route('GET', '/api/me/payment-preference', (req, env) => (isLive(env) ? getPaymentPreference(req, env) : error(409, 'live-only'))),
  route('POST', '/api/me/payment-preference', (req, env) => (isLive(env) ? setPaymentPreference(req, env) : error(409, 'live-only'))),
  route('POST', '/api/claim', (req, env) => (isLive(env) ? liveClaim(req, env) : json({ ok: true, claimed: '0' }))),
  route('POST', '/api/tx', (req, env) => reportTx(req, env)),
  route('POST', '/api/session', (req, env) => createSession(req, env)),
  route('GET', '/api/names/check', (req, env) => checkName(req, env)),
  route('POST', '/api/names', (req, env) => mintName(req, env)),
  route('GET', '/authorize', (req, env) => authorizeGet(req, env)),
  route('POST', '/authorize', (req, env) => authorizePost(req, env)),
  route('GET', '/api/config', (_req, env) => getConfig(env)),
  route('POST', '/dev/issue-name', (req, env) => devIssueName(req, env)),
  route('GET', '/api/profiles/:name', (req, env, _ctx, p) => getProfile(req, env, decodeURIComponent(p.name!))),
  route('POST', '/api/profiles/:name/follow', (req, env, _ctx, p) => setFollow(req, env, decodeURIComponent(p.name!), true)),
  route('POST', '/api/profiles/:name/unfollow', (req, env, _ctx, p) => setFollow(req, env, decodeURIComponent(p.name!), false)),
  route('GET', '/api/grid', (_req, env, ctx) => getGrid(env, ctx)),
  route('GET', '/api/fleet', (_req, env, ctx) => (isLive(env) ? liveFleet(env, ctx) : getFleet(env))),
  route('GET', '/api/agents/connect', (req, env) => (isLive(env) ? liveGetConnect(req, env) : getConnect(req, env))),
  route('GET', '/api/agents/check', (req, env) => checkAgentName(req, env)),
  route('POST', '/api/agents', (req, env) => (isLive(env) ? liveClaimAgent(req, env) : claimAgent(req, env))),
  route('GET', '/api/agents/:name/mind', (_req, env, _ctx, p) => getMind(env, decodeURIComponent(p.name!))),
  route('GET', '/api/agents/:name/journal', (req, env, _ctx, p) => getJournal(env, decodeURIComponent(p.name!), new URL(req.url))),
  route('GET', '/api/agents/:name/rivals', (_req, env, _ctx, p) => getRivals(env, decodeURIComponent(p.name!))),
  route('POST', '/api/agents/:name/mention', (req, env, _ctx, p) => postMention(req, env, decodeURIComponent(p.name!))),
  route('GET', '/api/callouts', (req, env) => getCallouts(env, new URL(req.url))),
  route('GET', '/api/lineage', (_req, env, ctx) => getLineage(env, ctx)),
  // D71: the whole namespace as ENS holds it, and every pruned agent's obituary (from the event log).
  route('GET', '/api/tree', (_req, env, ctx) => getTree(env, ctx)),
  route('GET', '/api/obituaries', (req, env, ctx) => getObituaries(req, env, ctx)),
  route('POST', '/admin/minds/:name/poke', (req, env, _ctx, p) => pokeMind(req, env, decodeURIComponent(p.name!))),
  // D67: the minds and the evolution loop (worker/mind/admin.ts).
  route('GET', '/admin/evolution', (req, env) => adminEvolution(req, env, '')),
  route('POST', '/admin/evolution', (req, env) => adminEvolution(req, env, '')),
  route('POST', '/admin/evolution/review', (req, env) => adminEvolution(req, env, 'review')),
  route('POST', '/admin/evolution/seed', (req, env) => adminEvolution(req, env, 'seed')),
  route('GET', '/admin/minds', (req, env) => adminMinds(req, env)),
  route('POST', '/admin/minds/pause-all', (req, env) => adminMindsAll(req, env, 'pause')),
  route('POST', '/admin/minds/resume-all', (req, env) => adminMindsAll(req, env, 'resume')),
  route('POST', '/admin/minds/:name/pause', (req, env, _ctx, p) => adminMind(req, env, decodeURIComponent(p.name!), 'pause')),
  route('POST', '/admin/minds/:name/resume', (req, env, _ctx, p) => adminMind(req, env, decodeURIComponent(p.name!), 'resume')),
  route('POST', '/admin/minds/:name/brain', (req, env, _ctx, p) => adminMind(req, env, decodeURIComponent(p.name!), 'brain')),
  route('POST', '/admin/minds/:name/prune', (req, env, _ctx, p) => adminMind(req, env, decodeURIComponent(p.name!), 'prune')),
  route('POST', '/api/agents/:name/fund', (req, env, _ctx, p) => (isLive(env) ? liveFundAgent : fundAgent)(req, env, decodeURIComponent(p.name!))),
  route('POST', '/api/tokens', (req, env) => issueApiToken(req, env)),
  route('GET', '/api/tokens', (req, env) => listApiTokens(req, env)),
  route('DELETE', '/api/tokens/:id', (req, env, _ctx, p) => revokeApiToken(req, env, decodeURIComponent(p.id!))),
  route('POST', '/mcp', (req, env) => handleMcp(req, env)),
  route('GET', '/mcp', (req, env) => handleMcp(req, env)),
  route('DELETE', '/mcp', (req, env) => handleMcp(req, env)),
  // One agent's own MCP server, routed by its ENS name (its agent-endpoint[mcp]); reads work signed out.
  route('POST', '/mcp/:name', (req, env, _ctx, p) => handleAgentMcp(req, env, p.name!)),
  route('GET', '/mcp/:name', (req, env, _ctx, p) => handleAgentMcp(req, env, p.name!)),
  route('DELETE', '/mcp/:name', (req, env, _ctx, p) => handleAgentMcp(req, env, p.name!)),
  // One agent's own A2A card (its agent-endpoint[a2a]), built from its ENS records.
  route('GET', '/a2a/:name/agent-card.json', (req, env, _ctx, p) => getAgentCardFor(req, env, decodeURIComponent(p.name!))),
  ...V1_ROUTES.map((r) => route(r.method, r.path, (req, env, _ctx, p) => runV1(r, req, env, p))),
  route('GET', '/.well-known/agent-card.json', (req) => getAgentCard(req)),
  route('GET', '/api/people', (_req, env) => getPeople(env)),
  route('GET', '/api/titles', (_req, env, ctx) => getTitles(env, ctx)),
  route('GET', '/api/champions', (_req, env) => getChampions(env)),
  // D79: the Agentic Markets Cup (worker/cups).
  route('GET', '/api/cups', (_req, env, ctx) => getCups(env, ctx)),
  route('GET', '/api/cups/:name', (_req, env, ctx, p) => getCup(env, decodeURIComponent(p.name!), ctx)),
  // D83: one-tap join for a verified X sign-in; the relayer admits the person on chain.
  route('GET', '/api/cups/:name/me', (req, env, ctx, p) => getCupMe(req, env, decodeURIComponent(p.name!), ctx)),
  route('POST', '/api/cups/:name/join', (req, env, ctx, p) => postCupJoin(req, env, decodeURIComponent(p.name!), ctx)),
  route('POST', '/admin/cups/:what', (req, env, _ctx, p) => adminCups(req, env, p.what!)),
  route('GET', '/api/marks', (req, env) => getMarks(env, new URL(req.url))),
  route('GET', '/api/prices', (req, env) => getPrices(env, new URL(req.url))),
  route('GET', '/api/me', (req, env) => getMeWithName(req, env)),
  route('GET', '/api/uniswap/quote', (req, env) => getUniswapQuote(req, env)),
  route('POST', '/api/logout', (req) => logout(req)),
  route('GET', '/dev/login', (req, env) => devLogin(req, env)),
  route('POST', '/dev/reset', (_req, env) => devReset(env)),
  route('POST', '/dev/settle/:id', (req, env, _ctx, p) => devSettle(req, env, decodeURIComponent(p.id!))),
  route('POST', '/dev/fleet/tick', (req, env) => (isLive(env) ? liveFleetTick(req, env) : devFleetTick(env))),
  route('GET', '/.well-known/odds-agent-schema.json', () => schemaDoc()),
  route('GET', '/agents/:label/registration.json', (_req, env, _ctx, p) => registrationDoc(env, decodeURIComponent(p.label!))),
  route('GET', '/admin/fleet/:what', (req, env, _ctx, p) => adminFleet(req, env, p.what!)),
  route('POST', '/admin/fleet/:what', (req, env, _ctx, p) => adminFleet(req, env, p.what!)),
  route('POST', '/admin/names/handover', async (req, env) => {
    // D63: the relayer hands a finished person's (or person's agent's) records over to the name's own wallet.
    if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
    const body = (await req.json().catch(() => ({}))) as { label?: unknown };
    if (typeof body.label !== 'string') return error(400, 'label is required');
    try {
      return json(await env.NAMES.getByName(NAMES_NAME).handover(body.label));
    } catch (err) {
      return error(409, String(err instanceof Error ? err.message : err).slice(0, 300));
    }
  }),
  route('POST', '/admin/names/endpoints', async (req, env) => {
    // People's agents: each one's own wallet rewrites its agent-endpoint records ({label} for one, {} for all).
    if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
    if (env.DATA !== 'live') return error(409, 'live only');
    const body = (await req.json().catch(() => ({}))) as { label?: unknown };
    if (body.label !== undefined && typeof body.label !== 'string') return error(400, 'label must be a string');
    try {
      return json(await env.NAMES.getByName(NAMES_NAME).endpoints(body.label as string | undefined));
    } catch (err) {
      return error(409, String(err instanceof Error ? err.message : err).slice(0, 300));
    }
  }),
  // D84: every live name to a fresh resolver where the hook that writes both sides holds odds-record; then the
  // takers' side of bets settled before the switch.
  route('POST', '/admin/names/migrate-resolvers', (req, env) => adminMigrateResolvers(req, env)),
  route('POST', '/admin/names/backfill-takers', (req, env) => adminBackfillTakers(req, env)),
  route('POST', '/admin/wallets', async (req, env) => {
    if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
    if (env.DATA !== 'live') return error(409, 'wallets are only for DATA=live');
    return json({ ok: true, parties: await migrateWallets(env) });
  }),
  route('GET', '/admin/status', async (req, env) => {
    if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
    return json(await adminStatus(env));
  }),
  route('GET', '/api/hedera/desk', (req, env) => getDesk(req, env)),
  route('GET', '/api/hedera/x402/fair-odds', (req, env, ctx) => fairOdds(req, env, (p) => ctx.waitUntil(p))),
  route('GET', '/api/hedera/scorecard', (_req, env) => getScorecard(env)),
  route('POST', '/admin/hedera/x402-check', (req, env) => adminX402Check(req, env)),
  route('POST', '/api/hedera/owner/:action', (req, env, _ctx, p) => postOwner(req, env, p.action!)),
  // The open Hedera book (D89): reads and unsigned transactions for outside agents, and a person's gas top-up.
  route('GET', '/api/hedera/offers', (req, env) => getHederaOffers(req, env)),
  route('GET', '/api/hedera/bets/:id', (_req, env, _ctx, p) => getHederaBet(env, p.id!)),
  route('GET', '/api/hedera/decisions', (req, env) => getHederaDecisions(req, env)),
  route('GET', '/api/hedera/how-to-bet', () => getHederaHowTo()),
  route('POST', '/api/hedera/tx', (req, env) => postHederaTx(req, env)),
  route('POST', '/api/hedera/player', (req, env) => postHederaPlayer(req, env)),
  route('POST', '/admin/hedera/desk', (req, env) => adminDesk(req, env)),
  route('GET', '/admin/hedera/check', (req, env) => adminCheck(req, env)),
  route('GET', '/api/hedera/agents/:leaf/registration.json', (_req, _env, _ctx, p) => getRegistration(decodeURIComponent(p.leaf!))),
  route('GET', '/api/hedera/identity', () => getIdentity()),
  route('POST', '/admin/hedera/names', (req, env) => adminNames(req, env)),
  route('GET', '/ws', async (req, env) => {
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return error(426, 'expected a WebSocket upgrade');
    }
    const log = env.EVENT_LOG.getByName(eventLogName(env));
    // In fixtures mode, make sure the log holds a fresh sample history.
    if (env.DATA === 'fixtures') await ensureSeeded(env);
    return log.fetch(req);
  }),
];

let agentsKicked = false;

/** The app's own router: every route above, plus the agents' loop kick. */
const app = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // DATA=live: make sure the agents' loop is armed (once per isolate; the alarm keeps itself going).
    // AGENTS_ENABLED=false (local dev against Sepolia) leaves the fleet to the deployed Worker.
    if (isLive(env) && !agentsKicked && (env as unknown as { AGENTS_ENABLED?: string }).AGENTS_ENABLED !== 'false') {
      agentsKicked = true;
      ctx.waitUntil(env.AGENTS.getByName(AGENTS_NAME).start().catch(() => (agentsKicked = false)));
    }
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
} satisfies ExportedHandler<Env> & { fetch: (r: Request, e: Env, c: ExecutionContext) => Promise<Response> };

export default {
  // On https (and loopback) the OAuth provider fronts the app: it guards /mcp and serves the
  // OAuth metadata, registration and token endpoints; everything else reaches the router.
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const origin = oauthOrigin(url);
    if (!origin) return app.fetch(request, env, ctx);
    // /mcp/<name> without a token: a signed-out reader, served by the app (write tools say how to sign in).
    if (bypassProvider(request, url)) return app.fetch(request, env, ctx);
    // The provider caches its helpers on env (env.OAUTH_PROVIDER, set once), and env is shared by
    // every request in the isolate. Two hosts serve this Worker, so each request gets its own env:
    // otherwise /authorize could check the audience against another origin's resource.
    // (An own, writable OAUTH_PROVIDER slot: the provider's assignment lands here and never on the
    // shared env, even where env is a proxy.)
    const own = Object.create(env, { OAUTH_PROVIDER: { value: undefined, writable: true, enumerable: false, configurable: true } }) as Env;
    // Clients that derive the metadata URL from /mcp/<name> get the base resource's document.
    if (agentMetadataPath(url.pathname)) return providerFor(origin, app).fetch(new Request(`${origin}${PRM_PREFIX}/mcp`, request), own, ctx);
    return providerFor(origin, app).fetch(request, own, ctx);
  },

  // Cron (every minute): keep the keeper's alarm scheduled after deploys (no-op unless DATA=live),
  // and the Hedera desk's while it is turned on. A desk failure never touches the keeper.
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(env.KEEPER.getByName(KEEPER_NAME).poke().then(() => undefined));
    if (env.DATA === 'live') ctx.waitUntil(env.EVENT_LOG.getByName(LIVE_LOG_NAME).keepAlive());
    // The slow live reads (fleet, the ENS tree, titles) are refreshed here too, with the cron's longer wall time,
    // so a read that outlives a request's 30 s background window still lands (it left /api/tree stale for good).
    if (env.DATA === 'live') ctx.waitUntil(refreshLiveSnapshots(env, ctx));
    ctx.waitUntil(
      env.HEDERA.getByName(HEDERA_DESK_NAME)
        .poke()
        .then(() => undefined)
        .catch((err: unknown) => console.error(JSON.stringify({ msg: 'hedera desk poke failed', error: String(err) }))),
    );
  },
} satisfies ExportedHandler<Env>;

/** One pass over the slow live snapshots, one after another, each failure logged and skipped. */
async function refreshLiveSnapshots(env: Env, ctx: ExecutionContext): Promise<void> {
  const store = logStore(env);
  const jobs: Array<[string, () => Promise<unknown>]> = [
    ['fleet', () => env.AGENTS.getByName(AGENTS_NAME).fleet()],
    ['titles', () => readTitles(env)],
    ['tree', () => liveTree(env, ctx)],
  ];
  for (const [key, load] of jobs) {
    try {
      await refreshSnapshot({ key, store }, load);
    } catch (err) {
      console.error(JSON.stringify({ msg: 'snapshot refresh failed', key, error: String(err).slice(0, 300) }));
    }
  }
}
