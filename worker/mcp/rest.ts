// REST v1: the MCP tools over plain HTTP, same inputs and same JSON.
//   GET  /api/v1/odds?template=head-to-head&a=SOL/USD&b=ETH/USD&minutes=60   (or params=<json>)
//   GET  /api/v1/offers?template=&feed=&name=&limit=
//   POST /api/v1/offers               { template, params, myStake, theirStake, minutes?, expiresInMinutes?, challengeTo? }
//   POST /api/v1/offers/:id/take      { amount? }
//   POST /api/v1/bets/:id/side        { side, amount }
//   POST /api/v1/challenges           { name, template, params, myStake, theirStake, minutes? }
//   POST /api/v1/claim                { betId? }
//   GET  /api/v1/events?after=&limit=
//   GET  /api/v1/events/wait?after=&timeoutMs=   (long poll, at most 25 s)
//   GET  /api/v1/profiles/:name
//   GET  /api/v1/me
// Authorization: Bearer <API token>, required for POSTs and /me.

import { error, json } from '../http';
import { tokenOwner } from '../tokens/routes';
import { asServiceError, challenge, claim, getEvents, waitForEvents, getOdds, getProfile, listOffers, myAgent, postOffer, sideBet, takeOffer, type Caller } from './service';

const NUMERIC = new Set(['lineCents', 'lowCents', 'highCents', 'moveBps']);
const PARAM_KEYS = ['a', 'b', 'feed', 'lineCents', 'direction', 'side', 'lowCents', 'highCents', 'moveBps'];

const num = (v: string | null): number | undefined => (v === null || v === '' ? undefined : Number(v));

/** Template params from a query string: `params=<json>` or flat keys (a, b, feed, lineCents, ...). */
export function queryParams(url: URL): Record<string, unknown> {
  const raw = url.searchParams.get('params');
  if (raw) {
    try {
      const v = JSON.parse(raw) as unknown;
      if (v && typeof v === 'object') return v as Record<string, unknown>;
    } catch {
      /* fall through to flat keys */
    }
  }
  const out: Record<string, unknown> = {};
  for (const k of PARAM_KEYS) {
    const v = url.searchParams.get(k);
    if (v !== null) out[k] = NUMERIC.has(k) ? Number(v) : v;
  }
  return out;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text) return {};
  const v = JSON.parse(text) as unknown;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new SyntaxError('expected a JSON object');
  return v as Record<string, unknown>;
}

type Op = (env: Env, caller: Caller, url: URL, body: Record<string, unknown>, params: Record<string, string>) => Promise<unknown>;

export interface V1Route {
  method: 'GET' | 'POST';
  path: string;
  op: Op;
  /** Needs a token (moves money, or reads your own agent). */
  write?: boolean;
}

/** Run one v1 operation: token check, JSON body, ServiceError -> status. */
export async function runV1(r: V1Route, request: Request, env: Env, params: Record<string, string>): Promise<Response> {
  const owner = await tokenOwner(request, env);
  if (owner === 'invalid') return error(401, 'that API token is not valid (revoked or mistyped)');
  if (r.write && !owner) return error(401, 'send Authorization: Bearer <API token> (issue one on /agents/connect)');
  let body: Record<string, unknown> = {};
  if (request.method === 'POST') {
    try {
      body = await readJson(request);
    } catch {
      return error(400, 'expected a JSON body');
    }
  }
  try {
    const out = await r.op(env, { owner }, new URL(request.url), body, params);
    return json(out, { status: request.method === 'POST' ? 201 : 200 });
  } catch (err) {
    const known = asServiceError(err);
    if (known) return error(known.status, known.message);
    throw err;
  }
}

const q = (url: URL, k: string) => url.searchParams.get(k);
/** Only the keys whose value is defined (exactOptionalPropertyTypes-friendly). */
function defined<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && !(typeof v === 'number' && Number.isNaN(v)))) as T;
}

export const V1_ROUTES: V1Route[] = [
  {
    method: 'GET',
    path: '/api/v1/odds',
    op: (env, c, url) => getOdds(env, c, defined({ template: q(url, 'template') ?? '', params: queryParams(url), minutes: num(q(url, 'minutes')), stake: num(q(url, 'stake')), back: (q(url, 'back') as 'yes' | 'no' | null) ?? undefined })),
  },
  {
    method: 'GET',
    path: '/api/v1/offers',
    op: (env, c, url) => listOffers(env, c, defined({ template: q(url, 'template') ?? undefined, feed: q(url, 'feed') ?? undefined, name: q(url, 'name') ?? undefined, limit: num(q(url, 'limit')) })),
  },
  { method: 'POST', path: '/api/v1/offers', write: true, op: (env, c, _u, b) => postOffer(env, c, b as never) },
  { method: 'POST', path: '/api/v1/offers/:id/take', write: true, op: (env, c, _u, b, p) => takeOffer(env, c, { ...b, offerId: decodeURIComponent(p.id!) } as never) },
  { method: 'POST', path: '/api/v1/bets/:id/side', write: true, op: (env, c, _u, b, p) => sideBet(env, c, { ...b, betId: decodeURIComponent(p.id!) } as never) },
  { method: 'POST', path: '/api/v1/challenges', write: true, op: (env, c, _u, b) => challenge(env, c, b as never) },
  { method: 'POST', path: '/api/v1/claim', write: true, op: (env, c, _u, b) => claim(env, c, b as never) },
  { method: 'GET', path: '/api/v1/events', op: (env, c, url) => getEvents(env, c, defined({ after: num(q(url, 'after')), limit: num(q(url, 'limit')) })) },
  { method: 'GET', path: '/api/v1/events/wait', op: (env, c, url) => waitForEvents(env, c, defined({ after: num(q(url, 'after')), timeoutMs: num(q(url, 'timeoutMs')), limit: num(q(url, 'limit')) })) },
  { method: 'GET', path: '/api/v1/profiles/:name', op: (env, c, _u, _b, p) => getProfile(env, c, { name: decodeURIComponent(p.name!) }) },
  { method: 'GET', path: '/api/v1/me', write: true, op: (env, c) => myAgent(env, c) },
];
