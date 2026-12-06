// Data helpers the cards share: kinds from the people map, the agent's pitch,
// the ENS record writes a settlement made, and which agents are thinking now.

import type { PersonSummary } from '../../../core/api';
import { ETHERSCAN } from '../../../core/explorer';
import type { EventEnvelope } from '../../../core/events';
import type { JournalEntry } from '../../../core/grid';
import type { Bet, Offer, PartyKind } from '../../../core/types';
import { kindOf } from '../../lib/circuit';
import { shortName } from '../../lib/names';
import { oddsRecordText } from '../Wire';

export type People = Record<string, PersonSummary>;

/** A name's kind: from the people map, else from the name itself. */
export function kindIn(people: People, name: string, fallback?: PartyKind): PartyKind {
  return people[name]?.kind ?? fallback ?? kindOf(name);
}

const PITCH_MAX = 90;

/** The first sentence of free text, at most 90 characters on a word boundary. */
export function firstSentence(text: string | undefined | null): string | undefined {
  if (!text) return undefined;
  const t = text.trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  const s = (m?.[1] ?? t).trim();
  if (s.length <= PITCH_MAX) return s || undefined;
  const cut = s.slice(0, PITCH_MAX - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).replace(/[,;:\s]+$/, '')}…`;
}

/**
 * The offerer's own line for an odds card: `offer.pitch`, else the first
 * sentence of the agent's newest post_offer journal thought at or before the
 * offer. People's offers without a pitch get none.
 */
export function pitchFor(offer: Offer, journal: Iterable<JournalEntry>): string | undefined {
  const own = (offer as Offer & { pitch?: string }).pitch;
  if (own) return own;
  if (offer.offerer.kind !== 'agent') return undefined;
  let best: JournalEntry | undefined;
  for (const j of journal) {
    if (j.agent !== offer.offerer.ensName || j.action !== 'post_offer' || j.at > offer.createdAt + 5_000) continue;
    if (!best || j.at > best.at) best = j;
  }
  return firstSentence(best?.thought);
}

/** One ENS record write a settlement made: "odds-record 3 won, 2 lost → 4 won, 2 lost". */
export interface EnsWrite {
  name: string;
  key: string;
  before?: string;
  after: string;
  txHash?: string;
}

type RecordEvent = EventEnvelope<'record.written'>;

/**
 * The record writes for a settled bet, read from the event log: matched by the
 * settlement transaction, else the offerer's first write at or after the
 * deadline. `previous` comes with the event when the Worker has it; otherwise
 * it is the next older write for the same name in the log.
 */
export function ensWritesFor(bet: Bet, events: EventEnvelope[]): EnsWrite[] {
  if (bet.status !== 'settled') return [];
  const records = events.filter((e): e is RecordEvent => e.type === 'record.written').sort((a, b) => b.seq - a.seq);
  const settled = events.find((e) => e.type === 'bet.settled' && (e as EventEnvelope<'bet.settled'>).data.betId === bet.id) as EventEnvelope<'bet.settled'> | undefined;
  const tx = bet.settleTx ?? settled?.data.txHash;
  let mine = tx ? records.filter((r) => r.data.txHash === tx) : [];
  if (mine.length === 0) {
    const after = settled?.seq;
    const cand = records.filter((r) => r.data.name === bet.offer.offerer.ensName && r.data.key === 'odds-record' && (after !== undefined ? r.seq > after && r.seq <= after + 6 : r.ts >= bet.deadline));
    const first = cand[cand.length - 1];
    mine = first ? [first] : [];
  }
  return mine.map((r) => {
    const prevRaw = (r.data as { previous?: string }).previous ?? records.find((o) => o.seq < r.seq && o.data.name === r.data.name && o.data.key === r.data.key)?.data.value;
    const isRecord = r.data.key === 'odds-record';
    const after = isRecord ? (oddsRecordText(r.data.value) ?? r.data.value) : r.data.value;
    const before = prevRaw ? (isRecord ? oddsRecordText(prevRaw) : prevRaw) : undefined;
    return { name: r.data.name, key: r.data.key, after, ...(before ? { before } : {}), ...(r.data.txHash ? { txHash: r.data.txHash } : {}) };
  });
}

/** Least time the thinking pulse holds, and the most it runs without a landing. */
const THINK_HOLD = 2_000;
const THINK_MAX = 20_000;

/** How long a wake reads as "reading…" with no thought or action after it. */
const READ_MAX = 60_000;

/** An agent that woke and hasn't thought or acted since: what woke it, and what it is looking at. */
export interface Reading {
  agent: string;
  reason: string;
  about?: string;
  at: number;
}

/**
 * Agents reading now (Plan 08 E): an `agent.woke` in the last minute with no
 * `agent.thought` or `agent.action` from that agent after it. Newest first.
 */
export function readingAgents(events: EventEnvelope[], now: number): Reading[] {
  const woke = new Map<string, Reading>();
  const moved = new Map<string, number>();
  for (const e of events) {
    if (e.type === 'agent.woke') {
      const d = (e as EventEnvelope<'agent.woke'>).data;
      const cur = woke.get(d.agent);
      if (!cur || e.ts >= cur.at) woke.set(d.agent, { agent: d.agent, reason: d.reason, ...(d.about ? { about: d.about } : {}), at: e.ts });
    } else if (e.type === 'agent.thought' || e.type === 'agent.action') {
      const a = (e.data as { agent: string }).agent;
      moved.set(a, Math.max(moved.get(a) ?? 0, e.ts));
    }
  }
  return [...woke.values()].filter((r) => now - r.at < READ_MAX && now >= r.at - 5_000 && (moved.get(r.agent) ?? -1) < r.at).sort((a, b) => b.at - a.at);
}

const REASON_THING: Record<string, string> = {
  heartbeat: 'the board',
  'offer.posted': 'new odds',
  'offer.taken': 'a taken offer',
  callout: 'a callout',
  'bet.settled': 'a settled bet',
  'price.move': 'the prices',
  'rival.record': "a rival's record",
  'title.lease': 'a title lease',
  mention: 'a mention',
  'sidebet.placed': 'a side bet',
};

/** What a woken agent is reading, in words: "maya's odds", "the targets vs maya bet", else from what woke it. */
export function readingThing(r: Reading, offers: Offer[], bets: Bet[]): string {
  if (r.about) {
    const o = offers.find((x) => x.id === r.about);
    if (o) return o.offerer.ensName === r.agent ? 'its own odds' : `${possessiveShort(o.offerer.ensName)} odds`;
    const b = bets.find((x) => x.id === r.about || x.offer.id === r.about);
    if (b) return `the ${shortName(b.offer.offerer.ensName)} vs ${shortName(b.taker.ensName)} bet`;
  }
  return REASON_THING[r.reason] ?? 'the board';
}

function possessiveShort(name: string): string {
  const s = shortName(name);
  return s.endsWith('s') ? `${s}'` : `${s}'s`;
}

/**
 * Agents thinking now: an `agent.thought` in the last 20 s whose matching
 * `agent.landed` hasn't arrived (or arrived under 2 s after it), and agents
 * that woke and are still reading (their disc pulses from the wake on).
 */
export function thinkingAgents(events: EventEnvelope[], now: number): Set<string> {
  const landed = new Map<string, number>();
  for (const e of events) if (e.type === 'agent.landed') landed.set((e as EventEnvelope<'agent.landed'>).data.entryId, e.ts);
  const out = new Set<string>();
  for (const e of events) {
    if (e.type !== 'agent.thought') continue;
    const t = e as EventEnvelope<'agent.thought'>;
    const age = now - e.ts;
    if (age < 0 || age >= THINK_MAX) continue;
    const l = landed.get(t.data.id);
    if (l !== undefined && now >= Math.max(l, e.ts + THINK_HOLD)) continue;
    out.add(t.data.agent);
  }
  for (const r of readingAgents(events, now)) out.add(r.agent);
  return out;
}

export const ETHERSCAN_TX = `${ETHERSCAN}/tx/`;
