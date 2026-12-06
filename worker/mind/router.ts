// What wakes a mind: the event log hands every new event of these types to the
// minds of the live agents, and each mind decides whether it concerns it (its
// offer taken, a callout or mention aimed at it, one of its bets settled, a
// rival's record written, a person side-betting on its bet). Called from
// EventLog.broadcast, off the hot path.
//
// D68: a take also wakes one agent that is not in the bet (the offerer's rival,
// else the desk agent), so a bet gets an answer from the floor. D67: every take
// involving one of our agents is priced into the edge ledger (fitness).

import type { EventEnvelope, EventType } from '../../core/events';
import { mindsOn } from './body';
import { stateName, SEPOLIA } from '../../core/chain';

/** The Agents object's name (worker/durable/agents.ts AGENTS_NAME; not imported, to keep the event log free of that module). */
const AGENTS_NAME = stateName('agents');

export const ROUTED: ReadonlySet<EventType> = new Set<EventType>([
  'offer.posted',
  'offer.taken',
  'sidebet.placed',
  'bet.settled',
  'bet.refunded',
  'record.written',
  'callout.sent',
  'callout.declined',
  'mention',
]);

/** Who each starting specialist is rivals with (worker/mind/personas.ts). */
const RIVALS: Record<string, string> = {
  'versus.agent': 'targets.agent',
  'targets.agent': 'versus.agent',
  'long-shots.agent': 'versus.agent',
  'closing.agent': 'targets.agent',
};

const parentOf = (l: string): string | null => (l.includes('.') ? l.slice(l.indexOf('.') + 1) : null);

/**
 * The one agent outside a bet that watches its take: the offerer's rival (an agent born under a specialist takes its
 * specialist's rival), else the desk agent; never a party to the bet, and only a mind that is running. A person's
 * offer goes to the desk agent.
 */
export function watcherFor(offerer: string, parties: string[], ready: string[], parent = SEPOLIA.ensParent): string | null {
  const suffix = `.${parent}`;
  let rival: string | null = null;
  for (let l = offerer.endsWith(suffix) ? offerer.slice(0, -suffix.length) : null; l; l = parentOf(l)) {
    const r = RIVALS[l];
    if (r) {
      rival = `${r}${suffix}`;
      break;
    }
  }
  for (const c of [rival, `agent${suffix}`]) if (c && !parties.includes(c) && ready.includes(c)) return c;
  return null;
}

let roster: { at: number; names: string[] } | null = null;

async function readyMinds(env: Env): Promise<string[]> {
  if (roster && Date.now() - roster.at < 60_000) return roster.names;
  const all = await env.AGENTS.getByName(AGENTS_NAME).mindRoster();
  roster = { at: Date.now(), names: all.filter((a) => a.ready).map((a) => a.name) };
  return roster.names;
}

/** Hand one event to every live agent's mind. Never throws. */
export async function routeToMinds(env: Env, e: EventEnvelope): Promise<void> {
  if (e.type === 'offer.taken' && env.DATA === 'live') {
    // The edge ledger runs whether or not minds are on: fitness is about prices, not thinking.
    await env.AGENTS.getByName(AGENTS_NAME)
      .noteTaken(e.data.bet)
      .catch((err: unknown) => console.error(JSON.stringify({ msg: 'edge ledger failed', error: String(err).slice(0, 200) })));
  }
  if (!ROUTED.has(e.type) || !mindsOn(env)) return;
  try {
    const names = await readyMinds(env);
    // A callout or mention goes only to its target; everything else to every mind.
    const to = e.type === 'mention' || e.type === 'callout.sent' ? [(e.data as { to: string }).to] : e.type === 'callout.declined' ? [(e.data as { from: string }).from] : names;
    const sends = to.filter((n) => names.includes(n)).map((n) => env.MINDS.getByName(n).notice(e));
    if (e.type === 'offer.taken') {
      const b = (e as EventEnvelope<'offer.taken'>).data.bet;
      const w = watcherFor(b.offer.offerer.ensName, [b.offer.offerer.ensName, b.taker.ensName], names);
      if (w) sends.push(env.MINDS.getByName(w).watch(e));
    }
    await Promise.allSettled(sends);
  } catch (err) {
    console.error(JSON.stringify({ msg: 'mind router failed', type: e.type, error: String(err).slice(0, 200) }));
  }
}

/** Forget the cached roster (a child was just spawned or retired). */
export function forgetRoster(): void {
  roster = null;
}
