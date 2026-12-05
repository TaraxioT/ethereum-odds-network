// REST reads in DATA=live: the same routes and response shapes as the
// fixtures API, answered from the chain read model in the live EventLog.

import { isKnownSymbol } from '../../core/prices';
import { LIVE_LOG_NAME, type LiveResult } from '../durable/event-log';
import { error, json } from '../http';
import { completeProfile } from './profile';

const HOUR = 60 * 60_000;

function log(env: Env) {
  return env.EVENT_LOG.getByName(LIVE_LOG_NAME);
}

function reply<T>(r: LiveResult<T>): Response {
  return r.ok ? json(r.value) : error(r.status, r.error);
}

export async function liveFeed(env: Env, url: URL): Promise<Response> {
  const after = Number(url.searchParams.get('after') ?? 0) || 0;
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 50) || 50));
  return reply(await log(env).liveFeed(after, limit));
}

export async function liveOffers(env: Env): Promise<Response> {
  return reply(await log(env).liveBoard());
}

export async function liveOffer(env: Env, id: string): Promise<Response> {
  return reply(await log(env).liveOffer(id));
}

export async function liveBet(env: Env, id: string): Promise<Response> {
  return reply(await log(env).liveBet(id));
}

export async function liveProfile(env: Env, name: string): Promise<Response> {
  const r = await log(env).liveProfile(name);
  if (!r.ok) return reply(r);
  return json(await completeProfile(env, r.value as Parameters<typeof completeProfile>[1]));
}

export async function livePeople(env: Env): Promise<Response> {
  return reply(await log(env).livePeople());
}

/** GET /api/prices?symbols=ETH/USD,BTC/USD&from=&to=&step= (from the rolling Hermes history). */
export async function livePrices(env: Env, url: URL): Promise<Response> {
  const now = Date.now();
  const symbols = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean).slice(0, 4);
  if (symbols.length === 0) return error(400, 'symbols is required');
  const unknown = symbols.find((s) => !isKnownSymbol(s));
  if (unknown) return error(400, `unknown symbol ${unknown}`);
  const to = Math.min(now, Number(url.searchParams.get('to') ?? now) || now);
  const from = Math.max(to - 8 * 24 * HOUR, Number(url.searchParams.get('from') ?? to - HOUR) || to - HOUR);
  const step = Math.max(1_000, Number(url.searchParams.get('step') ?? 0) || Math.ceil((to - from) / 240));
  return reply(await log(env).livePrices(symbols, from, to, step));
}
