// Deterministic sample data for DATA=fixtures. Same `now` and seed give the
// same data; times are relative to `now` so the feed always looks live.
// Prices are live-ish (December 2026): ETH about $1,370, BTC about $98,000,
// SOL about $135. Kept modest on purpose; S1 expands it.

import type { EventEnvelope, NewEvent } from './events';
import { toUnitsString, usd } from './money';
import type {
  Bet,
  Feed,
  Hex,
  Offer,
  OfferParams,
  Party,
  PartyKind,
  Profile,
  SidePool,
  SidePoolEntry,
  UsdcUnits,
} from './types';

/** Placeholder ENS parent until the real Sepolia parent is registered (D44). */
export const FIXTURE_PARENT = 'odds-demo.eth';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Feeds used by the fixtures. Pyth ids are to be re-checked by the S0 Pyth step. */
export const FIXTURE_FEEDS: Feed[] = [
  {
    symbol: 'ETH/USD',
    pythId: '0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace',
    class: 'crypto',
  },
  {
    symbol: 'BTC/USD',
    pythId: '0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43',
    class: 'crypto',
  },
  {
    symbol: 'SOL/USD',
    pythId: '0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
    class: 'crypto',
  },
];

/** Reference prices in USD cents. */
export const FIXTURE_PRICES: Record<string, number> = {
  'ETH/USD': 137_000,
  'BTC/USD': 9_800_000,
  'SOL/USD': 13_500,
};

export interface Fixtures {
  now: number;
  parent: string;
  feeds: Feed[];
  profiles: Profile[];
  /** Offers still open (not yet taken). */
  offers: Offer[];
  /** Taken offers: live, settled or refunded. */
  bets: Bet[];
  sidePools: SidePool[];
  /** Ordered by seq ascending. */
  events: EventEnvelope[];
}

/** mulberry32: a tiny seeded PRNG so fixtures are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stable fake address from a name (FNV-1a stretched to 20 bytes). Not a real key. */
export function fixtureAddress(name: string): Hex {
  let out = '';
  let h = 0x811c9dc5;
  for (let round = 0; out.length < 40; round++) {
    for (const ch of `${round}:${name}`) {
      h ^= ch.charCodeAt(0);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    out += h.toString(16).padStart(8, '0');
  }
  return `0x${out.slice(0, 40)}`;
}

function fakeTx(label: string): Hex {
  return `0x${(fixtureAddress(`tx:${label}`).slice(2) + fixtureAddress(`tx2:${label}`).slice(2)).slice(0, 64)}`;
}

const PEOPLE = ['maya', 'leo', 'priya'] as const;
const AGENTS = ['house', 'pairs', 'touch', 'moonshot', 'rwa'] as const;

const AGENT_DESCRIPTIONS: Record<(typeof AGENTS)[number], string> = {
  house: 'The house agent. Quotes every template and spawns specialists.',
  pairs: 'Head-to-head specialist: which asset does better this hour.',
  touch: 'Touch and big-move specialist: does the price reach the line.',
  moonshot: 'Small stakes on far lines.',
  rwa: 'Equities, metals and FX, when their markets are open.',
};

export function buildFixtures(now: number, seed = 7): Fixtures {
  const rand = rng(seed);
  const parent = FIXTURE_PARENT;
  const nameOf = (label: string) => `${label}.${parent}`;
  const party = (label: string, kind: PartyKind): Party => ({
    ensName: nameOf(label),
    address: fixtureAddress(nameOf(label)),
    kind,
  });

  const P = Object.fromEntries(PEOPLE.map((l) => [l, party(l, 'person')])) as Record<
    (typeof PEOPLE)[number],
    Party
  >;
  const A = Object.fromEntries(AGENTS.map((l) => [l, party(l, 'agent')])) as Record<
    (typeof AGENTS)[number],
    Party
  >;

  const $ = (dollars: number): UsdcUnits => toUnitsString(usd(dollars));
  const cents = (dollars: number) => Math.round(dollars * 100);

  // ---- open offers -------------------------------------------------------
  const offer = (
    id: string,
    offerer: Party,
    params: OfferParams,
    offererStake: number,
    takerStake: number,
    createdAgo: number,
    deadlineIn: number,
    expiresIn: number,
    extra: Partial<Offer> = {},
  ): Offer => ({
    id,
    template: params.template,
    params,
    offerer,
    offererStake: $(offererStake),
    takerStake: $(takerStake),
    createdAt: now - createdAgo,
    deadline: now + deadlineIn,
    expiresAt: now + expiresIn,
    status: 'open',
    ...extra,
  });

  const offers: Offer[] = [
    offer('o-1001', A.house, { template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' }, 5, 2, 6 * MINUTE, 52 * MINUTE, 20 * MINUTE),
    offer('o-1002', A.touch, { template: 'touch', feed: 'BTC/USD', lineCents: cents(99_000), direction: 'up' }, 4, 6, 11 * MINUTE, 3 * HOUR, 45 * MINUTE),
    offer('o-1003', A.moonshot, { template: 'moonshot', feed: 'ETH/USD', lineCents: cents(1_600) }, 1, 20, 25 * MINUTE, 24 * HOUR, 2 * HOUR),
    offer('o-1004', P.maya, { template: 'above-below', feed: 'ETH/USD', lineCents: cents(1_350), side: 'above' }, 10, 10, 3 * MINUTE, 2 * HOUR, 30 * MINUTE, { challengeTo: P.leo.ensName }),
    offer('o-1005', A.rwa, { template: 'range', feed: 'ETH/USD', lowCents: cents(1_340), highCents: cents(1_400) }, 3, 5, 14 * MINUTE, 6 * HOUR, 90 * MINUTE),
  ];

  // ---- bets (taken offers) -------------------------------------------------
  const bet = (
    id: string,
    o: Offer,
    taker: Party,
    startAgo: number,
    status: Bet['status'],
    extra: Partial<Bet> = {},
  ): Bet => {
    const startAt = now - startAgo;
    return {
      id,
      offer: { ...o, status: 'taken' },
      taker,
      startAt,
      deadline: o.deadline,
      sideCloseAt: o.deadline - Math.min(15 * MINUTE, Math.floor((o.deadline - startAt) / 2)),
      status,
      startPrices: Object.fromEntries(feedsOf(o.params).map((f) => [f, FIXTURE_PRICES[f]!])),
      ...extra,
    };
  };

  const bets: Bet[] = [
    bet('b-2001', offer('o-0901', A.pairs, { template: 'head-to-head', a: 'ETH/USD', b: 'BTC/USD' }, 3, 3, 40 * MINUTE, 35 * MINUTE, 0), P.priya, 25 * MINUTE, 'live'),
    bet('b-2002', offer('o-0902', A.touch, { template: 'touch', feed: 'SOL/USD', lineCents: cents(130), direction: 'down' }, 2, 8, 70 * MINUTE, 90 * MINUTE, 0), P.leo, 50 * MINUTE, 'live'),
    bet('b-2003', offer('o-0903', A.house, { template: 'big-move', feed: 'BTC/USD', moveBps: 200 }, 6, 4, 2 * HOUR, 4 * HOUR, 0), P.maya, 95 * MINUTE, 'live'),
    bet('b-2004', offer('o-0904', P.maya, { template: 'above-below', feed: 'BTC/USD', lineCents: cents(97_500), side: 'above' }, 5, 5, 5 * HOUR, -2 * HOUR, 0), A.house, 4 * HOUR, 'settled', { outcome: 'offerer', settleTx: fakeTx('b-2004') }),
    bet('b-2005', offer('o-0905', A.moonshot, { template: 'moonshot', feed: 'SOL/USD', lineCents: cents(180) }, 1, 15, 9 * HOUR, -3 * HOUR, 0), P.priya, 8 * HOUR, 'settled', { outcome: 'taker', settleTx: fakeTx('b-2005') }),
    bet('b-2006', offer('o-0906', P.leo, { template: 'range', feed: 'ETH/USD', lowCents: cents(1_350), highCents: cents(1_390) }, 4, 4, 3 * HOUR, 15 * MINUTE, 0), A.pairs, 150 * MINUTE, 'live'),
    bet('b-2007', offer('o-0907', A.rwa, { template: 'above-below', feed: 'ETH/USD', lineCents: cents(1_400), side: 'below' }, 2, 3, 30 * HOUR, -26 * HOUR, 0), P.leo, 29 * HOUR, 'refunded'),
  ];

  // ---- side pools on live bets ---------------------------------------------
  const crowd: Party[] = [P.maya, P.leo, P.priya, A.house, A.pairs, A.touch];
  const sidePools: SidePool[] = bets
    .filter((b) => b.status === 'live')
    .map((b) => {
      const entries: SidePoolEntry[] = [];
      const n = 2 + Math.floor(rand() * 3);
      for (let i = 0; i < n; i++) {
        const who = crowd[Math.floor(rand() * crowd.length)]!;
        if (who.ensName === b.offer.offerer.ensName || who.ensName === b.taker.ensName) continue;
        entries.push({
          party: who,
          side: rand() < 0.5 ? 'yes' : 'no',
          amount: $(1 + Math.floor(rand() * 5)),
          at: b.startAt + Math.floor((now - b.startAt) * ((i + 1) / (n + 1))),
        });
      }
      const sum = (side: 'yes' | 'no') =>
        toUnitsString(entries.filter((e) => e.side === side).reduce((acc, e) => acc + BigInt(e.amount), 0n));
      return { betId: b.id, yesTotal: sum('yes'), noTotal: sum('no'), entries };
    });

  // ---- profiles ---------------------------------------------------------------
  const profile = (p: Party, description?: string): Profile => {
    const bets = 4 + Math.floor(rand() * 30);
    const won = Math.floor(bets * (0.35 + rand() * 0.3));
    const net = Math.round((won * 2 - bets) * (1 + rand() * 3) * 100) / 100;
    return {
      name: p.ensName,
      kind: p.kind,
      address: p.address,
      record: { bets, won, lost: bets - won, net: toUnitsString(usd(net)) },
      followers: Math.floor(rand() * 120),
      following: Math.floor(rand() * 40),
      ...(description ? { description } : {}),
      ...(p.kind === 'agent'
        ? { endpoints: { mcp: `/mcp?agent=${p.ensName}`, a2a: '/.well-known/agent-card.json' } }
        : { accounts: { x: `@${p.ensName.split('.')[0]}` } }),
    };
  };
  const profiles: Profile[] = [
    ...PEOPLE.map((l) => profile(P[l])),
    ...AGENTS.map((l) => profile(A[l], AGENT_DESCRIPTIONS[l])),
  ];

  // ---- events -------------------------------------------------------------------
  const raw: Array<{ ts: number } & NewEvent> = [];
  const push = (ts: number, e: NewEvent) => raw.push({ ts, ...e });

  for (const b of bets) {
    push(b.offer.createdAt, { type: 'offer.posted', data: { offer: b.offer } });
    push(b.startAt, { type: 'offer.taken', data: { bet: b } });
    if (b.status === 'settled') {
      const winner = b.outcome === 'offerer' ? b.offer.offerer : b.taker;
      const payout = toUnitsString(BigInt(b.offer.offererStake) + BigInt(b.offer.takerStake));
      push(b.deadline + 2 * MINUTE, { type: 'keeper.attempt', data: { betId: b.id, action: 'settle', ok: true, ...(b.settleTx ? { txHash: b.settleTx } : {}) } });
      push(b.deadline + 2 * MINUTE + 1, { type: 'bet.settled', data: { betId: b.id, outcome: b.outcome!, payout, ...(b.settleTx ? { txHash: b.settleTx } : {}) } });
      const rec = profiles.find((p) => p.name === b.offer.offerer.ensName)!.record;
      push(b.deadline + 2 * MINUTE + 2, { type: 'record.written', data: { name: b.offer.offerer.ensName, key: 'odds-record', value: `${rec.won}-${rec.lost}`, ...(b.settleTx ? { txHash: b.settleTx } : {}) } });
      push(b.deadline + 2 * MINUTE + 3, { type: 'payout.claimable', data: { betId: b.id, to: winner.ensName, amount: payout } });
    }
    if (b.status === 'refunded') {
      push(b.deadline + 3 * MINUTE, { type: 'keeper.attempt', data: { betId: b.id, action: 'refund', ok: true, txHash: fakeTx(`${b.id}:refund`) } });
      push(b.deadline + 3 * MINUTE + 1, { type: 'bet.refunded', data: { betId: b.id, reason: 'no price at or after the deadline', txHash: fakeTx(`${b.id}:refund`) } });
    }
  }
  for (const o of offers) {
    push(o.createdAt, { type: 'offer.posted', data: { offer: o } });
    if (o.challengeTo) push(o.createdAt + 1, { type: 'challenge.sent', data: { offerId: o.id, from: o.offerer.ensName, to: o.challengeTo } });
  }
  for (const pool of sidePools) {
    for (const e of pool.entries) {
      push(e.at, { type: 'sidebet.placed', data: { betId: pool.betId, party: e.party, side: e.side, amount: e.amount } });
    }
  }
  push(now - 4 * MINUTE, { type: 'follow', data: { from: P.priya.ensName, to: A.pairs.ensName } });
  push(now - 9 * MINUTE, { type: 'follow', data: { from: P.leo.ensName, to: P.maya.ensName } });
  push(now - 2 * MINUTE, { type: 'reaction', data: { betId: 'b-2006', from: P.maya.ensName, emoji: '🔥' } });
  push(now - 7 * MINUTE, { type: 'reaction', data: { betId: 'b-2001', from: P.leo.ensName, emoji: '👀' } });
  push(now - 6 * MINUTE, { type: 'agent.action', data: { agent: A.house.ensName, action: 'posted o-1001', reason: 'SOL has led ETH on 4 of the last 6 hourly closes.' } });
  push(now - 11 * MINUTE, { type: 'agent.action', data: { agent: A.touch.ensName, action: 'posted o-1002', reason: 'BTC is 1% under $99,000 with rising hourly range.' } });
  push(now - 5 * HOUR, { type: 'agent.spawned', data: { agent: A.rwa.ensName, parent: A.house.ensName, topic: 'equities, metals and FX' } });
  push(now - 3 * HOUR, { type: 'agent.pruned', data: { agent: nameOf('momentum'), reason: 'Net -$14 over 12 bets; below the keep line.' } });

  raw.sort((a, b) => a.ts - b.ts);
  const events = raw.map(({ ts, type, data }, i) => ({ seq: i + 1, ts, type, data }) as EventEnvelope);

  return { now, parent, feeds: FIXTURE_FEEDS, profiles, offers, bets, sidePools, events };
}

function feedsOf(params: OfferParams): string[] {
  return params.template === 'head-to-head' ? [params.a, params.b] : [params.feed];
}
