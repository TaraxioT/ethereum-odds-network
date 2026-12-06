// D79 routes. GET /api/cups and GET /api/cups/:name serve `CupsResponse` / `Cup` (core/cup.ts).
// DATA=fixtures: one live cup (worker/cups/fixtures.ts). DATA=live: the Cups contract plus standings from settled
// bets, served from a last-good snapshot (fresh for 10 s) so a slow RPC never holds the page.
// /admin/cups/* (Bearer ADMIN_TOKEN, live only): worker/cups/admin.ts.

import type { Cup, CupsResponse } from '../../core/cup';
import type { Hex } from '../../core/types';
import { run } from '../api';
import { loadBook } from '../book';
import { bearerMatches, error, json } from '../http';
import { liveSnapshot, snapshot } from '../snapshot';
import { admit, launchCup, settleCups, syncHouse, type LaunchRequest } from './admin';
import { fixtureCups } from './fixtures';
import { cupsOnChain, readCups } from './live';
import { MIN_SETTLED_BETS } from './model';
import { LIVE_LOG_NAME } from '../durable/event-log';

const live = (env: Env) => env.DATA === 'live';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The live cups from the shared last-good snapshot (also read by worker/cups/join.ts). */
export async function liveCupList(env: Env, ctx?: ExecutionContext): Promise<Cup[]> {
  return snapshot(liveSnapshot(env, ctx, 'cups', 10_000), async () => (await readCups(env)).map((r) => r.cup));
}

async function allCups(env: Env, ctx?: ExecutionContext): Promise<{ now: number; cups: Cup[] }> {
  if (live(env)) return { now: Date.now(), cups: await liveCupList(env, ctx) };
  const state = await loadBook(env);
  return { now: state.now, cups: fixtureCups(state.anchor, state.book) };
}

/** GET /api/cups */
export function getCups(env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (live(env)) return allCups(env, ctx).then((r) => json(r satisfies CupsResponse));
  return run(env, async () => json((await allCups(env)) satisfies CupsResponse));
}

/** GET /api/cups/:name (the cup's full ENS name, or its label: "agentic-markets") */
export async function getCup(env: Env, name: string, ctx?: ExecutionContext): Promise<Response> {
  const find = async () => {
    const { cups } = await allCups(env, ctx);
    const cup = cups.find((c) => c.name === name || c.name.split('.')[0] === name || c.cupId === name);
    return cup ? json(cup satisfies Cup) : error(404, `no cup called ${name}`);
  };
  return live(env) ? find() : run(env, find);
}

/** POST /admin/cups/:what — launch | house | admit | settle */
export async function adminCups(req: Request, env: Env, what: string): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  if (!live(env)) return error(409, 'live only');
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    switch (what) {
      case 'launch':
        return json(await launchCup(env, body as LaunchRequest));
      case 'house': {
        const accounts = body.accounts;
        if (accounts !== undefined && !(Array.isArray(accounts) && accounts.every((a) => typeof a === 'string' && ADDRESS.test(a)))) return error(400, 'accounts: addresses');
        return json(await syncHouse(env, accounts as Hex[] | undefined));
      }
      case 'admit': {
        const { cupId, accounts, ok } = body as { cupId?: unknown; accounts?: unknown; ok?: unknown };
        if (typeof cupId !== 'string' || !/^\d+$/.test(cupId)) return error(400, 'cupId is required');
        if (!Array.isArray(accounts) || accounts.length === 0 || !accounts.every((a) => typeof a === 'string' && ADDRESS.test(a))) return error(400, 'accounts: addresses');
        // D79: entrants of a cup with entry rules need MIN_SETTLED_BETS settled bets before it began. Counted from the
        // index, both sides: the ENS odds-record counts only bets someone offered. `force: true` admits anyway.
        if (MIN_SETTLED_BETS > 0 && ok !== false && (body as { force?: unknown }).force !== true) {
          const short = await shortOfSettled(env, cupId, accounts as Hex[]);
          if (short.length) return error(409, `fewer than ${MIN_SETTLED_BETS} settled bets before the cup began: ${short.join(', ')} (send force: true to admit anyway)`);
        }
        return json(await admit(env, cupId, accounts as Hex[], ok !== false));
      }
      case 'settle':
        return json({ steps: await settleCups(env) });
      default:
        return error(404, `unknown cups action ${what}`);
    }
  } catch (err) {
    return error(409, String(err instanceof Error ? err.message : err).slice(0, 400));
  }
}

/** Accounts (with their count) that have fewer than MIN_SETTLED_BETS settled bets from before the cup's start. */
async function shortOfSettled(env: Env, cupId: string, accounts: Hex[]): Promise<string[]> {
  const cup = (await cupsOnChain(env)).find((c) => String(c.id) === cupId);
  if (!cup || !cup.verifiedOnly) return [];
  const log = env.EVENT_LOG.getByName(LIVE_LOG_NAME);
  const out: string[] = [];
  for (const a of accounts) {
    const r = await log.liveSettledRecord(a, cup.startsAt);
    const n = r.ok ? r.value.won + r.value.lost : 0;
    if (n < MIN_SETTLED_BETS) out.push(`${a} has ${n}`);
  }
  return out;
}
