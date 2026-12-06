// The REST API the web app (and later agents) use. DATA=fixtures serves the
// fixtures engine in worker/book.ts, whose only state is the event log; every
// write appends events, so the WebSocket feed reacts exactly as it will live.
// DATA=live reads come from the chain read model in worker/live (writes: 501 until built).

import type {
  Balances,
  BetResponse,
  BoardResponse,
  FeedInfo,
  FeedResponse,
  MeResponse,
  OfferResponse,
  PeopleResponse,
  PostOfferRequest,
  PricesResponse,
  SideBetRequest,
  TakeRequest,
  TakeResponse,
} from '../core/api';
import { remainingStake } from '../core/book';
import { assetLabel } from '../core/describe';
import { FEEDS } from '../core/feeds';
import { fakeTx } from '../core/fixtures';
import { formatUsd, toBigUnits, toUnitsString, usd } from '../core/money';
import { BASE_PRICES, isKnownSymbol, marketOpenAt, nextMarketOpen, priceSeries } from '../core/prices';
import { feedsOf } from '../core/settle';
import { TEMPLATE_IDS, type Bet, type Offer, type OfferParams, type Party } from '../core/types';
import { ActionError, ensureSeeded, loadBook, mutate, settlementEvents, startPricesOf, takeOptions, type BookState, type Timed } from './book';
import { error, json } from './http';
import { isFixedLine, marketTimes } from './live/params';
import { liveBet, liveFeed, liveOffer, liveOffers, livePeople, livePrices } from './live/api';
import { sessionUser, testLoginEnabled } from './session';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A take's start price is the first update at or after the take plus 15 s (anti-sniping). */
const START_DELAY = 15_000;
/** Per-bet maximum for either side, in USDC base units ($100). */
const MAX_STAKE = usd(100);
const MIN_STAKE = 500_000n;
const MAX_SIDE_BET = usd(20);

function requireFixtures(env: Env): Response | null {
  if (env.DATA === 'fixtures') return null;
  if (env.DATA === 'live') return error(501, 'DATA=live is not implemented yet');
  return error(500, `unknown DATA mode: ${env.DATA}`);
}

/** Wrap a handler: fixtures mode only, ActionError -> its status. */
export async function run(env: Env, fn: () => Promise<Response>): Promise<Response> {
  const bad = requireFixtures(env);
  if (bad) return bad;
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ActionError) return error(err.status, err.message);
    throw err;
  }
}

function feedInfo(state: BookState): FeedInfo[] {
  return FEEDS.map((f) => {
    const open = marketOpenAt(f.symbol, state.now);
    const next = open ? null : nextMarketOpen(f.symbol, state.now);
    const price = state.price(f.symbol, state.now);
    return {
      symbol: f.symbol,
      label: f.label,
      assetClass: f.assetClass,
      price,
      marketOpen: open,
      ...(next !== null ? { nextOpen: next } : {}),
      relativeOnly: (BASE_PRICES[f.symbol] ?? 1) < 1,
    };
  });
}

function marketClosedMessage(symbol: string, now: number): string {
  const next = nextMarketOpen(symbol, now);
  const when = next
    ? new Date(next).toLocaleString('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' })
    : 'later';
  return `${assetLabel(symbol)} market is closed; it opens ${when} New York time`;
}

export function openNow(o: Offer, now: number): boolean {
  return o.status === 'open' && now < o.expiresAt && now < o.deadline;
}

// ---- reads -----------------------------------------------------------------

/** GET /api/feed?after=<seq>&limit=<n>: newest events first. */
export function getFeed(env: Env, url: URL): Promise<Response> {
  if (env.DATA === 'live') return liveFeed(env, url);
  return run(env, async () => {
    const state = await loadBook(env);
    const after = Number(url.searchParams.get('after') ?? 0) || 0;
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 50) || 50));
    const events = state.events.filter((e) => e.seq > after).reverse().slice(0, limit);
    const betNames: NonNullable<FeedResponse['betNames']> = {};
    for (const e of events) {
      const id = 'betId' in e.data ? e.data.betId : e.type === 'offer.taken' ? e.data.bet.id : null;
      const b = id ? state.book.bets.get(id) : undefined;
      if (b) betNames[b.id] = { offerer: b.offer.offerer.ensName, taker: b.taker.ensName };
    }
    const body: FeedResponse = { now: state.now, latestSeq: state.book.latestSeq, events, betNames };
    return json(body);
  });
}

/** GET /api/offers: open offers, live and recent bets, side pools, names and feeds. */
export function getOffers(env: Env, request?: Request): Promise<Response> {
  if (env.DATA === 'live') return liveOffers(env);
  return run(env, async () => {
    const state = await loadBook(env);
    const viewer = request ? sessionUser(request, env) : null;
    const { book, now } = state;
    const offers = [...book.offers.values()].filter((o) => openNow(o, now)).sort((a, b) => a.deadline - b.deadline);
    const bets = [...book.bets.values()]
      .filter((b) => b.status === 'live' || b.deadline > now - 6 * HOUR)
      .sort((a, b) => a.deadline - b.deadline);
    const body: BoardResponse = {
      now,
      latestSeq: book.latestSeq,
      offers,
      bets,
      sidePools: bets.map((b) => book.sidePools.get(b.id)).filter((p) => p !== undefined),
      people: state.people,
      feeds: feedInfo(state),
      ...(viewer ? { following: [...(state.social.following.get(viewer.ensName) ?? [])] } : {}),
    };
    return json(body);
  });
}

function blockedReason(state: BookState, o: Offer): string | undefined {
  const { now } = state;
  if (o.status === 'taken') return 'This offer has been taken in full.';
  if (o.status === 'cancelled') return 'The offerer cancelled this offer.';
  if (o.status === 'expired' || now >= o.expiresAt) return 'This offer has expired.';
  if (now >= o.deadline) return 'The deadline has passed.';
  // D76: a fixed-line question may be taken while its market is closed if the deadline falls in open hours.
  const closed = isFixedLine(o.params) ? feedsOf(o.params).find((f) => !marketOpenAt(f, o.deadline)) : feedsOf(o.params).find((f) => !marketOpenAt(f, now + START_DELAY));
  if (closed) return `${marketClosedMessage(closed, now)}.`;
  return undefined;
}

/** GET /api/offers/:id */
export function getOffer(env: Env, id: string): Promise<Response> {
  if (env.DATA === 'live') return liveOffer(env, id);
  return run(env, async () => {
    const state = await loadBook(env);
    const offer = state.book.offers.get(id);
    if (!offer) return error(404, `no offer ${id}`);
    const blocked = blockedReason(state, offer);
    const body: OfferResponse = {
      now: state.now,
      offer,
      takeOptions: blocked ? [] : takeOptions(remainingStake(offer)),
      people: state.people,
      ethUsd: state.price('ETH/USD', state.now),
      bets: [...state.book.bets.values()].filter((b) => b.offer.id === id),
      ...(blocked ? { blocked } : {}),
    };
    return json(body);
  });
}

/** GET /api/bets/:id */
export function getBet(env: Env, id: string, request?: Request): Promise<Response> {
  if (env.DATA === 'live') return liveBet(env, id);
  return run(env, async () => {
    const state = await loadBook(env);
    const viewer = request ? sessionUser(request, env) : null;
    const bet = state.book.bets.get(id);
    if (!bet) return error(404, `no bet ${id}`);
    const settled = state.events.find((e) => e.type === 'bet.settled' && e.data.betId === id);
    const written = settled && state.events.find((e) => e.type === 'record.written' && e.seq > settled.seq && e.seq <= settled.seq + 3);
    const body: BetResponse = {
      now: state.now,
      bet,
      sidePool: state.book.sidePools.get(id) ?? null,
      reactions: state.book.reactions.get(id) ?? {},
      ...(viewer ? { myReactions: [...(state.social.reactedBy.get(id) ?? new Map<string, Set<string>>()).entries()].filter(([, who]) => who.has(viewer.ensName)).map(([emoji]) => emoji) } : {}),
      people: state.people,
      startPrices: startPricesOf(state, bet),
      ...(written && written.type === 'record.written' ? { recordAfter: written.data.value } : {}),
    };
    return json(body);
  });
}

/** GET /api/people */
export function getPeople(env: Env): Promise<Response> {
  if (env.DATA === 'live') return livePeople(env);
  return run(env, async () => {
    const state = await loadBook(env);
    const body: PeopleResponse = { people: Object.values(state.people) };
    return json(body);
  });
}

/** GET /api/prices?symbols=ETH/USD,BTC/USD&from=&to=&step= */
export function getPrices(env: Env, url: URL): Promise<Response> {
  if (env.DATA === 'live') return livePrices(env, url);
  return run(env, async () => {
    const anchor = await ensureSeeded(env);
    const now = Date.now();
    const symbols = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean).slice(0, 4);
    if (symbols.length === 0) return error(400, 'symbols is required');
    const unknown = symbols.find((s) => !isKnownSymbol(s));
    if (unknown) return error(400, `unknown symbol ${unknown}`);
    const to = Math.min(now, Number(url.searchParams.get('to') ?? now) || now);
    const from = Math.max(to - 7 * 24 * HOUR, Number(url.searchParams.get('from') ?? to - HOUR) || to - HOUR);
    const step = Math.max(1_000, Number(url.searchParams.get('step') ?? 0) || Math.ceil((to - from) / 240));
    const series = Object.fromEntries(symbols.map((s) => [s, priceSeries(s, from, to, step, anchor)]));
    const body: PricesResponse = { now, series };
    return json(body);
  });
}

/** What every fixtures person starts with, in dollars (their USDC before the sample history). */
export const FIXTURE_START_USDC = 200;

/**
 * A fixtures person's balances: USDC is FIXTURE_START_USDC plus their record's net, less what is
 * escrowed right now (the untaken part of their open offers, their stakes in live bets and live side
 * bets), never below zero. ETH is a fixed 0.05 for gas-free display.
 */
export function fixtureBalances(state: BookState, name: string): Balances {
  let usdc = usd(FIXTURE_START_USDC) + toBigUnits(state.people[name]?.record.net ?? '0');
  for (const o of state.book.offers.values()) {
    if (o.offerer.ensName !== name || !openNow(o, state.now)) continue;
    const T = toBigUnits(o.takerStake);
    const left = T - toBigUnits(o.takenStake ?? '0');
    if (T > 0n && left > 0n) usdc -= (toBigUnits(o.offererStake) * left) / T;
  }
  for (const b of state.book.bets.values()) {
    if (b.status !== 'live') continue;
    if (b.offer.offerer.ensName === name) usdc -= toBigUnits(b.offer.offererStake);
    if (b.taker.ensName === name) usdc -= toBigUnits(b.offer.takerStake);
    for (const e of state.book.sidePools.get(b.id)?.entries ?? []) if (e.party.ensName === name) usdc -= toBigUnits(e.amount);
  }
  return { eth: '50000000000000000', usdc: toUnitsString(usdc > 0n ? usdc : 0n) };
}

/** GET /api/me */
export async function getMe(request: Request, env: Env): Promise<Response> {
  const user = sessionUser(request, env);
  let profile = null;
  let balances: Balances | undefined;
  if (user && env.DATA === 'fixtures') {
    const state = await loadBook(env);
    profile = state.people[user.ensName] ?? null;
    balances = fixtureBalances(state, user.ensName);
  }
  const body: MeResponse = { user, profile, testLogin: testLoginEnabled(env), data: env.DATA, ...(balances ? { balances } : {}) };
  return json(body);
}

// ---- writes ----------------------------------------------------------------

/** Parties acting through an API token (an agent's MCP or REST call), keyed by the internal request. */
const actors = new WeakMap<Request, Party>();

/** Run a fixtures write handler as `party` instead of the session's person (worker/mcp). */
export function actAs(request: Request, party: Party): Request {
  actors.set(request, party);
  return request;
}

export function requireUser(request: Request, env: Env): Party {
  const user = actors.get(request) ?? sessionUser(request, env);
  if (!user) throw new ActionError(401, 'sign in first');
  return user;
}

export async function body<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new ActionError(400, 'expected a JSON body');
  }
}

export function units(value: unknown, what: string): bigint {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) throw new ActionError(400, `${what} must be USDC base units as a string`);
  const v = BigInt(value);
  if (v % 10_000n !== 0n) throw new ActionError(400, `${what} must be whole cents`);
  return v;
}

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Validate template parameters against live prices. Returns a clean copy. */
function checkParams(raw: unknown, state: BookState): OfferParams {
  if (!raw || typeof raw !== 'object') throw new ActionError(400, 'params is required');
  const p = raw as Record<string, unknown>;
  if (!TEMPLATE_IDS.includes(p.template as never)) throw new ActionError(400, 'unknown template');
  const feed = (key: string): string => {
    const s = p[key];
    if (typeof s !== 'string' || !isKnownSymbol(s)) throw new ActionError(400, `${key} must be a known feed`);
    return s;
  };
  const lineFeed = (key: string): string => {
    const s = feed(key);
    if ((BASE_PRICES[s] ?? 1) < 1) throw new ActionError(400, `${assetLabel(s)} is priced under $1; use head-to-head, big move or a relative moonshot`);
    return s;
  };
  const now = state.now;
  switch (p.template) {
    case 'head-to-head': {
      const a = feed('a');
      const b = feed('b');
      if (a === b) throw new ActionError(400, 'pick two different assets');
      return { template: 'head-to-head', a, b };
    }
    case 'touch': {
      const f = lineFeed('feed');
      if (!isInt(p.lineCents, 1, 1e12)) throw new ActionError(400, 'lineCents must be a whole number of cents');
      const dir = p.direction === 'down' ? 'down' : 'up';
      const nowCents = state.price(f, now) * 100;
      if (dir === 'up' ? p.lineCents <= nowCents : p.lineCents >= nowCents) throw new ActionError(400, 'a touch line must be away from the current price');
      return { template: 'touch', feed: f, lineCents: p.lineCents, direction: dir };
    }
    case 'big-move': {
      const f = feed('feed');
      if (!isInt(p.moveBps, 25, 5_000)) throw new ActionError(400, 'moveBps must be 25 to 5000');
      return { template: 'big-move', feed: f, moveBps: p.moveBps };
    }
    case 'above-below': {
      const f = lineFeed('feed');
      if (!isInt(p.lineCents, 1, 1e12)) throw new ActionError(400, 'lineCents must be a whole number of cents');
      return { template: 'above-below', feed: f, lineCents: p.lineCents, side: p.side === 'below' ? 'below' : 'above' };
    }
    case 'range': {
      const f = lineFeed('feed');
      if (!isInt(p.lowCents, 1, 1e12) || !isInt(p.highCents, 1, 1e12) || p.lowCents >= p.highCents) throw new ActionError(400, 'range needs lowCents below highCents');
      return { template: 'range', feed: f, lowCents: p.lowCents, highCents: p.highCents };
    }
    case 'moonshot': {
      if (p.moveBps !== undefined) {
        const f = feed('feed');
        if (!isInt(p.moveBps, 100, 10_000)) throw new ActionError(400, 'moveBps must be 100 to 10000');
        return { template: 'moonshot', feed: f, lineCents: 0, moveBps: p.moveBps };
      }
      const f = lineFeed('feed');
      if (!isInt(p.lineCents, 1, 1e12)) throw new ActionError(400, 'lineCents must be a whole number of cents');
      if (p.lineCents <= state.price(f, now) * 100) throw new ActionError(400, 'a moonshot line must be above the current price');
      return { template: 'moonshot', feed: f, lineCents: p.lineCents };
    }
  }
  throw new ActionError(400, 'unknown template');
}

function checkMarkets(params: OfferParams, times: number[], now: number): void {
  for (const f of feedsOf(params)) {
    for (const t of times) if (!marketOpenAt(f, t)) throw new ActionError(409, marketClosedMessage(f, now));
  }
}

/** POST /api/offers */
export function postOffer(request: Request, env: Env): Promise<Response> {
  return run(env, async () => {
    const user = requireUser(request, env);
    const req = await body<PostOfferRequest>(request);
    const result = await mutate(env, (state, nextSeq) => {
      const now = state.now;
      const params = checkParams(req.params, state);
      const offererStake = units(req.offererStake, 'offererStake');
      const takerStake = units(req.takerStake, 'takerStake');
      for (const s of [offererStake, takerStake]) {
        if (s < MIN_STAKE || s > MAX_STAKE) throw new ActionError(400, `each stake must be between ${formatUsd(MIN_STAKE)} and ${formatUsd(MAX_STAKE)}`);
      }
      if (!isInt(req.deadline, now + 2 * MINUTE - 5_000, now + 7 * 24 * HOUR)) throw new ActionError(400, 'the deadline must be 2 minutes to 7 days away');
      if (!isInt(req.expiresAt, now + MINUTE - 5_000, req.deadline)) throw new ActionError(400, 'the offer must stay open at least a minute and expire by the deadline');
      checkMarkets(params, marketTimes(params, now + START_DELAY, req.deadline), now);
      let challengeTo: string | undefined;
      if (req.challengeTo !== undefined) {
        if (!state.people[req.challengeTo]) throw new ActionError(400, `no one is called ${req.challengeTo}`);
        if (req.challengeTo === user.ensName) throw new ActionError(400, "you can't challenge yourself");
        challengeTo = req.challengeTo;
      }
      const offer: Offer = {
        id: `o-${nextSeq}`,
        template: params.template,
        params,
        offerer: user,
        offererStake: toUnitsString(offererStake),
        takerStake: toUnitsString(takerStake),
        deadline: req.deadline,
        expiresAt: req.expiresAt,
        status: 'open',
        createdAt: now,
        ...(challengeTo ? { challengeTo } : {}),
      };
      const events: Timed[] = [{ type: 'offer.posted', data: { offer } }];
      if (challengeTo) events.push({ type: 'challenge.sent', data: { offerId: offer.id, from: user.ensName, to: challengeTo } });
      return { events, result: () => offer };
    });
    return json({ ok: true, offer: result }, { status: 201 });
  });
}

/** POST /api/offers/:id/take */
export function takeOffer(request: Request, env: Env, id: string): Promise<Response> {
  return run(env, async () => {
    const user = requireUser(request, env);
    const req = await body<TakeRequest>(request);
    const pay = req.pay === 'eth' ? 'eth' : 'usdc';
    const res = await mutate(env, (state, nextSeq) => {
      const now = state.now;
      const offer = state.book.offers.get(id);
      if (!offer) throw new ActionError(404, `no offer ${id}`);
      const blocked = blockedReason(state, offer);
      if (blocked) throw new ActionError(409, blocked);
      if (offer.offerer.ensName === user.ensName) throw new ActionError(409, "you can't take your own offer");
      if (offer.challengeTo && offer.challengeTo !== user.ensName) throw new ActionError(403, `only ${offer.challengeTo} can take this challenge`);
      const amount = units(req.amount, 'amount');
      const remaining = remainingStake(offer);
      if (amount < MIN_STAKE || amount > remaining) throw new ActionError(400, `take between ${formatUsd(MIN_STAKE)} and ${formatUsd(remaining)}`);
      const offererPart = (toBigUnits(offer.offererStake) * amount) / toBigUnits(offer.takerStake);
      const startAt = now + START_DELAY;
      const bet: Bet = {
        id: `b-${nextSeq}`,
        offer: { ...offer, offererStake: toUnitsString(offererPart), takerStake: toUnitsString(amount), status: 'taken', takenStake: toUnitsString(amount) },
        taker: user,
        startAt,
        deadline: offer.deadline,
        sideCloseAt: startAt + Math.floor((offer.deadline - startAt) / 2),
        status: 'live',
        startPrices: Object.fromEntries(feedsOf(offer.params).map((f) => [f, Math.round(state.price(f, startAt) * 100)])),
      };
      const events: Timed[] = [{ type: 'offer.taken', data: { bet } }];
      let swap: TakeResponse['swap'];
      if (pay === 'eth') {
        // The swap is quoted at the live ETH price (never the Sepolia pool rate), with 0.3% for fee and slippage.
        const eth = (Number(amount) / 1e6 / state.price('ETH/USD', now)) * 1.003;
        swap = { ethIn: eth.toFixed(6), usdcOut: toUnitsString(amount), txHash: fakeTx(`${bet.id}:swap`) };
      }
      return { events, result: (): TakeResponse => ({ ok: true, bet, ...(swap ? { swap } : {}) }) };
    });
    return json(res, { status: 201 });
  });
}

/** POST /api/offers/:id/cancel */
export function cancelOffer(request: Request, env: Env, id: string): Promise<Response> {
  return run(env, async () => {
    const user = requireUser(request, env);
    await mutate(env, (state) => {
      const offer = state.book.offers.get(id);
      if (!offer) throw new ActionError(404, `no offer ${id}`);
      if (offer.offerer.ensName !== user.ensName) throw new ActionError(403, 'only the offerer can cancel');
      if (!openNow(offer, state.now)) throw new ActionError(409, 'this offer is no longer open');
      return { events: [{ type: 'offer.cancelled', data: { offerId: id, by: user.ensName } }], result: () => null };
    });
    return json({ ok: true, offerId: id });
  });
}

/** POST /api/bets/:id/side */
export function sideBet(request: Request, env: Env, id: string): Promise<Response> {
  return run(env, async () => {
    const user = requireUser(request, env);
    const req = await body<SideBetRequest>(request);
    if (req.side !== 'yes' && req.side !== 'no') throw new ActionError(400, 'side must be yes or no');
    const pool = await mutate(env, (state) => {
      const bet = state.book.bets.get(id);
      if (!bet) throw new ActionError(404, `no bet ${id}`);
      if (bet.status !== 'live') throw new ActionError(409, 'this bet is over');
      if (state.now >= bet.sideCloseAt) throw new ActionError(409, 'side bets closed halfway through the bet');
      if (bet.offer.offerer.ensName === user.ensName || bet.taker.ensName === user.ensName) throw new ActionError(409, "you're in this bet; side bets are for the crowd");
      const amount = units(req.amount, 'amount');
      if (amount < usd(1) || amount > MAX_SIDE_BET) throw new ActionError(400, `side bets are ${formatUsd(usd(1))} to ${formatUsd(MAX_SIDE_BET)}`);
      return {
        events: [{ type: 'sidebet.placed', data: { betId: id, party: user, side: req.side, amount: toUnitsString(amount) } }],
        result: (book) => book.sidePools.get(id) ?? null,
      };
    });
    return json({ ok: true, sidePool: pool }, { status: 201 });
  });
}

/**
 * POST /dev/settle/:id?outcome=taker|offerer: settle one live bet now, exactly as the keeper would at its deadline
 * (fixtures and automation only; the demo video uses it so the bet it takes settles on camera).
 */
export async function devSettle(req: Request, env: Env, id: string): Promise<Response> {
  if (!testLoginEnabled(env)) return error(404, 'not found');
  const bad = requireFixtures(env);
  if (bad) return bad;
  const outcome = new URL(req.url).searchParams.get('outcome') === 'offerer' ? 'offerer' : 'taker';
  return run(env, async () => {
    const bet = await mutate(env, (state) => {
      const b = state.book.bets.get(id);
      if (!b) throw new ActionError(404, `no bet ${id}`);
      if (b.status !== 'live') throw new ActionError(409, 'this bet is over');
      return { events: settlementEvents(state, b, outcome, state.now), result: (book) => book.bets.get(id) ?? null };
    });
    return json({ ok: true, bet }, { status: 201 });
  });
}

/** POST /dev/reset: fresh fixtures (automation only). */
export async function devReset(env: Env): Promise<Response> {
  if (!testLoginEnabled(env)) return error(404, 'not found');
  const bad = requireFixtures(env);
  if (bad) return bad;
  const anchor = await ensureSeeded(env, Date.now(), true);
  return json({ ok: true, anchor });
}
