// GET /api/feed for the public board: the event log without keeper attempts
// and internal errors (core/public-events.ts). `?all=1` returns everything.

import type { FeedResponse } from '../core/api';
import { isPublicEvent } from '../core/public-events';
import { getFeed } from './api';
import { json } from './http';

export async function publicFeed(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.searchParams.get('all') === '1') return getFeed(env, url);
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 50) || 50));
  // Read more than asked for, so hidden events don't leave the rail short.
  const inner = new URL(url);
  inner.searchParams.set('limit', String(Math.min(200, limit * 4)));
  const res = await getFeed(env, inner);
  if (!res.ok) return res;
  const body = (await res.json()) as FeedResponse;
  body.events = body.events.filter(isPublicEvent).slice(0, limit);
  return json(body);
}
