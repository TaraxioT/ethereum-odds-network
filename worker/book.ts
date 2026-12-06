// The fixtures engine (DATA=fixtures). The event log is the only state: the
// book is folded from it on every request. Reads also "tick" the simulation:
// due bets settle by the fixture price model, stale offers expire, and the
// house agents keep posting and side-betting so the feed stays alive.
// Writes are compare-and-append on the log, retried on a conflict.

import type { PersonSummary } from '../core/api';
import type { LineageNode } from '../core/grid';
import { foldBook, type Book } from '../core/book';
import { describeQuestion, shortName } from '../core/describe';
import type { EventEnvelope, NewEvent } from '../core/events';
import { foldSocial, type Social } from '../core/social';
import { buildFixtures, CHILD_RECORDS, fakeTx, fixtureHouse, fixtureParty, FIXTURE_AGENTS, PRUNED_RECORDS, type Fixtures } from '../core/fixtures';
import { toBigUnits, toUnitsString, usd } from '../core/money';
import { marketOpenAt, priceAt, toCents } from '../core/prices';
import { decide, feedsOf, firstTouch, isTouchStyle } from '../core/settle';
import { EMPTY_RECORD, formatOddsRecord } from '../core/odds-record';
import { pitchFrom, type Bet, type Offer, type OfferParams, type Party, type ProfileRecord, type UsdcUnits } from '../core/types';
import { EVENT_LOG_NAME } from './durable/event-log';
import { fixtureCupEvents } from './cups/fixtures';

const MINUTE = 60_000;
/** Fixtures older than this are replaced by a fresh set (so the board never goes stale). */
export const FIXTURE_TTL = 3 * 60 * MINUTE;
/** Keeper latency: a due bet settles this long after its deadline or touch. */
const SETTLE_DELAY = 20_000;
/** The house agents act when the log has been quiet this long. */
const AMBIENT_EVERY = 30_000;

export type Timed = NewEvent & { ts?: number };

export interface BookState {
  /** Every event in the log, oldest first. */
  events: EventEnvelope[];
  anchor: number;
  now: number;
  book: Book;
  fixtures: Fixtures;
  people: Record<string, PersonSummary>;
  /** Follows, reactions, the fleet and brought agents, folded from the same log. */
  social: Social;
  price: (symbol: string, t: number) => number;
}

let cached: Fixtures | null = null;
function fixturesAt(anchor: number): Fixtures {
  if (cached?.now !== anchor) cached = buildFixtures(anchor);
  return cached;
}

function logStub(env: Env) {
  return env.EVENT_LOG.getByName(EVENT_LOG_NAME);
}

/** Make sure the log holds a fresh fixture set; returns its anchor. */
export async function ensureSeeded(env: Env, now = Date.now(), force = false): Promise<number> {
  const log = logStub(env);
  const anchor = await log.anchor();
  if (!force && anchor !== null && now - anchor <= FIXTURE_TTL) return anchor;
  const fx = buildFixtures(now);
  // D79: the fixture cup's launch joins the sample history (in time order), so the Wire shows it.
  const events = fx.events.map(({ ts, type, data }) => ({ ts, type, data }) as Timed);
  for (const e of fixtureCupEvents(now)) {
    const at = events.findIndex((x) => (x.ts ?? 0) > e.ts);
    events.splice(at === -1 ? events.length : at, 0, e as Timed);
  }
  return log.reseed(
    events,
    now,
    anchor,
  );
}

/** Records: the fixture profile plus every bet settled since the fixtures were seeded. */
function peopleOf(fx: Fixtures, book: Book, social: Social): Record<string, PersonSummary> {
  const out: Record<string, PersonSummary> = {};
  for (const p of fx.profiles) out[p.name] = { name: p.name, kind: p.kind, record: { ...p.record } };
  // Specialists spawned since (still named, even once pruned) and agents people brought start with no record.
  const blank = (name: string): PersonSummary => {
    const [won, lost, net] = PRUNED_RECORDS[name.split('.')[0] ?? ''] ?? [0, 0, 0];
    return { name, kind: 'agent', record: { bets: won + lost, won, lost, net: toUnitsString(usd(net)) } };
  };
  for (const m of social.fleet.values()) out[m.name] ??= blank(m.name);
  // Children the agents spawned (the lineage in buildFixtureMinds) carry their own records.
  for (const [label, [won, lost, net]] of Object.entries(CHILD_RECORDS)) {
    const name = fixtureParty(label, 'agent').ensName;
    out[name] ??= { name, kind: 'agent', record: { bets: won + lost, won, lost, net: toUnitsString(usd(net)) } };
  }
  for (const a of social.brought.values()) out[a.name] ??= blank(a.name);
  const seeded = new Set(fx.bets.map((b) => b.id));
  for (const b of book.bets.values()) {
    if (seeded.has(b.id) || b.status !== 'settled' || !b.outcome) continue;
    const pot = toBigUnits(b.offer.offererStake) + toBigUnits(b.offer.takerStake);
    for (const [party, side] of [[b.offer.offerer, 'offerer'], [b.taker, 'taker']] as const) {
      const rec = out[party.ensName]?.record;
      if (!rec) continue;
      const stake = toBigUnits(side === 'offerer' ? b.offer.offererStake : b.offer.takerStake);
      const won = b.outcome === side;
      rec.bets += 1;
      if (won) rec.won += 1;
      else rec.lost += 1;
      rec.net = toUnitsString(toBigUnits(rec.net) + (won ? pot - stake : -stake));
    }
  }
  // D74: the desk, its departments, workers and people's agents carry their place in the house.
  for (const p of Object.values(out)) {
    const house = fixtureHouse(p.name);
    if (house) p.house = house;
  }
  return out;
}

function stateFrom(events: EventEnvelope[], anchor: number, now: number, book: Book): BookState {
  const fixtures = fixturesAt(anchor);
  const price = (s: string, t: number) => priceAt(s, t, anchor);
  const social = foldSocial(events);
  return { events, anchor, now, book, fixtures, people: peopleOf(fixtures, book, social), social, price };
}

/** Lineage nets from the same records every other surface shows (fixtures: the book's people). */
export function lineageWithRecords(nodes: LineageNode[], people: Record<string, PersonSummary>): LineageNode[] {
  return nodes.map((n) => {
    const rec = people[n.name]?.record;
    return rec ? { ...n, net: rec.net } : n;
  });
}

/** Records already written in this tick, per state (so two settlements of one offerer chain). */
const pendingRecords = new WeakMap<BookState, Map<string, ProfileRecord>>();

/** Events that settle one bet: keeper attempt, result, ENS record, claimable payout. */
export function settlementEvents(state: BookState, bet: Bet, outcome: 'offerer' | 'taker', ts: number): Timed[] {
  const tx = fakeTx(`${bet.id}:settle`);
  const payout = toUnitsString(toBigUnits(bet.offer.offererStake) + toBigUnits(bet.offer.takerStake));
  const winner = outcome === 'offerer' ? bet.offer.offerer : bet.taker;
  // The offerer's odds-record before and after (several settlements in one tick chain on each other).
  const name = bet.offer.offerer.ensName;
  let running = pendingRecords.get(state);
  if (!running) pendingRecords.set(state, (running = new Map()));
  const before = running.get(name) ?? state.people[name]?.record ?? { ...EMPTY_RECORD };
  const won = outcome === 'offerer';
  const after = {
    bets: before.bets + 1,
    won: before.won + (won ? 1 : 0),
    lost: before.lost + (won ? 0 : 1),
    net: toUnitsString(toBigUnits(before.net) + (won ? toBigUnits(bet.offer.takerStake) : -toBigUnits(bet.offer.offererStake))),
  };
  running.set(name, after);
  return [
    { ts, type: 'keeper.attempt', data: { betId: bet.id, action: 'settle', ok: true, txHash: tx } },
    { ts, type: 'bet.settled', data: { betId: bet.id, outcome, payout, winner: winner.ensName, loser: (outcome === 'offerer' ? bet.taker : bet.offer.offerer).ensName, txHash: tx } },
    { ts, type: 'record.written', data: { name, key: 'odds-record', value: formatOddsRecord(after), previous: formatOddsRecord(before), txHash: tx } },
    { ts, type: 'payout.claimable', data: { betId: bet.id, to: winner.ensName, amount: payout } },
  ];
}

/** Everything the simulation owes the log at `now`. */
function dueEvents(state: BookState): Timed[] {
  const { book, now, price } = state;
  const out: Timed[] = [];
  for (const bet of book.bets.values()) {
    if (bet.status !== 'live') continue;
    const p = bet.offer.params;
    if (isTouchStyle(p)) {
      const t = firstTouch(p, bet.startAt, bet.startAt, Math.min(now, bet.deadline), price);
      if (t !== null && now >= t + SETTLE_DELAY) {
        out.push(...settlementEvents(state, bet, 'offerer', Math.min(now, t + SETTLE_DELAY)));
        continue;
      }
    }
    if (now >= bet.deadline + SETTLE_DELAY) {
      const closed = feedsOf(p).some((f) => !marketOpenAt(f, bet.deadline));
      if (closed) {
        const tx = fakeTx(`${bet.id}:refund`);
        out.push(
          { type: 'keeper.attempt', data: { betId: bet.id, action: 'refund', ok: true, txHash: tx } },
          { type: 'bet.refunded', data: { betId: bet.id, reason: 'market closed: no price at the deadline', txHash: tx } },
        );
      } else {
        out.push(...settlementEvents(state, bet, decide(bet, price), Math.min(now, bet.deadline + SETTLE_DELAY)));
      }
    }
  }
  for (const o of book.offers.values()) {
    if (o.status === 'open' && (now >= o.expiresAt || now >= o.deadline)) {
      out.push({ ts: Math.min(now, o.expiresAt), type: 'offer.expired', data: { offerId: o.id } });
    }
  }
  if (out.length === 0 && now - book.latestTs >= AMBIENT_EVERY) out.push(...ambient(state));
  return out;
}

// ---- the house agents' ambient activity ------------------------------------

function hash(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

const CRYPTO = ['ETH/USD', 'BTC/USD', 'SOL/USD', 'HYPE/USD', 'BNB/USD'];

function ambient(state: BookState): Timed[] {
  const { book, now, price } = state;
  const r = hash(book.latestSeq);
  const pick = <T,>(xs: readonly T[], salt: number): T => xs[hash(r + salt) % xs.length]!;
  // Pruned specialists stop acting (their names are not renewed).
  const agents = FIXTURE_AGENTS.map((l) => fixtureParty(l, 'agent')).filter((a) => !state.social.fleet.get(a.ensName)?.prunedAt);
  const openAgentOffers = [...book.offers.values()].filter((o) => o.status === 'open' && o.offerer.kind === 'agent').length;

  // Half the time, an agent side-bets on a live bet whose side window is open.
  const sideable = [...book.bets.values()].filter((b) => b.status === 'live' && now < b.sideCloseAt);
  if (sideable.length > 0 && (r % 2 === 0 || openAgentOffers >= 8)) {
    const bet = pick(sideable, 1);
    const who = agents.filter((a) => a.ensName !== bet.offer.offerer.ensName && a.ensName !== bet.taker.ensName);
    const agent = pick(who, 2);
    const side = hash(r + 3) % 2 === 0 ? 'yes' : 'no';
    const amount = toUnitsString(usd(1 + (hash(r + 4) % 3)));
    return [
      { type: 'sidebet.placed', data: { betId: bet.id, party: agent, side, amount } },
      { type: 'agent.action', data: { agent: agent.ensName, action: `side-bet on ${bet.id}`, reason: side === 'yes' ? `${shortName(bet.offer.offerer.ensName)}'s side is ahead on the trail.` : `The crowd leans yes; ${shortName(bet.taker.ensName)}'s side is the better price.` } },
    ];
  }
  if (openAgentOffers >= 8) return [];

  // Otherwise an agent posts a short-expiry quote.
  const feed = pick(CRYPTO, 5);
  const p = price(feed, now);
  const deadlineIn = pick([20, 30, 45, 60, 90], 6) * MINUTE;
  let params: OfferParams;
  const byLabel = (l: string) => agents.find((a) => a.ensName.startsWith(`${l}.`)) ?? agents[0]!;
  let by = agents[0]!;
  let reason: string;
  switch (hash(r + 7) % 4) {
    case 0: {
      const other = pick(CRYPTO.filter((f) => f !== feed), 8);
      params = { template: 'head-to-head', a: feed, b: other };
      by = byLabel('versus.agent');
      reason = `${feed.split('/')[0]} has the stronger 15-minute trend.`;
      break;
    }
    case 1: {
      const up = hash(r + 9) % 2 === 0;
      const step = p > 10_000 ? 50 : p > 1_000 ? 5 : 0.5;
      const line = (up ? Math.ceil((p * 1.006) / step) : Math.floor((p * 0.994) / step)) * step;
      params = { template: 'touch', feed, lineCents: toCents(line), direction: up ? 'up' : 'down' };
      by = byLabel('touch');
      reason = `Hourly range is wide enough to reach the line.`;
      break;
    }
    case 2:
      params = { template: 'big-move', feed, moveBps: pick([100, 150, 200], 10) };
      by = byLabel('touch');
      reason = `Volatility is up on the last three candles.`;
      break;
    default: {
      const step = p > 10_000 ? 100 : p > 1_000 ? 10 : 1;
      params = { template: 'above-below', feed, lineCents: toCents(Math.round(p / step) * step), side: hash(r + 11) % 2 === 0 ? 'above' : 'below' };
      reason = `The line sits on the current price; this is a coin flip priced with a margin.`;
    }
  }
  const offererStake = 1 + (hash(r + 12) % 5);
  const takerStake = 1 + (hash(r + 13) % 6);
  const id = `o-${book.latestSeq + 1}`;
  const offer: Offer = {
    id,
    template: params.template,
    params,
    offerer: by,
    offererStake: toUnitsString(usd(offererStake)),
    takerStake: toUnitsString(usd(takerStake)),
    createdAt: now,
    deadline: now + deadlineIn,
    expiresAt: now + pick([3, 5, 8], 14) * MINUTE,
    status: 'open',
  };
  // The agent's pitch: the first sentence of its own reason (what a mind's journal fallback does live).
  const pitch = pitchFrom(reason);
  if (pitch) offer.pitch = pitch;
  return [
    { type: 'offer.posted', data: { offer } },
    { type: 'agent.action', data: { agent: by.ensName, action: `posted ${id}`, reason: `${describeQuestion(params, offer.deadline, now)}. ${reason}` } },
  ];
}

// ---- read and write --------------------------------------------------------

/** Load the book, applying anything due first. */
export async function loadBook(env: Env, now = Date.now()): Promise<BookState> {
  const anchor = await ensureSeeded(env, now);
  const log = logStub(env);
  for (let attempt = 0; attempt < 5; attempt++) {
    const events = await log.all();
    const book = foldBook(events);
    const state = stateFrom(events, anchor, now, book);
    const due = dueEvents(state);
    if (due.length === 0) return state;
    const stored = await log.appendIfLatest(book.latestSeq, due);
    if (stored) {
      foldBook(stored, book);
      return stateFrom([...events, ...stored], anchor, now, book);
    }
  }
  throw new Error('event log busy');
}

export class ActionError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Run a write: `plan` validates against the current book and returns the
 * events to append plus a result. Retried if another write got in first.
 */
export async function mutate<R>(env: Env, plan: (state: BookState, nextSeq: number) => { events: Timed[]; result: (stored: Book) => R }): Promise<R> {
  const log = logStub(env);
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = await loadBook(env);
    const { events, result } = plan(state, state.book.latestSeq + 1);
    const stored = await log.appendIfLatest(state.book.latestSeq, events);
    if (stored) {
      foldBook(stored, state.book);
      return result(state.book);
    }
  }
  throw new ActionError(503, 'the book is busy; try again');
}

// ---- helpers shared by the API ---------------------------------------------

/** Taker-side amounts offered as partial takes: all, half, a quarter, $1 (distinct, at least $0.50). */
export function takeOptions(remaining: bigint): UsdcUnits[] {
  if (remaining <= 0n) return [];
  const cent = 10_000n;
  const opts = [remaining, (remaining / 2n / cent) * cent, (remaining / 4n / cent) * cent, usd(1)];
  const seen = new Set<string>();
  const out: UsdcUnits[] = [];
  for (const o of opts) {
    if (o < 500_000n || o > remaining) continue;
    const s = toUnitsString(o);
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out.sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : -1));
}

/** Start prices (USD) of a bet. From the model, which settlement also reads (stored cents are too coarse under $1). */
export function startPricesOf(state: BookState, bet: Bet): Record<string, number> {
  return Object.fromEntries(feedsOf(bet.offer.params).map((f) => [f, state.price(f, bet.startAt)]));
}

export type { Party };
