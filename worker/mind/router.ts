// What wakes a mind (D73: the house only makes markets, so minds stay quiet). The event log hands each new event
// of these types to the minds it concerns, and each mind checks again that it does:
//
//   offer.taken          the offerer and the taker only (its own offers and bets)
//   bet.settled/refunded every mind; each one looks the bet up in its own ledger and ignores bets it is not in
//   offer.posted         a challenge (challengeTo) only to its target; open odds only when a person (or a person's
//                        own agent) posted them, to the minds whose job or family covers the question
//   callout.sent         only to its target
//
// No rivals, no watchers, no replies to every offer, no agent-to-agent callouts. Called from EventLog.broadcast,
// off the hot path. D67/D75: every take involving one of our agents is priced into the edge ledger, and every
// settlement into the results ledger (net from people), whether minds are on or not.

import type { EventEnvelope, EventType } from '../../core/events';
import { mindsOn } from './body';
import { stateName } from '../../core/chain';
import { isHouseName } from '../agents/jobs';

/** The Agents object's name (worker/durable/agents.ts AGENTS_NAME; not imported, to keep the event log free of that module). */
const AGENTS_NAME = stateName('agents');

export const ROUTED: ReadonlySet<EventType> = new Set<EventType>(['offer.posted', 'offer.taken', 'bet.settled', 'bet.refunded', 'callout.sent']);

/**
 * The minds one event goes to (D73), from the ready minds' full names. Pure: tested in test/house.test.ts.
 * Open odds from a person go to every ready mind (each checks its own job); open odds from the house go nowhere.
 */
export function recipientsFor(e: EventEnvelope, ready: readonly string[]): string[] {
  const only = (names: string[]) => names.filter((n) => ready.includes(n));
  switch (e.type) {
    case 'offer.taken': {
      const b = (e as EventEnvelope<'offer.taken'>).data.bet;
      return only([...new Set([b.offer.offerer.ensName, b.taker.ensName])]);
    }
    case 'offer.posted': {
      const o = (e as EventEnvelope<'offer.posted'>).data.offer;
      if (o.challengeTo) return only([o.challengeTo]);
      return isHouseName(o.offerer.ensName) ? [] : [...ready];
    }
    case 'callout.sent':
      return only([(e as EventEnvelope<'callout.sent'>).data.to]);
    case 'bet.settled':
    case 'bet.refunded':
      return [...ready];
    default:
      return [];
  }
}

let roster: { at: number; names: string[] } | null = null;

async function readyMinds(env: Env): Promise<string[]> {
  if (roster && Date.now() - roster.at < 60_000) return roster.names;
  const all = await env.AGENTS.getByName(AGENTS_NAME).mindRoster();
  roster = { at: Date.now(), names: all.filter((a) => a.ready).map((a) => a.name) };
  return roster.names;
}

/** Hand one event to the minds it concerns. Never throws. */
export async function routeToMinds(env: Env, e: EventEnvelope): Promise<void> {
  if (env.DATA === 'live' && (e.type === 'offer.taken' || e.type === 'bet.settled')) {
    // The ledgers run whether or not minds are on: the Darwin score is about money, not thinking (D75).
    const agents = env.AGENTS.getByName(AGENTS_NAME);
    const note = e.type === 'offer.taken' ? agents.noteTaken((e as EventEnvelope<'offer.taken'>).data.bet) : agents.noteSettled(e.data.betId, (e as EventEnvelope<'bet.settled'>).data.outcome);
    await note.catch((err: unknown) => console.error(JSON.stringify({ msg: 'agents ledger failed', type: e.type, error: String(err).slice(0, 200) })));
  }
  if (!ROUTED.has(e.type) || !mindsOn(env)) return;
  try {
    const to = recipientsFor(e, await readyMinds(env));
    await Promise.allSettled(to.map((n) => env.MINDS.getByName(n).notice(e)));
  } catch (err) {
    console.error(JSON.stringify({ msg: 'mind router failed', type: e.type, error: String(err).slice(0, 200) }));
  }
}

/** Forget the cached roster (a child was just spawned or retired). */
export function forgetRoster(): void {
  roster = null;
}
