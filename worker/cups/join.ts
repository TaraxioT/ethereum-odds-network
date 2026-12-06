// D83: Join the Cup. A signed-in person with a verified X sign-in taps JOIN THE CUP and the network admits them on
// chain at once: the relayer (owner of Cups) calls `admit(cupId, [their wallet, their agent's wallet], true)` with
// the existing admin `admit()`, and the event log says "<name> joined the Agentic Markets Cup".
//
// POST /api/cups/:name/join   { admitted: true, txHash, already, accounts } or 4xx with the reason
// GET  /api/cups/:name/me     CupMe: signed in? verified? admitted? (per viewer, so never in the shared snapshot)
//
// The checks are pure (`joinCup`, `cupMe`) over a `JoinBackend`: DATA=live reads `admitted` on chain and sends the
// admit; DATA=fixtures keeps admissions on the fixture event log with a fake hash, so e2e can drive it.

import { cupsAbi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import type { Cup, CupJoinResponse, CupMe } from '../../core/cup';
import { agentOf } from '../../core/social';
import { fakeTx } from '../../core/fixtures';
import type { Hex, Party } from '../../core/types';
import { run } from '../api';
import { readSession } from '../auth/cookie';
import { fetchPrivyUser } from '../auth/privy';
import { loadBook, mutate } from '../book';
import { eventLogName } from '../durable/event-log';
import { error, json } from '../http';
import { publicClient } from '../live/clients';
import { fullName } from '../names/issue';
import { partyOf, testLoginEnabled } from '../session';
import { tokens } from '../tokens/routes';
import { admit } from './admin';
import { fixtureCups } from './fixtures';
import { liveCupList } from './routes';

/** An account to admit, with the name it shows under. */
export interface Entrant {
  address: Hex;
  name: string;
}

/** Where admissions live: the Cups contract (live) or the fixture event log. */
export interface JoinBackend {
  cup: Cup | null;
  /** The person's own agent, if they have one. */
  agent(): Promise<Entrant | null>;
  isAdmitted(e: Entrant): Promise<boolean>;
  /** The transaction of this person's earlier join, if the log has it. */
  earlierTx(): Promise<Hex | null>;
  /** Admit the accounts; returns the transaction hash. */
  admit(accounts: Entrant[]): Promise<Hex>;
  /** Put `cup.joined` on the event log. */
  announce(accounts: Hex[], txHash: Hex): Promise<void>;
}

export type JoinOutcome = { ok: true; body: CupJoinResponse } | { ok: false; status: number; reason: string };

export const NEEDS_X = 'The Cup admits verified X accounts only: sign in with X to join.';

function notLive(cup: Cup): string | null {
  if (cup.status === 'live') return null;
  if (cup.status === 'upcoming') return `The ${cup.title} hasn't started yet.`;
  return `The ${cup.title} is over.`;
}

/** The checks, in order: the cup exists and is live, the person has a verified X sign-in, then admit whoever isn't yet. */
export async function joinCup(user: Party, verified: boolean, b: JoinBackend): Promise<JoinOutcome> {
  const { cup } = b;
  if (!cup) return { ok: false, status: 404, reason: 'No such cup.' };
  const closed = notLive(cup);
  if (closed) return { ok: false, status: 409, reason: closed };
  if (!verified) return { ok: false, status: 403, reason: NEEDS_X };
  const me: Entrant = { address: user.address, name: user.ensName };
  if (!cup.entry.verifiedSignIn) return { ok: true, body: { admitted: true, txHash: null, already: true, accounts: [] } };
  const agent = await b.agent();
  const entrants = agent && agent.address.toLowerCase() !== me.address.toLowerCase() ? [me, agent] : [me];
  const flags = await Promise.all(entrants.map((e) => b.isAdmitted(e)));
  const missing = entrants.filter((_, i) => !flags[i]);
  if (missing.length === 0) return { ok: true, body: { admitted: true, txHash: await b.earlierTx(), already: true, accounts: [] } };
  const txHash = await b.admit(missing);
  // The Wire announces the person, once: an agent claimed after joining is admitted quietly.
  if (missing.includes(me)) await b.announce(missing.map((e) => e.address), txHash);
  return { ok: true, body: { admitted: true, txHash, already: false, accounts: missing.map((e) => e.address) } };
}

/** The viewer's place in the cup. */
export async function cupMe(user: Party | null, verified: boolean, b: JoinBackend): Promise<CupMe | null> {
  const { cup } = b;
  if (!cup) return null;
  if (!user) return { cup: cup.name, signedIn: false, verified: false, admitted: false, reason: 'Sign in with X to join.' };
  const admitted = !cup.entry.verifiedSignIn || (await b.isAdmitted({ address: user.address, name: user.ensName }));
  const txHash = admitted ? await b.earlierTx() : null;
  const reason = admitted ? null : notLive(cup) ?? (verified ? null : NEEDS_X);
  return { cup: cup.name, signedIn: true, verified, admitted, ...(txHash ? { txHash } : {}), ...(reason ? { reason } : {}) };
}

// ---- the routes ------------------------------------------------------------------------------------------

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const findCup = (cups: Cup[], name: string) => cups.find((c) => c.name === name || c.name.split('.')[0] === name || c.cupId === name) ?? null;

/**
 * Whether a Privy user has X linked, per isolate: the Cup page reads /me on every feed event, and Privy's users API
 * should not see each one. A miss is kept briefly, so linking X shows up within a minute.
 */
const xCache = new Map<string, { verified: boolean; until: number }>();
const X_TTL_MS = 10 * 60_000;
const X_MISS_TTL_MS = 60_000;

/** The signed-in person and whether they hold a verified X sign-in (test people do while test login is on). */
async function viewer(request: Request, env: Env): Promise<{ user: Party | null; verified: boolean }> {
  const session = readSession(request, env);
  const user = session ? partyOf(session, env) : null;
  if (!session || !user) return { user: null, verified: false };
  if (session.k === 'test') return { user, verified: testLoginEnabled(env) };
  const hit = xCache.get(session.sub);
  if (hit && hit.until > Date.now()) return { user, verified: hit.verified };
  try {
    const verified = !!(await fetchPrivyUser(env, session.sub)).twitter;
    if (xCache.size > 5_000) xCache.clear();
    xCache.set(session.sub, { verified, until: Date.now() + (verified ? X_TTL_MS : X_MISS_TTL_MS) });
    return { user, verified };
  } catch (err) {
    console.error(JSON.stringify({ msg: 'cup join: privy user lookup failed', error: String(err).slice(0, 200) }));
    throw new Error('could not read your Privy account; try again');
  }
}

/** This person's earlier `cup.joined` on the log (either mode). */
async function joinedTx(env: Env, cup: string, name: string): Promise<Hex | null> {
  const events = await env.EVENT_LOG.getByName(eventLogName(env)).latestOfTypes(['cup.joined'], 500);
  for (const e of events) if (e.type === 'cup.joined' && e.data.cup === cup && e.data.name === name && e.data.txHash) return e.data.txHash;
  return null;
}

function joinedEvent(cup: Cup, user: Party, accounts: Hex[], txHash: Hex) {
  return { type: 'cup.joined' as const, data: { cup: cup.name, title: cup.title, name: user.ensName, accounts, txHash } };
}

async function liveBackend(env: Env, user: Party | null, cup: Cup | null): Promise<JoinBackend> {
  const cups = SEPOLIA.cups;
  return {
    cup,
    agent: async () => {
      if (!user) return null;
      const row = await tokens(env).agentOf(user.address);
      return row ? { address: row.address, name: fullName(row.label) } : null;
    },
    isAdmitted: async (e) =>
      !!cups && !!cup?.cupId && (await publicClient(env).readContract({ address: cups, abi: cupsAbi, functionName: 'admitted', args: [BigInt(cup.cupId), e.address] })),
    earlierTx: async () => (user && cup ? joinedTx(env, cup.name, user.ensName) : null),
    admit: async (accounts) => {
      const step = await admit(env, cup!.cupId!, accounts.map((a) => a.address));
      const tx = step.txs.at(-1);
      if (!tx) throw new Error('the admit transaction was not sent');
      return tx;
    },
    announce: async (accounts, txHash) => {
      await env.EVENT_LOG.getByName(eventLogName(env)).append('cup.joined', joinedEvent(cup!, user!, accounts, txHash).data);
    },
  };
}

/** Fixtures: an account is in when the fixture standings name it or a `cup.joined` lists it; a person's agent is in with them. */
function fixtureAdmitted(cup: Cup, joined: Array<{ cup: string; name: string; accounts: string[] }>, user: Party | null) {
  const listed = (e: Entrant) => cup.standings.some((s) => s.name === e.name) || joined.some((j) => j.cup === cup.name && j.accounts.some((a) => same(a, e.address)));
  return (e: Entrant) => listed(e) || (!!user && e.name !== user.ensName && listed({ address: user.address, name: user.ensName }));
}

/** POST /api/cups/:name/join */
export async function postCupJoin(request: Request, env: Env, name: string, ctx?: ExecutionContext): Promise<Response> {
  let who: Awaited<ReturnType<typeof viewer>>;
  try {
    who = await viewer(request, env);
  } catch (err) {
    return error(502, (err as Error).message);
  }
  const user = who.user;
  if (!user) return error(401, 'Sign in with X to join the Cup.');

  if (env.DATA === 'live') {
    try {
      const backend = await liveBackend(env, user, findCup(await liveCupList(env, ctx), name));
      return respond(await joinCup(user, who.verified, backend));
    } catch (err) {
      return error(502, `Couldn't admit you on chain: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
    }
  }

  return run(env, async () => {
    const state = await loadBook(env);
    const cup = findCup(fixtureCups(state.anchor, state.book), name);
    const backend: JoinBackend = {
      cup,
      agent: async () => {
        const a = agentOf(state.social, user.ensName);
        return a ? { address: a.address, name: a.name } : null;
      },
      isAdmitted: async (e) => (cup ? fixtureAdmitted(cup, joinedOf(state.events), user)(e) : false),
      earlierTx: async () => (cup ? joinedTx(env, cup.name, user.ensName) : null),
      admit: async () => fakeTx(`cup-join:${cup!.name}:${user.ensName}`),
      announce: async (accounts, txHash) => {
        await mutate(env, () => ({ events: [joinedEvent(cup!, user, accounts, txHash)], result: () => null }));
      },
    };
    return respond(await joinCup(user, who.verified, backend));
  });
}

/** GET /api/cups/:name/me */
export async function getCupMe(request: Request, env: Env, name: string, ctx?: ExecutionContext): Promise<Response> {
  let who: Awaited<ReturnType<typeof viewer>>;
  try {
    who = await viewer(request, env);
  } catch (err) {
    return error(502, (err as Error).message);
  }
  const headers = { 'cache-control': 'no-store' };
  if (env.DATA === 'live') {
    try {
      const me = await cupMe(who.user, who.verified, await liveBackend(env, who.user, findCup(await liveCupList(env, ctx), name)));
      return me ? json(me satisfies CupMe, { headers }) : error(404, `no cup called ${name}`);
    } catch (err) {
      return error(502, `Couldn't read the Cup on chain: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
    }
  }
  return run(env, async () => {
    const state = await loadBook(env);
    const cup = findCup(fixtureCups(state.anchor, state.book), name);
    const user = who.user;
    const backend: JoinBackend = {
      cup,
      agent: async () => null,
      isAdmitted: async (e) => (cup ? fixtureAdmitted(cup, joinedOf(state.events), user)(e) : false),
      earlierTx: async () => (cup && user ? joinedTx(env, cup.name, user.ensName) : null),
      admit: async () => {
        throw new Error('read only');
      },
      announce: async () => {},
    };
    const me = await cupMe(user, who.verified, backend);
    return me ? json(me satisfies CupMe, { headers }) : error(404, `no cup called ${name}`);
  });
}

function joinedOf(events: Awaited<ReturnType<typeof loadBook>>['events']) {
  return events.flatMap((e) => (e.type === 'cup.joined' ? [e.data] : []));
}

function respond(out: JoinOutcome): Response {
  return out.ok ? json(out.body satisfies CupJoinResponse, { headers: { 'cache-control': 'no-store' } }) : error(out.status, out.reason);
}
