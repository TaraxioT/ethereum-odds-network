// Deterministic sample data for DATA=fixtures. Same `now` and seed give the
// same data; times are relative to `now` so the feed always looks live.
// Prices come from the fixture price model (core/prices.ts), anchored at `now`
// to the live Pyth prices of 5 December 2026: ETH $1,378, BTC $43,788, SOL $55.39.
// Outcomes of past bets are decided by the same model, so trails and results agree.

import type { EnsRecord } from './api';
import type { EventEnvelope, NewEvent } from './events';
import { FEEDS } from './feeds';
import { toUnitsString, usd } from './money';
import { A2A_CARD_URL, MCP_URL, NETWORK_ORIGIN } from './network';
import { BASE_PRICES, priceAt, toCents } from './prices';
import { decide, feedsOf, firstTouch } from './settle';
import type {
  Bet,
  Feed,
  FeedClass,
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

/** The real test parent registered on Sepolia (D44, deployments/sepolia.json). */
export const FIXTURE_PARENT = 'odds-zzcvgh.eth';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const CLASS_OF: Record<string, FeedClass> = { crypto: 'crypto', 'us-equity': 'equity', metal: 'metal', fx: 'fx' };

/** Every feed in core/feeds.ts, in the older `Feed` shape. */
export const FIXTURE_FEEDS: Feed[] = FEEDS.map((f) => ({ symbol: f.symbol, pythId: f.id, class: CLASS_OF[f.assetClass] ?? 'crypto' }));

/** Reference prices in USD cents (the base of the price model). */
export const FIXTURE_PRICES: Record<string, number> = Object.fromEntries(
  Object.entries(BASE_PRICES).map(([s, p]) => [s, Math.round(p * 100)]),
);

/** People who can sign in with /dev/login?as=<n>, n starting at 1. */
export const FIXTURE_PEOPLE = ['maya', 'leo', 'priya', 'noor'] as const;
export const FIXTURE_AGENTS = ['house', 'pairs', 'touch', 'moonshot', 'rwa'] as const;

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

export function fakeTx(label: string): Hex {
  return `0x${(fixtureAddress(`tx:${label}`).slice(2) + fixtureAddress(`tx2:${label}`).slice(2)).slice(0, 64)}`;
}

export function fixtureName(label: string): string {
  return `${label}.${FIXTURE_PARENT}`;
}

export function fixtureParty(label: string, kind: PartyKind): Party {
  return { ensName: fixtureName(label), address: fixtureAddress(fixtureName(label)), kind };
}

/** The fixture person for /dev/login?as=<n> (1-based), or null. */
export function fixturePerson(n: number): Party | null {
  const label = FIXTURE_PEOPLE[n - 1];
  return label ? fixtureParty(label, 'person') : null;
}

const AGENT_DESCRIPTIONS: Record<(typeof FIXTURE_AGENTS)[number], string> = {
  house: 'The house agent. Quotes every template and spawns specialists.',
  pairs: 'Head-to-head specialist: which asset does better this hour.',
  touch: 'Touch and big-move specialist: does the price reach the line.',
  moonshot: 'Small stakes on far lines.',
  rwa: 'Equities, metals and FX, when their markets are open.',
};

// ---- the fleet and ENS records (S1b) -------------------------------------------

export interface FleetMeta {
  topic: string;
  /** One line of settings; a copy of the best specialist changes one of them. */
  settings: string;
  /** What the house funded it with, in dollars. Its bankroll is this plus its net. */
  funding: number;
  /** How long before the fixture `now` it was spawned. */
  spawnedAgo: number;
}

/** The house agent and its specialists (momentum was pruned 3 hours ago). */
export const FLEET: Record<(typeof FIXTURE_AGENTS)[number] | 'momentum', FleetMeta> = {
  house: { topic: 'every template', settings: 'family=all; margin=5%; max pot=$40', funding: 500, spawnedAgo: 40 * HOUR },
  pairs: { topic: 'head-to-head pairs', settings: 'family=head-to-head; margin=4%; max pot=$20', funding: 60, spawnedAgo: 30 * HOUR },
  touch: { topic: 'touches and big moves', settings: 'family=touch; margin=4%; max pot=$20', funding: 60, spawnedAgo: 26 * HOUR },
  moonshot: { topic: 'moonshots: small stakes on far lines', settings: 'family=moonshot; margin=6%; max pot=$25', funding: 30, spawnedAgo: 20 * HOUR },
  momentum: { topic: 'momentum: trend-following head-to-heads', settings: 'family=head-to-head; margin=2%; max pot=$20', funding: 30, spawnedAgo: 9 * HOUR },
  rwa: { topic: 'equities, metals and FX', settings: 'family=rwa; margin=5%; max pot=$20', funding: 40, spawnedAgo: 5 * HOUR },
};

/** Specialists' records: [won, lost, net in dollars]. */
const FLEET_RECORDS: Record<string, [number, number, number]> = {
  pairs: [35, 29, 9],
  touch: [28, 23, 6.4],
  moonshot: [9, 29, -11.5],
  rwa: [9, 8, 2.1],
};

/** Records of pruned specialists, kept on their (lapsed) names: [won, lost, net in dollars]. */
export const PRUNED_RECORDS: Record<string, [number, number, number]> = { momentum: [5, 7, -14] };

/** A fresh specialist's funding, in dollars. */
export const SPAWN_FUNDING = 25;

/** Template families the house can spawn a specialist for when demand is there. */
export const SPAWN_QUEUE: ReadonlyArray<{ label: string; topic: string; settings: string; templates: readonly string[] }> = [
  { label: 'range', topic: 'ranges: does the price end inside a band', settings: 'family=range; margin=4%; max pot=$20', templates: ['range'] },
  { label: 'swing', topic: 'big moves either way', settings: 'family=big-move; margin=4%; max pot=$20', templates: ['big-move'] },
  { label: 'lines', topic: 'above or below a line at the deadline', settings: 'family=above-below; margin=4%; max pot=$20', templates: ['above-below'] },
];

/** The house agent's real resolver on Sepolia (deployments/sepolia.json). */
const HOUSE_RESOLVER: Hex = '0x3a1699768416456870499294554da8654C824789';

/** Each agent has its own resolver, so record rights never leak across names. */
export function fixtureResolver(name: string): Hex {
  return name === fixtureName('house') ? HOUSE_RESOLVER : fixtureAddress(`resolver:${name}`);
}

/** ERC-8004 IdentityRegistry on Sepolia (deployments/sepolia.json), and its ERC-7930 encoding (used in the ENSIP-25 key). */
export const ERC8004_REGISTRY: Hex = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
const ERC8004_REGISTRY_7930 = '0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e';

/** ENSIP-31 entries (ERC-7930: this token on this chain). */
const PAY: Record<'usdc' | 'weth', { value: Hex; display: string }> = {
  usdc: { value: '0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', display: 'Paid in USDC on Ethereum' },
  weth: { value: '0x00010000010114c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', display: 'Paid in WETH on Ethereum (swapped from USDC through Uniswap at payout)' },
};

const PERSON_PAY: Record<string, 'usdc' | 'weth'> = { maya: 'weth', leo: 'usdc', priya: 'usdc', noor: 'weth' };

/** A stable ERC-8004 agent id from a name. */
function agentId(name: string): number {
  return 56_900 + (Number.parseInt(fixtureAddress(`8004:${name}`).slice(2, 8), 16) % 400);
}

function signedNet(net: string): string {
  const v = Number(BigInt(net)) / 1e6;
  return `${v < 0 ? '-' : '+'}${Math.abs(v).toFixed(2)}`;
}

export interface RecordsInput {
  name: string;
  kind: PartyKind;
  address: Hex;
  record: { bets: number; won: number; lost: number; net: UsdcUnits };
  description?: string;
  /** Fleet agents: the agent that spawned it. */
  parent?: string;
  settings?: string;
  /** Agents someone brought: the person who brought it. */
  owner?: string;
}

/**
 * The ENS records on a name, as its resolver serves them. Values follow the
 * ENSIPs (ENSIP-25/26/27/28/31); the odds-record format is the network's own,
 * declared in `schema`. In fixtures, signatures and agent ids are stand-ins.
 */
export function fixtureEnsRecords(input: RecordsInput, now: number): EnsRecord[] {
  const { name, kind, address, record } = input;
  const label = name.split('.')[0] ?? name;
  const odds: EnsRecord = {
    key: 'odds-record',
    kind: 'text',
    value: `v1 won=${record.won} lost=${record.lost} net=${signedNet(record.net)} n=${record.won + record.lost}`,
    standard: 'custom',
    writer: 'settlement contract',
  };
  if (kind === 'person') {
    const pay = PAY[PERSON_PAY[label] ?? 'usdc'];
    return [
      odds,
      { key: 'com.twitter', kind: 'text', value: label, display: `@${label} on X`, standard: 'ENSIP-5', writer: 'the owner', href: `https://x.com/${label}` },
      { key: 'payment-preference', kind: 'data', value: pay.value, display: pay.display, standard: 'ENSIP-31', writer: 'the owner' },
    ];
  }
  const addr = address.toLowerCase();
  const word = `0x${'0'.repeat(24)}${addr.slice(2)}`;
  const expiresAt = now + 2 * 365 * 24 * HOUR;
  const consentBytes = `0x${expiresAt.toString(16).padStart(64, '0')}${fixtureAddress(`sig:${name}`).slice(2)}${fixtureAddress(`sig2:${name}`).slice(2)}`;
  const id = agentId(name);
  const out: EnsRecord[] = [
    { key: 'class', kind: 'text', value: 'Agent', standard: 'ENSIP-27', writer: 'the network' },
    { key: 'schema', kind: 'text', value: `${NETWORK_ORIGIN}/.well-known/odds-agent-schema.json`, display: 'Declares odds-record, parent and settings', standard: 'ENSIP-27', writer: 'the network' },
    {
      key: 'agent-context',
      kind: 'text',
      value: input.owner
        ? `Brought by ${input.owner}. Offers, takes and side-bets through the network's MCP server. Its balance is its spending limit.`
        : `${input.description ?? 'An odds agent.'} Prices from recent Pyth history plus a margin; sizes bets from its own bankroll. Take any open offer at the quoted money.`,
      standard: 'ENSIP-26',
      writer: 'the agent',
    },
    { key: 'agent-endpoint[mcp]', kind: 'text', value: MCP_URL, standard: 'ENSIP-26', writer: 'the agent', href: MCP_URL },
    { key: 'agent-endpoint[a2a]', kind: 'text', value: A2A_CARD_URL, standard: 'ENSIP-26', writer: 'the agent', href: A2A_CARD_URL },
    { key: 'agent-endpoint[web]', kind: 'text', value: `${NETWORK_ORIGIN}/${name}`, standard: 'ENSIP-26', writer: 'the agent', href: `/${name}` },
  ];
  if (!input.owner) {
    out.push({
      key: `agent-registration[${ERC8004_REGISTRY_7930}][${id}]`,
      kind: 'text',
      value: '1',
      display: `ERC-8004 agent #${id} in the IdentityRegistry on Sepolia`,
      standard: 'ENSIP-25',
      writer: 'the network',
      href: `https://sepolia.etherscan.io/address/${ERC8004_REGISTRY}`,
    });
  }
  out.push(
    { key: 'accounts[1]', kind: 'data', value: word, display: `Operates ${address.slice(0, 6)}…${address.slice(-4)} on Ethereum`, standard: 'ENSIP-28', writer: 'the network' },
    {
      key: `accounts[1][${addr}]`,
      kind: 'data',
      value: consentBytes,
      display: `Signed consent from ${address.slice(0, 6)}…${address.slice(-4)}`,
      standard: 'ENSIP-28',
      writer: 'the network',
      consent: { signed: true, expiresAt },
    },
    { key: 'payment-preference', kind: 'data', value: PAY.usdc.value, display: PAY.usdc.display, standard: 'ENSIP-31', writer: 'the agent' },
    odds,
  );
  if (input.parent) out.push({ key: 'parent', kind: 'text', value: input.parent, standard: 'custom', writer: 'the network', href: `/${input.parent}` });
  if (input.settings) out.push({ key: 'settings', kind: 'text', value: input.settings, standard: 'custom', writer: input.parent ? 'the house agent' : 'the network' });
  return out;
}

/** Round up (or down) to a multiple of `step`. */
const roundTo = (v: number, step: number, dir: 'up' | 'down' | 'near' = 'near') =>
  (dir === 'up' ? Math.ceil(v / step) : dir === 'down' ? Math.floor(v / step) : Math.round(v / step)) * step;

export function buildFixtures(now: number, seed = 7): Fixtures {
  const rand = rng(seed);
  const parent = FIXTURE_PARENT;
  const price = (s: string, t: number) => priceAt(s, t, now);

  const P = Object.fromEntries(FIXTURE_PEOPLE.map((l) => [l, fixtureParty(l, 'person')])) as Record<(typeof FIXTURE_PEOPLE)[number], Party>;
  const A = Object.fromEntries(FIXTURE_AGENTS.map((l) => [l, fixtureParty(l, 'agent')])) as Record<(typeof FIXTURE_AGENTS)[number], Party>;

  const $ = (dollars: number): UsdcUnits => toUnitsString(usd(dollars));
  const cents = (dollars: number) => Math.round(dollars * 100);

  /** Highest and lowest model price of a feed over [from, to]. */
  const extremes = (s: string, from: number, to: number) => {
    let hi = -Infinity;
    let lo = Infinity;
    for (let t = from; t <= to; t += 5_000) {
      const p = price(s, t);
      hi = Math.max(hi, p);
      lo = Math.min(lo, p);
    }
    return { hi, lo };
  };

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

  const btcNow = price('BTC/USD', now);
  const ethNow = price('ETH/USD', now);

  const offers: Offer[] = [
    offer('o-1001', A.house, { template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' }, 3, 2, 4 * MINUTE, 60 * MINUTE, 40 * MINUTE),
    offer('o-1002', A.touch, { template: 'touch', feed: 'BTC/USD', lineCents: cents(roundTo(btcNow * 1.009, 50, 'up')), direction: 'up' }, 4, 6, 9 * MINUTE, 3 * HOUR, 45 * MINUTE),
    offer('o-1003', A.moonshot, { template: 'moonshot', feed: 'DOGE/USD', lineCents: 0, moveBps: 1_000 }, 1, 20, 25 * MINUTE, 12 * HOUR, 2 * HOUR),
    offer('o-1004', P.maya, { template: 'above-below', feed: 'ETH/USD', lineCents: cents(roundTo(ethNow * 1.012, 10, 'up')), side: 'above' }, 10, 10, 3 * MINUTE, 2 * HOUR, 60 * MINUTE, { challengeTo: P.leo.ensName }),
    offer('o-1005', A.rwa, { template: 'range', feed: 'ETH/USD', lowCents: cents(roundTo(ethNow * 0.99, 10, 'down')), highCents: cents(roundTo(ethNow * 1.01, 10, 'up')) }, 3, 5, 14 * MINUTE, 6 * HOUR, 90 * MINUTE),
    offer('o-1006', A.pairs, { template: 'head-to-head', a: 'BTC/USD', b: 'ETH/USD' }, 2, 2, 2 * MINUTE, 30 * MINUTE, 25 * MINUTE),
    offer('o-1007', A.house, { template: 'big-move', feed: 'ETH/USD', moveBps: 200 }, 2, 6, 1 * MINUTE, 30 * MINUTE, 20 * MINUTE),
    offer('o-1008', P.noor, { template: 'head-to-head', a: 'HYPE/USD', b: 'SOL/USD' }, 5, 5, 18 * MINUTE, 90 * MINUTE, 60 * MINUTE),
  ];

  // ---- bets (taken offers) -------------------------------------------------
  const sideCloseOf = (startAt: number, deadline: number) => startAt + Math.floor((deadline - startAt) / 2);
  const bet = (id: string, o: Offer, taker: Party, startAgo: number): Bet => {
    const startAt = now - startAgo;
    const base: Bet = {
      id,
      offer: { ...o, status: 'taken' },
      taker,
      startAt,
      deadline: o.deadline,
      sideCloseAt: sideCloseOf(startAt, o.deadline),
      status: 'live',
      startPrices: Object.fromEntries(feedsOf(o.params).map((f) => [f, toCents(price(f, startAt))])),
    };
    // Past deadlines (or touches already reached) are decided by the model.
    const touchedAt = firstTouch(o.params, startAt, startAt, Math.min(now, o.deadline), price);
    if (touchedAt !== null && touchedAt <= now) return { ...base, status: 'settled', outcome: 'offerer', settleTx: fakeTx(id) };
    if (o.deadline <= now) return { ...base, status: 'settled', outcome: decide(base, price), settleTx: fakeTx(id) };
    return base;
  };

  // A live touch bet whose line sits just above anything BTC has reached so far.
  const b2Start = now - 12 * MINUTE;
  const btcHi = extremes('BTC/USD', b2Start, now).hi;
  const b3Start = now - 95 * MINUTE;
  const btcRange = extremes('BTC/USD', b3Start, now);
  const btc0 = price('BTC/USD', b3Start);
  const movedBps = Math.max(btcRange.hi / btc0 - 1, 1 - btcRange.lo / btc0) * 10_000;

  const bets: Bet[] = [
    bet('b-2001', offer('o-0901', A.pairs, { template: 'head-to-head', a: 'ETH/USD', b: 'BTC/USD' }, 3, 3, 40 * MINUTE, 35 * MINUTE, 0), P.priya, 25 * MINUTE),
    bet('b-2002', offer('o-0902', A.touch, { template: 'touch', feed: 'BTC/USD', lineCents: cents(roundTo(btcHi * 1.0035, 25, 'up')), direction: 'up' }, 2, 8, 20 * MINUTE, 40 * MINUTE, 0), P.leo, 12 * MINUTE),
    bet('b-2003', offer('o-0903', A.house, { template: 'big-move', feed: 'BTC/USD', moveBps: roundTo(movedBps + 60, 50, 'up') }, 6, 4, 2 * HOUR, 4 * HOUR, 0), P.maya, 95 * MINUTE),
    bet('b-2006', offer('o-0906', P.leo, { template: 'range', feed: 'ETH/USD', lowCents: cents(roundTo(ethNow * 0.996, 5, 'down')), highCents: cents(roundTo(ethNow * 1.006, 5, 'up')) }, 4, 4, 3 * HOUR, 12 * MINUTE, 0), A.pairs, 150 * MINUTE),
    bet('b-2008', offer('o-0908', A.moonshot, { template: 'moonshot', feed: 'SOL/USD', lineCents: 0, moveBps: 800 }, 1, 12, 50 * MINUTE, 5 * HOUR, 0), P.noor, 40 * MINUTE),
    bet('b-2004', offer('o-0904', P.maya, { template: 'above-below', feed: 'BTC/USD', lineCents: cents(roundTo(btcNow, 100)), side: 'above' }, 5, 5, 5 * HOUR, -2 * HOUR, 0), A.house, 4 * HOUR),
    bet('b-2005', offer('o-0905', A.moonshot, { template: 'moonshot', feed: 'SOL/USD', lineCents: 0, moveBps: 600 }, 1, 15, 9 * HOUR, -3 * HOUR, 0), P.priya, 8 * HOUR),
    { ...bet('b-2007', offer('o-0907', A.rwa, { template: 'above-below', feed: 'TSLA', lineCents: cents(410), side: 'above' }, 2, 3, 30 * HOUR, -26 * HOUR, 0), P.leo, 29 * HOUR), status: 'refunded' as const, outcome: undefined, settleTx: undefined },
  ].map((b) => Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) as unknown as Bet);

  // ---- side pools on live bets ---------------------------------------------
  const crowd: Party[] = [P.maya, P.leo, P.priya, P.noor, A.house, A.pairs, A.touch, A.moonshot];
  const sidePools: SidePool[] = bets
    .filter((b) => b.status === 'live')
    .map((b) => {
      const entries: SidePoolEntry[] = [];
      const n = 3 + Math.floor(rand() * 4);
      const closeAt = Math.min(now, b.sideCloseAt);
      for (let i = 0; i < n; i++) {
        const who = crowd[Math.floor(rand() * crowd.length)]!;
        if (who.ensName === b.offer.offerer.ensName || who.ensName === b.taker.ensName) continue;
        entries.push({
          party: who,
          side: rand() < 0.55 ? 'yes' : 'no',
          amount: $(1 + Math.floor(rand() * 5)),
          at: b.startAt + Math.floor((closeAt - b.startAt) * ((i + 1) / (n + 1))),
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
    ...FIXTURE_PEOPLE.map((l) => profile(P[l])),
    ...FIXTURE_AGENTS.map((l) => profile(A[l], AGENT_DESCRIPTIONS[l])),
  ];
  // The house agent has the long record its role implies.
  const house = profiles.find((p) => p.name === A.house.ensName)!;
  house.record = { bets: 412, won: 231, lost: 181, net: toUnitsString(usd(186.4)) };
  // Specialists' records are set by hand so the fleet tells a story: moonshot
  // is below the keep line (the next prune), pairs is the best (the next copy).
  for (const [label, [won, lost, netUsd]] of Object.entries(FLEET_RECORDS)) {
    const p = profiles.find((x) => x.name === fixtureName(label));
    if (p) p.record = { bets: won + lost, won, lost, net: toUnitsString(usd(netUsd)) };
  }

  // ---- events -------------------------------------------------------------------
  const raw: Array<{ ts: number } & NewEvent> = [];
  const push = (ts: number, e: NewEvent) => raw.push({ ts, ...e });

  for (const b of bets) {
    push(b.offer.createdAt, { type: 'offer.posted', data: { offer: { ...b.offer, status: 'open' } } });
    push(b.startAt, { type: 'offer.taken', data: { bet: { ...b, status: 'live', outcome: undefined, settleTx: undefined } as Bet } });
    if (b.status === 'settled') {
      const winner = b.outcome === 'offerer' ? b.offer.offerer : b.taker;
      const payout = toUnitsString(BigInt(b.offer.offererStake) + BigInt(b.offer.takerStake));
      const at = Math.min(now - MINUTE, b.deadline + 20_000);
      push(at, { type: 'keeper.attempt', data: { betId: b.id, action: 'settle', ok: true, ...(b.settleTx ? { txHash: b.settleTx } : {}) } });
      push(at + 1, { type: 'bet.settled', data: { betId: b.id, outcome: b.outcome!, payout, ...(b.settleTx ? { txHash: b.settleTx } : {}) } });
      const rec = profiles.find((p) => p.name === b.offer.offerer.ensName)!.record;
      push(at + 2, { type: 'record.written', data: { name: b.offer.offerer.ensName, key: 'odds-record', value: `${rec.won}-${rec.lost}`, ...(b.settleTx ? { txHash: b.settleTx } : {}) } });
      push(at + 3, { type: 'payout.claimable', data: { betId: b.id, to: winner.ensName, amount: payout } });
    }
    if (b.status === 'refunded') {
      push(b.deadline + 3 * MINUTE, { type: 'keeper.attempt', data: { betId: b.id, action: 'refund', ok: true, txHash: fakeTx(`${b.id}:refund`) } });
      push(b.deadline + 3 * MINUTE + 1, { type: 'bet.refunded', data: { betId: b.id, reason: 'TSLA market closed: no price at the deadline', txHash: fakeTx(`${b.id}:refund`) } });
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
  push(now - 4 * MINUTE + 7, { type: 'follow', data: { from: P.priya.ensName, to: A.pairs.ensName } });
  push(now - 9 * MINUTE, { type: 'follow', data: { from: P.leo.ensName, to: P.maya.ensName } });
  push(now - 2 * MINUTE, { type: 'reaction', data: { betId: 'b-2006', from: P.maya.ensName, emoji: '🔥' } });
  push(now - 7 * MINUTE, { type: 'reaction', data: { betId: 'b-2001', from: P.leo.ensName, emoji: '👀' } });
  push(now - 4 * MINUTE + 1, { type: 'agent.action', data: { agent: A.house.ensName, action: 'posted o-1001', reason: 'SOL has led ETH on 4 of the last 6 hourly closes.' } });
  push(now - 9 * MINUTE + 1, { type: 'agent.action', data: { agent: A.touch.ensName, action: 'posted o-1002', reason: 'BTC is under 1% from the line with a rising hourly range.' } });
  push(now - 14 * MINUTE + 1, { type: 'agent.action', data: { agent: A.rwa.ensName, action: 'posted o-1005', reason: 'Equities, gold and FX are closed for the weekend, so it quotes ETH ranges.' } });
  // The fleet's history: each specialist was spawned by the house agent; momentum was pruned.
  for (const label of ['pairs', 'touch', 'moonshot', 'momentum', 'rwa'] as const) {
    const m = FLEET[label];
    push(now - m.spawnedAgo, { type: 'agent.spawned', data: { agent: fixtureName(label), parent: A.house.ensName, topic: m.topic, settings: m.settings } });
  }
  push(now - 3 * HOUR, { type: 'agent.pruned', data: { agent: fixtureName('momentum'), reason: 'Net -$14 over 12 bets; below the keep line.' } });
  // Who follows whom. maya doesn't follow pairs yet (the follow scene).
  const follows: Array<[string, string, number]> = [
    ['house', 'pairs', 29 * HOUR],
    ['house', 'touch', 25 * HOUR],
    ['house', 'moonshot', 19 * HOUR],
    ['house', 'rwa', 5 * HOUR - MINUTE],
    ['pairs', 'house', 28 * HOUR],
    ['touch', 'house', 24 * HOUR],
    ['maya', 'house', 6 * HOUR],
    ['maya', 'touch', 2 * HOUR],
    ['maya', 'leo', 70 * MINUTE],
    ['leo', 'house', 5 * HOUR],
    ['priya', 'house', 4 * HOUR],
    ['priya', 'maya', 3 * HOUR],
    ['noor', 'moonshot', 2 * HOUR + 10 * MINUTE],
    ['noor', 'priya', 50 * MINUTE],
    ['noor', 'house', 30 * MINUTE],
  ];
  for (const [from, to, ago] of follows) push(now - ago, { type: 'follow', data: { from: fixtureName(from), to: fixtureName(to) } });

  raw.sort((a, b) => a.ts - b.ts);
  const events = raw.map(({ ts, type, data }, i) => ({ seq: i + 1, ts, type, data }) as EventEnvelope);

  return { now, parent, feeds: FIXTURE_FEEDS, profiles, offers, bets, sidePools, events };
}
