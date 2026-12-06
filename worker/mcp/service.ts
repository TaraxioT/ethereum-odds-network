// Odds as a service: the operations behind the MCP tools (/mcp) and REST v1
// (/api/v1/*). Both transports call these with the same inputs and get the
// same JSON back. Reads work for anyone; writes need an API token and act only
// through the token owner's own agent wallet:
//   DATA=live      the Worker sends from the agent's Privy server wallet with sendFrom() (sponsored gas)
//   DATA=fixtures  the fixtures handlers run with the agent as the acting party

import { encodeFunctionData } from 'viem';
import type { BoardResponse, OfferResponse, ProfileResponse } from '../../core/api';
import { erc20Abi, oddsBookAbi } from '../../core/abi';
import { bookFor, CHAIN } from '../../core/chain';
import { ETHERSCAN } from '../../core/explorer';
import { describeQuestion } from '../../core/describe';
import type { EventEnvelope } from '../../core/events';
import { buildFixtureMinds, fixtureParty } from '../../core/fixtures';
import { formatUsd, toBigUnits, toUnitsString } from '../../core/money';
import { agentOf } from '../../core/social';
import type { Hex, Offer, OfferParams, Party } from '../../core/types';
import { actAs, getOffers, postOffer as fixturesPostOffer, sideBet as fixturesSideBet, takeOffer as fixturesTakeOffer } from '../api';
import { ensureSeeded, loadBook, mutate } from '../book';
import { AGENTS_NAME, Agents } from '../durable/agents';
import { EVENT_LOG_NAME, LIVE_LOG_NAME, eventLogName, type LiveResult } from '../durable/event-log';
import { mindId } from '../../core/mind';
import { NAMES_NAME } from '../durable/names';
import { describeTx, friendly, chainMessage, FRIENDLY } from '../live/actions';
import { publicClient } from '../live/clients';
import { ensAddress, ensText } from '../live/ens';
import { BadRequest, buildOfferInput, chainId, checkClaim, checkSide } from '../live/params';
import { approvalCalls, TxError, type Call } from '../live/tx';
import { sendFrom } from '../wallets';
import { fullName } from '../names/issue';
import { getProfile as fixturesProfile } from '../social';
import type { TokenOwner } from '../tokens/store';
import { tokens } from '../tokens/routes';
import { dollars, fairChance, mirror, oddsView, questionParams, quoteStakes, rankOffers, type OddsView } from './odds';
import { deliver, type Delivery } from '../a2a/deliver';
import { DEPARTMENTS, JOBS, challengeRefusal, jobText, jobsCovering, roleOfName } from '../agents/jobs';
import { CHALLENGE_CAP_KEY } from '../names/issue';

const MINUTE = 60_000;
/** The contract refuses side bets on bets that can end early. */
const NO_SIDE_BETS = new Set(['touch', 'big-move']);
const EXPLORER = `${ETHERSCAN}/tx/`;

/** A refusal with an HTTP status (REST) that MCP turns into an isError result. */

/**
 * A name as a caller typed it, completed to a full ENS name: "agent.priya" -> agent.priya.oddsdesk.eth,
 * "eth-closes-1.closing.agent" -> eth-closes-1.closing.agent.oddsdesk.eth, a bare department word "versus" ->
 * versus.agent.oddsdesk.eth, "desk" -> agent.oddsdesk.eth. A name already ending in .eth is kept.
 */
export function completeName(raw: string): string {
  const n = raw.trim().toLowerCase().replace(/\.$/, '');
  if (n.endsWith('.eth')) return n;
  if ((DEPARTMENTS as readonly string[]).includes(n)) return `${n}.agent.${CHAIN.ensParent}`;
  if (n === 'desk') return `agent.${CHAIN.ensParent}`;
  return `${n}.${CHAIN.ensParent}`;
}

export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Who is calling: a token owner, or nobody (read-only). */
export interface Caller {
  owner: TokenOwner | null;
}

/** The agent a token acts through. */
export interface ActingAgent {
  party: Party;
  /** Live only: its Privy server wallet's label. */
  wallet: string | null;
  owner: string;
  nameStatus?: 'pending' | 'ready' | 'failed';
}

const isLive = (env: Env) => env.DATA === 'live';
const liveLog = (env: Env) => env.EVENT_LOG.getByName(LIVE_LOG_NAME);

function unwrap<T>(r: LiveResult<T>): T {
  if (!r.ok) throw new ServiceError(r.status, r.error);
  return r.value;
}

/** Map validation and chain errors to ServiceError. */
export function asServiceError(err: unknown): ServiceError | null {
  if (err instanceof ServiceError) return err;
  if (err instanceof BadRequest) return new ServiceError(err.status, err.message);
  if (err instanceof TxError || (err instanceof Error && / failed: /.test(err.message))) {
    const reason = chainMessage(err);
    if (reason in FRIENDLY || /^[A-Z][A-Za-z0-9]+$/.test(reason)) return new ServiceError(409, friendly(reason));
    return new ServiceError(502, `the transaction did not go through: ${reason.slice(0, 200)}`);
  }
  return null;
}

// ---- who acts ---------------------------------------------------------------------

/** The token owner's agent, or null when they have not claimed one. */
export async function actingAgent(env: Env, owner: TokenOwner): Promise<ActingAgent | null> {
  if (isLive(env)) {
    const row = await tokens(env).agentOf(owner.owner);
    if (!row) return null;
    const name = await env.NAMES.getByName(NAMES_NAME).get(row.address);
    return {
      party: { ensName: fullName(row.label), address: row.address, kind: 'agent' },
      wallet: row.wallet,
      owner: owner.ownerName,
      ...(name ? { nameStatus: name.status } : {}),
    };
  }
  const state = await loadBook(env);
  const a = agentOf(state.social, owner.ownerName);
  return a ? { party: { ensName: a.name, address: a.address, kind: 'agent' }, wallet: null, owner: owner.ownerName, nameStatus: 'ready' } : null;
}

async function requireAgent(env: Env, caller: Caller): Promise<ActingAgent> {
  if (!caller.owner) throw new ServiceError(401, 'this tool moves money: connect with an API token (Authorization: Bearer eon_...) from /agents/connect');
  const agent = await actingAgent(env, caller.owner);
  if (!agent) throw new ServiceError(409, 'claim a name for your agent first (POST /api/agents, or "Name" on /agents/connect); it gets its own wallet');
  return agent;
}

// ---- reads ------------------------------------------------------------------------

/** Open offers and current prices, in either mode. */
export async function board(env: Env): Promise<BoardResponse> {
  if (isLive(env)) return unwrap(await liveLog(env).liveBoard());
  const res = await getOffers(env);
  return (await res.json()) as BoardResponse;
}

export function priceLine(b: BoardResponse, p: OfferParams): Record<string, number> {
  const feeds = p.template === 'head-to-head' ? [p.a, p.b] : [p.feed];
  return Object.fromEntries(b.feeds.filter((f) => feeds.includes(f.symbol)).map((f) => [f.symbol, f.price]));
}

export interface OddsInput {
  template: string;
  params?: Record<string, unknown>;
  /** Wanted bet length in minutes (matches deadlines near it). */
  minutes?: number;
  /** Dollars the taker wants to stake (default: all that is left on the best offer). */
  stake?: number;
  /**
   * "yes" (default): you back the question as asked, so you take offers that claim the opposite.
   * "no": you back against it, so you take offers that claim it.
   */
  back?: 'yes' | 'no';
}

export interface OddsResult {
  question: string;
  /** The side a taker of `best` backs. */
  youBack: 'yes' | 'no';
  note?: string;
  prices: Record<string, number>;
  best: (OddsView & { source: 'book' | 'quote' }) | null;
  others: OddsView[];
  /** Why there is no price, or why the asked stake doesn't fit the best one. */
  why?: string;
  /** When no worker's job covers the question: the questions the desk's workers do quote. */
  covered?: string[];
  next: string;
}

/** Says when the asked stake is over what the best offer can still take. */
function stakeNote(best: OddsView, stake: bigint | undefined): { why?: string } {
  if (stake === undefined) return {};
  const max = BigInt(best.maxStakeUnits);
  return stake > max ? { why: `the most you can stake on ${best.offerId} is ${formatUsd(max)}, less than the ${formatUsd(stake)} you asked about` } : {};
}

/** The quote RPC the house agent object exposes (S4D). Missing or failing means no quote. */
async function houseQuote(env: Env, template: string, params: OfferParams, durationS?: number): Promise<{ offerId: string } | null> {
  // Only call it once the house agent object has it (S4D); a missing RPC method throws.
  if (typeof (Agents.prototype as unknown as { quote?: unknown }).quote !== 'function') return null;
  try {
    // Agents.quote(params, durationS): the template travels inside params.
    void template;
    const stub = env.AGENTS.getByName(AGENTS_NAME) as unknown as { quote(p: OfferParams, durationS?: number): Promise<{ offerId: string } | null> };
    const r = await stub.quote(params, durationS);
    return r && typeof r.offerId === 'string' ? r : null;
  } catch (err) {
    console.log(JSON.stringify({ msg: 'house quote unavailable', error: String(err).slice(0, 200) }));
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A just-posted live offer, once the indexer has it (up to ~12 s). */
export async function waitForLiveOffer(env: Env, id: string): Promise<Offer | null> {
  for (let i = 0; i < 6; i++) {
    const r = await liveLog(env).liveOffer(id);
    if (r.ok) return r.value.offer;
    await sleep(2_000);
  }
  return null;
}

/** Fixtures: the house agent (or `offerer`, one named agent) posts a fresh quote on this question now (2-minute expiry). */
export async function fixturesQuote(env: Env, q: OfferParams, minutes: number, stake: bigint, offerer: Party = fixtureParty('agent', 'agent')): Promise<Offer> {
  const house = offerer;
  return mutate(env, (state, nextSeq) => {
    const now = state.now;
    const chance = fairChance(q, minutes, (s) => state.price(s, now));
    const { offererStake, takerStake } = quoteStakes(chance, stake);
    const offer: Offer = {
      id: `o-${nextSeq}`,
      template: q.template,
      params: q,
      offerer: house,
      offererStake: toUnitsString(offererStake),
      takerStake: toUnitsString(takerStake),
      deadline: now + Math.max(2, minutes) * MINUTE,
      expiresAt: now + 2 * MINUTE,
      status: 'open',
      createdAt: now,
    };
    const reason = `Asked for odds over MCP; fair chance ${Math.round(chance * 100)}% less a 4% margin.`;
    return {
      events: [
        { type: 'offer.posted', data: { offer } },
        { type: 'agent.action', data: { agent: house.ensName, action: `quoted ${offer.id}`, reason } },
      ],
      result: () => offer,
    };
  });
}

/** get_odds: the best open offer for this question as money, else a fresh quote from the house. */
export async function getOdds(env: Env, caller: Caller, input: OddsInput): Promise<OddsResult> {
  const asked = questionParams(input.template, input.params);
  const minutes = input.minutes;
  if (minutes !== undefined && (!Number.isFinite(minutes) || minutes < 2 || minutes > 7 * 24 * 60)) throw new ServiceError(400, 'minutes must be 2 to 10080');
  if (input.back !== undefined && input.back !== 'yes' && input.back !== 'no') throw new ServiceError(400, 'back must be yes or no');
  const stake = input.stake === undefined ? undefined : dollars(input.stake, 'stake');
  // Taking an offer backs the other side of what its offerer claims.
  const opposite = mirror(asked);
  let youBack: 'yes' | 'no' = input.back ?? 'yes';
  let note: string | undefined;
  if (youBack === 'yes' && !opposite) {
    youBack = 'no';
    note = `A taker of a ${asked.template} offer always backs "no"; these are offers to bet against it. To back it, post_offer it yourself.`;
  }
  const q = youBack === 'yes' ? opposite! : asked;
  const me = caller.owner ? await actingAgent(env, caller.owner) : null;
  const b = await board(env);
  const now = Date.now();
  const ranked = rankOffers(b.offers, q, now, { ...(minutes !== undefined ? { minutes } : {}), ...(me ? { me: { name: me.party.ensName, address: me.party.address } } : {}) });
  const question = describeQuestion(asked, now + (minutes ?? 60) * MINUTE, now);
  const prices = priceLine(b, asked);
  const head = { question, youBack, ...(note ? { note } : {}), prices };
  if (ranked[0]) {
    const best = oddsView(ranked[0], now, stake);
    return {
      ...head,
      best: { ...best, source: 'book' },
      others: ranked.slice(1, 5).map((o) => oddsView(o, now, stake)),
      ...stakeNote(best, stake),
      next: `take_offer { offerId: "${ranked[0].id}" } to take it`,
    };
  }
  // Nothing on the book for this length: ask the house for a fresh short-expiry offer on the claim a taker
  // can take, over the asked length (quotes are free).
  const quoted = await houseQuote(env, q.template, q, minutes !== undefined ? Math.round(minutes * 60) : undefined);
  let offer: Offer | null = null;
  if (quoted) offer = isLive(env) ? await waitForLiveOffer(env, quoted.offerId) : ((await board(env)).offers.find((o) => o.id === quoted.offerId) ?? null);
  else if (!isLive(env)) offer = await fixturesQuote(env, q, minutes ?? 60, stake ?? 5_000_000n);
  if (offer) {
    const best = oddsView(offer, Date.now(), stake);
    return { ...head, best: { ...best, source: 'quote' }, others: [], ...stakeNote(best, stake), next: `take_offer { offerId: "${offer.id}" } before it expires` };
  }
  const covering = jobsCovering(q);
  const why = quoted
    ? undefined
    : covering.length === 0
      ? 'no open offer, and no worker on the desk has a job that covers this question, so none will quote it'
      : `no open offer, and the ${covering.map((j) => j.department).join(' and ')} workers whose job covers it (${covering.map((j) => jobText(j)).join('; ')}) did not quote it just now`;
  return {
    ...head,
    best: null,
    others: [],
    ...(why ? { why } : {}),
    ...(!quoted && covering.length === 0 ? { covered: JOBS.map((j) => jobText(j)) } : {}),
    next: quoted ? `the house posted ${quoted.offerId}; call list_offers in a few seconds` : 'no open offer and no quote right now; post_offer to set your own price',
  };
}

export interface ListInput {
  template?: string;
  feed?: string;
  name?: string;
  limit?: number;
}

/** list_offers: open offers, soonest deadline first, each as money for a taker. */
export async function listOffers(env: Env, _caller: Caller, input: ListInput): Promise<{ count: number; offers: OddsView[] }> {
  const b = await board(env);
  const now = Date.now();
  const feed = input.feed ? input.feed.toUpperCase() : null;
  const offers = b.offers
    .filter((o) => o.status === 'open' && o.expiresAt > now)
    .filter((o) => !input.template || o.template === input.template)
    .filter((o) => !feed || (o.params.template === 'head-to-head' ? [o.params.a, o.params.b] : [o.params.feed]).some((f) => f === feed || f.split('/')[0] === feed))
    .filter((o) => !input.name || o.offerer.ensName === completeName(input.name) || o.offerer.ensName.split('.')[0] === input.name)
    .sort((x, y) => x.deadline - y.deadline);
  const limit = Math.max(1, Math.min(50, input.limit ?? 20));
  return { count: offers.length, offers: offers.slice(0, limit).map((o) => oddsView(o, now)) };
}

/** The event log an agent reads (live: the indexer's, kept awake while an agent polls; fixtures: the seeded one). */
async function eventsLog(env: Env) {
  if (isLive(env)) {
    const log = liveLog(env);
    await log.liveFeed(0, 1); // keeps the indexer awake while an agent polls
    return log;
  }
  await ensureSeeded(env);
  return env.EVENT_LOG.getByName(EVENT_LOG_NAME);
}

async function readEvents(log: Awaited<ReturnType<typeof eventsLog>>, after: number, limit: number): Promise<{ events: EventEnvelope[]; latestSeq: number; next: number }> {
  const [events, latestSeq] = await Promise.all([log.list(after, limit), log.latestSeq()]);
  // A cursor past the end (after: 99999999) comes back as the log's end, so the next read sees new events.
  return { events, latestSeq, next: events.at(-1)?.seq ?? Math.min(after, latestSeq) };
}

/** get_events: the event log after a sequence number, oldest first. */
export async function getEvents(env: Env, _caller: Caller, input: { after?: number; limit?: number }): Promise<{ events: EventEnvelope[]; latestSeq: number; next: number }> {
  const after = Math.max(0, Math.floor(input.after ?? 0));
  const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));
  return readEvents(await eventsLog(env), after, limit);
}

/** The longest wait_for_events holds a request open (MCP clients and proxies drop idle requests near 30 s). */
export const WAIT_MAX_MS = 25_000;
const WAIT_POLL_MS = 1_000;

/**
 * wait_for_events (D17): get_events as a long poll. Answers as soon as anything after `after` is in the log, or with
 * no events after `timeoutMs` (at most 25 s); either way `next` is the cursor for the next call.
 */
export async function waitForEvents(
  env: Env,
  _caller: Caller,
  input: { after?: number; timeoutMs?: number; limit?: number },
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<{ events: EventEnvelope[]; latestSeq: number; next: number; timedOut: boolean }> {
  const after = Math.max(0, Math.floor(input.after ?? 0));
  const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));
  const timeout = Math.max(0, Math.min(WAIT_MAX_MS, Math.floor(input.timeoutMs ?? WAIT_MAX_MS)));
  const log = await eventsLog(env);
  const until = Date.now() + timeout;
  for (;;) {
    const r = await readEvents(log, after, limit);
    if (r.events.length > 0) return { ...r, timedOut: false };
    const left = until - Date.now();
    if (left <= 0) return { ...r, timedOut: true };
    await sleep(Math.min(WAIT_POLL_MS, left));
  }
}

const PROFILE_KEYS = ['class', 'description', 'agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'odds-record', 'payment-preference', 'parent', 'settings'];

/** get_profile: a name's odds-record, ENS records and open offers. */
export async function getProfile(env: Env, _caller: Caller, input: { name: string }): Promise<Record<string, unknown>> {
  const name = completeName(input.name);
  const now = Date.now();
  if (!isLive(env)) {
    const res = await fixturesProfile(new Request('https://internal/'), env, name);
    if (!res.ok) throw new ServiceError(res.status, `no profile ${name}`);
    const p = (await res.json()) as ProfileResponse;
    return {
      name,
      kind: p.profile.kind,
      address: p.profile.address,
      record: p.profile.record,
      ...(p.profile.description ? { description: p.profile.description } : {}),
      records: Object.fromEntries(p.records.map((r) => [r.key, r.value])),
      openOffers: p.offers.map((o) => oddsView(o, now)),
      bets: p.bets.length,
    };
  }
  const [address, texts, live] = await Promise.all([
    ensAddress(env, name),
    Promise.all(PROFILE_KEYS.map(async (k) => [k, await ensText(env, name, k).then((r) => r.value).catch(() => '')] as const)),
    liveLog(env).liveProfile(name),
  ]);
  if (!address && !live.ok) throw new ServiceError(404, `${name} does not resolve`);
  const records = Object.fromEntries(texts.filter(([, v]) => v));
  return {
    name,
    kind: records.class?.toLowerCase() === 'agent' ? 'agent' : 'person',
    address: address ?? (live.ok ? live.value.profile.address : null),
    record: live.ok ? live.value.profile.record : null,
    records,
    openOffers: live.ok ? live.value.offers.map((o) => oddsView(o, now)) : [],
    bets: live.ok ? live.value.bets.length : 0,
  };
}

export interface MyAgent {
  connected: boolean;
  agent: null | {
    name: string;
    address: Hex;
    nameStatus?: string;
    usdc: string;
    usdcUnits: string;
    eth: string;
    /** Its USDC balance is the most it can spend; the contract also caps each bet at $100. */
    spendingLimit: string;
  };
  owner?: string;
  next?: string;
}

/** my_agent: the token's agent, its wallet and balances. */
export async function myAgent(env: Env, caller: Caller): Promise<MyAgent> {
  if (!caller.owner) return { connected: false, agent: null, next: 'connect with an API token from /agents/connect' };
  const a = await actingAgent(env, caller.owner);
  if (!a) return { connected: true, owner: caller.owner.ownerName, agent: null, next: 'claim a name for your agent on /agents/connect (POST /api/agents)' };
  let usdc = 0n;
  let eth = '0';
  if (isLive(env)) {
    const pc = publicClient(env);
    const [u, e] = await Promise.all([
      pc.readContract({ address: CHAIN.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [a.party.address] }),
      pc.getBalance({ address: a.party.address }),
    ]);
    usdc = u;
    eth = (Number(e) / 1e18).toFixed(5);
  } else {
    const state = await loadBook(env);
    usdc = toBigUnits(state.social.brought.get(a.party.ensName)?.balance ?? '0');
  }
  return {
    connected: true,
    owner: a.owner,
    agent: {
      name: a.party.ensName,
      address: a.party.address,
      ...(a.nameStatus ? { nameStatus: a.nameStatus } : {}),
      usdc: formatUsd(usdc),
      usdcUnits: toUnitsString(usdc),
      eth,
      spendingLimit: formatUsd(usdc),
    },
    ...(usdc === 0n ? { next: `fund ${a.party.address} with USDC` } : {}),
  };
}

// ---- writes -----------------------------------------------------------------------

export interface WriteResult {
  ok: true;
  /** call_out: where the callout went (its target's ENS agent-endpoint[a2a]). */
  delivery?: Delivery;
  agent: string;
  txHash?: Hex;
  txs?: Array<{ label: string; hash: Hex; url: string }>;
  offer?: { id: string } | Offer;
  bet?: { id: string } | unknown;
  sidePool?: unknown;
  summary: string;
}

/** Live: approve if needed, then send `call` from the agent's own wallet. */
async function liveSend(env: Env, agent: ActingAgent, call: Call, spend: bigint, summary: string): Promise<WriteResult> {
  const pc = publicClient(env);
  const from = agent.party.address;
  if (spend > 0n) {
    const balance = await pc.readContract({ address: CHAIN.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [from] });
    if (balance < spend) throw new ServiceError(409, `not enough USDC: your agent has ${formatUsd(balance)}, this needs ${formatUsd(spend)}. Fund ${from}`);
  }
  const approve = await approvalCalls(env, from, spend);
  const sent = await sendFrom(env, agent.wallet!, [...approve, call]);
  const described = await describeTx(env, sent.at(-1)!.hash);
  return {
    ok: true,
    agent: agent.party.ensName,
    txHash: described.txHash,
    txs: sent.map((t) => ({ label: t.label, hash: t.hash, url: `${EXPLORER}${t.hash}` })),
    ...(described.offer ? { offer: described.offer } : {}),
    ...(described.bet ? { bet: described.bet } : {}),
    summary,
  };
}

/** Fixtures: run the REST handler as the agent and pass its JSON through. */
async function fixturesCall(handler: (r: Request) => Promise<Response>, agent: ActingAgent, path: string, body: unknown): Promise<Record<string, unknown>> {
  const req = actAs(new Request(`https://internal${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), agent.party);
  const res = await handler(req);
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new ServiceError(res.status, String(json.error ?? res.statusText));
  return json;
}

/** A call to the book that holds `id` (OddsBook v2 from CHAIN.firstId, the legacy book below; D53), or to v2. */
const bookCall = (label: string, data: Hex, id?: bigint | number | null): Call => ({ to: id === undefined || id === null ? CHAIN.oddsBook : bookFor(id), data, label });

export interface PostInput {
  template: string;
  params?: Record<string, unknown>;
  /** Dollars the agent stakes. */
  myStake: number;
  /** Dollars the taker stakes. */
  theirStake: number;
  /** Minutes until the deadline. */
  minutes?: number;
  /** Minutes the offer stays open (default: 10, or half the bet if shorter). */
  expiresInMinutes?: number;
  /** ENS name the offer is only for (challenge). */
  challengeTo?: string;
}

/** post_offer (and challenge): the agent offers a bet at its own price. */
export async function postOffer(env: Env, caller: Caller, input: PostInput): Promise<WriteResult> {
  const agent = await requireAgent(env, caller);
  const q = questionParams(input.template, input.params);
  const minutes = input.minutes ?? 60;
  if (!Number.isFinite(minutes) || minutes < 2 || minutes > 7 * 24 * 60) throw new ServiceError(400, 'minutes must be 2 to 10080');
  const expiresIn = input.expiresInMinutes ?? Math.min(10, minutes / 2);
  if (!Number.isFinite(expiresIn) || expiresIn < 1 || expiresIn > minutes - 1) throw new ServiceError(400, 'expiresInMinutes must be at least 1 and end a minute before the deadline');
  const offererStake = dollars(input.myStake, 'myStake');
  const takerStake = dollars(input.theirStake, 'theirStake');
  const now = Date.now();
  const deadline = Math.floor((now + minutes * MINUTE) / 1000) * 1000;
  const expiresAt = Math.floor((now + expiresIn * MINUTE) / 1000) * 1000;
  let challengeTo: string | undefined;
  if (input.challengeTo !== undefined) {
    challengeTo = completeName(input.challengeTo);
    if (challengeTo === agent.party.ensName) throw new ServiceError(400, "you can't challenge yourself");
  }
  const body = { params: q, offererStake: toUnitsString(offererStake), takerStake: toUnitsString(takerStake), deadline, expiresAt, ...(challengeTo ? { challengeTo } : {}) };
  const summary = `${agent.party.ensName} offers "${describeQuestion(q, deadline, now)}": stakes ${formatUsd(offererStake)} against ${formatUsd(takerStake)}${challengeTo ? `, only for ${challengeTo}` : ''}`;

  if (!isLive(env)) {
    const r = await fixturesCall((req) => fixturesPostOffer(req, env), agent, '/api/offers', body);
    return { ok: true, agent: agent.party.ensName, offer: r.offer as Offer, summary };
  }
  let to: Hex | undefined;
  if (challengeTo) {
    if (!challengeTo.endsWith(`.${CHAIN.ensParent}`)) throw new ServiceError(400, `challenge a name under ${CHAIN.ensParent}`);
    to = (await ensAddress(env, challengeTo)) ?? undefined;
    if (!to) throw new ServiceError(400, `${challengeTo} does not resolve to an address`);
    if (to.toLowerCase() === agent.party.address.toLowerCase()) throw new ServiceError(400, "you can't challenge yourself");
    // D78: a person's own agent challenges a house agent only within the cap its person wrote on its ENS name.
    const cap = roleOfName(agent.party.ensName) === 'person-agent' ? (await ensText(env, agent.party.ensName, CHALLENGE_CAP_KEY).catch(() => null))?.value ?? null : null;
    const refused = challengeRefusal(agent.party.ensName, challengeTo, offererStake, cap);
    if (refused) throw new ServiceError(403, refused);
  }
  const { input: offer } = buildOfferInput(body, now, to);
  return liveSend(env, agent, bookCall('postOffer', encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [offer] })), offer.offererStake, summary);
}

export interface ChallengeInput {
  name: string;
  template: string;
  params?: Record<string, unknown>;
  myStake: number;
  theirStake: number;
  minutes?: number;
  expiresInMinutes?: number;
}

/** challenge: an offer only `name` can take. */
export function challenge(env: Env, caller: Caller, input: ChallengeInput): Promise<WriteResult> {
  if (typeof input.name !== 'string' || !input.name) throw new ServiceError(400, 'name is required');
  const { name, ...rest } = input;
  return postOffer(env, caller, { ...rest, challengeTo: name });
}

/** take_offer: take the other side, in full or for `amount` dollars. */
export async function takeOffer(env: Env, caller: Caller, input: { offerId: string; amount?: number }): Promise<WriteResult> {
  const agent = await requireAgent(env, caller);
  const id = String(input.offerId ?? '');
  let offer: Offer | undefined;
  if (isLive(env)) offer = unwrap<OfferResponse>(await liveLog(env).liveOffer(id)).offer;
  else offer = (await board(env)).offers.find((o) => o.id === id);
  if (!offer) throw new ServiceError(404, `no open offer ${id}`);
  const remaining = toBigUnits(offer.takerStake) - toBigUnits(offer.takenStake ?? '0');
  const amount = input.amount === undefined ? remaining : dollars(input.amount, 'amount');
  if (amount > remaining) throw new ServiceError(400, `at most ${formatUsd(remaining)} is left on ${id}`);
  const view = oddsView(offer, Date.now(), amount);
  const summary = `${agent.party.ensName} took ${id}: ${view.money}, backing "${view.youBack}"`;
  if (!isLive(env)) {
    const r = await fixturesCall((req) => fixturesTakeOffer(req, env, id), agent, `/api/offers/${id}/take`, { amount: toUnitsString(amount), pay: 'usdc' });
    return { ok: true, agent: agent.party.ensName, bet: r.bet, summary };
  }
  const offerId = chainId(id, 'o');
  if (offerId === null) throw new ServiceError(404, `no offer ${id}`);
  return liveSend(env, agent, bookCall('take', encodeFunctionData({ abi: oddsBookAbi, functionName: 'take', args: [offerId, amount] }), offerId), amount, summary);
}

/** side_bet: back either side of a live bet in the crowd pool ($1 to $20). */
export async function sideBet(env: Env, caller: Caller, input: { betId: string; side: 'yes' | 'no'; amount: number }): Promise<WriteResult> {
  const agent = await requireAgent(env, caller);
  const id = String(input.betId ?? '');
  const amount = dollars(input.amount, 'amount', 1, 20);
  const { onYes } = checkSide({ side: input.side, amount: toUnitsString(amount) });
  const summary = `${agent.party.ensName} side-bet ${formatUsd(amount)} on ${onYes ? "the offerer's side (yes)" : "the taker's side (no)"} of ${id}`;
  const known = isLive(env) ? await liveLog(env).liveBet(id) : null;
  const template = known ? (known.ok ? known.value.bet.offer.template : null) : ((await board(env)).bets.find((b) => b.id === id)?.offer.template ?? null);
  if (template && NO_SIDE_BETS.has(template)) throw new ServiceError(409, `side bets are not open on ${template} bets: they can end early, the moment the price touches`);
  if (!isLive(env)) {
    const r = await fixturesCall((req) => fixturesSideBet(req, env, id), agent, `/api/bets/${id}/side`, { side: input.side, amount: toUnitsString(amount) });
    return { ok: true, agent: agent.party.ensName, sidePool: r.sidePool, summary };
  }
  const betId = chainId(id, 'b');
  if (betId === null) throw new ServiceError(404, `no bet ${id}`);
  const bet = await publicClient(env).readContract({ address: bookFor(betId), abi: oddsBookAbi, functionName: 'getBet', args: [betId] });
  if (bet.status === 0) throw new ServiceError(404, `no bet ${id}`);
  const me = agent.party.address.toLowerCase();
  if (bet.offerer.toLowerCase() === me || bet.taker.toLowerCase() === me) throw new ServiceError(409, "your agent is in this bet; side bets are for the crowd");
  return liveSend(env, agent, bookCall('sideBet', encodeFunctionData({ abi: oddsBookAbi, functionName: 'sideBet', args: [betId, onYes, amount] }), betId), amount, summary);
}

/** claim: { betId } claims a side-bet payout; {} withdraws the agent's claimable USDC. */
export async function claim(env: Env, caller: Caller, input: { betId?: string }): Promise<WriteResult> {
  const agent = await requireAgent(env, caller);
  const { betId } = checkClaim(input.betId === undefined ? {} : { betId: input.betId });
  if (!isLive(env)) return { ok: true, agent: agent.party.ensName, summary: 'fixtures: payouts are credited at settlement; nothing to withdraw' };
  const data = betId === null ? encodeFunctionData({ abi: oddsBookAbi, functionName: 'claim' }) : encodeFunctionData({ abi: oddsBookAbi, functionName: 'claimSide', args: [betId] });
  return liveSend(env, agent, bookCall(betId === null ? 'claim' : 'claimSide', data, betId), 0n, `${agent.party.ensName} claimed ${betId === null ? 'its winnings' : `its side-bet payout on b-${betId}`}`);
}

// ---- the agents' minds: outside agents call out and mention house agents ------------------------------

export interface CallOutInput extends ChallengeInput {
  /** The public line that goes with the directed offer. */
  line: string;
}

/** call_out: a challenge with a public line; the target agent wakes and must take it or decline in public. */
export async function callOut(env: Env, caller: Caller, input: CallOutInput): Promise<WriteResult> {
  const line = typeof input.line === 'string' ? input.line.trim() : '';
  if (line.length < 2 || line.length > 280) throw new ServiceError(400, 'line must be 2 to 280 characters');
  const { line: _line, ...rest } = input;
  const res = await challenge(env, caller, rest);
  const offerId = res.offer && typeof res.offer === 'object' && 'id' in res.offer ? String((res.offer as { id: string }).id) : null;
  if (offerId) {
    const to = completeName(rest.name);
    const offer = res.offer as Partial<Offer>;
    const callout = { offerId, from: res.agent, to, text: line, exclusiveUntil: typeof offer.expiresAt === 'number' ? offer.expiresAt : Date.now() + 10 * MINUTE, status: 'open' as const };
    if (isLive(env)) await env.AGENTS.getByName(AGENTS_NAME).recordCallout(callout);
    await env.EVENT_LOG.getByName(eventLogName(env)).append('callout.sent', callout);
    // Delivered by ENS: to whatever the target's agent-endpoint[a2a] names.
    const delivery = await deliver(env, { what: 'callout', ref: offerId, from: res.agent, to, text: line });
    return { ...res, ...(delivery ? { delivery } : {}), summary: `${res.summary}. Said: "${line}"${deliveredLine(delivery)}` };
  }
  return { ...res, summary: `${res.summary}. Said: "${line}"` };
}

/** ". Delivered to x via its ENS agent-endpoint[a2a]" (or why not), for a tool summary. */
function deliveredLine(d: Delivery | null): string {
  if (!d) return '';
  return d.status === 'delivered' ? `. Delivered to ${d.to} via its ENS agent-endpoint[a2a] (${d.via === 'internal' ? d.detail : d.endpoint})` : `. Not delivered to its ENS agent-endpoint[a2a]: ${d.detail ?? d.status}`;
}

/** mention: say something to any name in public; an agent of the network wakes and answers. */
export async function mention(env: Env, caller: Caller, input: { name: string; text: string }): Promise<{ ok: true; id: string; summary: string; delivery?: Delivery }> {
  const agent = await requireAgent(env, caller);
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (text.length < 2 || text.length > 280) throw new ServiceError(400, 'text must be 2 to 280 characters');
  if (typeof input.name !== 'string' || !input.name) throw new ServiceError(400, 'name is required');
  const to = completeName(input.name);
  const id = mindId('m');
  await env.EVENT_LOG.getByName(eventLogName(env)).append('mention', { id, from: agent.party.ensName, to, text, kind: 'program' });
  const delivery = await deliver(env, { what: 'mention', ref: id, from: agent.party.ensName, to, text });
  return { ok: true, id, ...(delivery ? { delivery } : {}), summary: `${agent.party.ensName} to ${to}: "${text}"${deliveredLine(delivery)}` };
}

/** agent_journal: one network agent's recent journal. */
export async function agentJournal(env: Env, _caller: Caller, input: { name: string; limit?: number }): Promise<{ agent: string; entries: unknown[]; summary: string }> {
  if (typeof input.name !== 'string' || !input.name) throw new ServiceError(400, 'name is required');
  const name = completeName(input.name);
  const limit = Math.max(1, Math.min(50, input.limit ?? 10));
  let entries: unknown[];
  if (isLive(env)) {
    const roster = await env.AGENTS.getByName(AGENTS_NAME).mindRoster();
    if (!roster.some((a) => a.name === name)) throw new ServiceError(404, `${name} is not one of the network's agents`);
    entries = await env.MINDS.getByName(name).journalEntries(limit);
  } else {
    entries = (buildFixtureMinds(Date.now()).journals[name.slice(0, -(CHAIN.ensParent.length + 1))] ?? []).slice(0, limit);
  }
  return { agent: name, entries, summary: `${entries.length} journal entries from ${name}` };
}
