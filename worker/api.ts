// Read API for the board. DATA=fixtures serves core/fixtures.ts; DATA=live
// (chain data) is not built yet and answers 501.

import { buildFixtures, type Fixtures } from '../core/fixtures';
import { error, json } from './http';

function fixturesFor(env: Env): Fixtures | Response {
  if (env.DATA === 'fixtures') return buildFixtures(Date.now());
  if (env.DATA === 'live') return error(501, 'DATA=live is not implemented yet');
  return error(500, `unknown DATA mode: ${env.DATA}`);
}

/** GET /api/feed?after=<seq>&limit=<n>: newest events first. */
export function getFeed(env: Env, url: URL): Response {
  const fx = fixturesFor(env);
  if (fx instanceof Response) return fx;
  const after = Number(url.searchParams.get('after') ?? 0) || 0;
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 50) || 50));
  const events = fx.events.filter((e) => e.seq > after).reverse().slice(0, limit);
  const latestSeq = fx.events.at(-1)?.seq ?? 0;
  return json({ now: fx.now, latestSeq, events });
}

/** GET /api/offers: open offers plus live bets, with side pools. */
export function getOffers(env: Env): Response {
  const fx = fixturesFor(env);
  if (fx instanceof Response) return fx;
  return json({
    now: fx.now,
    offers: fx.offers,
    bets: fx.bets,
    sidePools: fx.sidePools,
    feeds: fx.feeds,
  });
}

/** GET /api/bets/:id */
export function getBet(env: Env, id: string): Response {
  const fx = fixturesFor(env);
  if (fx instanceof Response) return fx;
  const bet = fx.bets.find((b) => b.id === id);
  if (!bet) return error(404, `no bet ${id}`);
  const sidePool = fx.sidePools.find((p) => p.betId === id) ?? null;
  return json({ now: fx.now, bet, sidePool });
}

/** GET /api/profiles/:name */
export function getProfile(env: Env, name: string): Response {
  const fx = fixturesFor(env);
  if (fx instanceof Response) return fx;
  const profile = fx.profiles.find((p) => p.name === name);
  if (!profile) return error(404, `no profile ${name}`);
  const offers = fx.offers.filter((o) => o.offerer.ensName === name);
  const bets = fx.bets.filter((b) => b.offer.offerer.ensName === name || b.taker.ensName === name);
  return json({ now: fx.now, profile, offers, bets });
}
