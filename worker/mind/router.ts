// What wakes a mind: the event log hands every new event of these types to the
// minds of the live agents, and each mind decides whether it concerns it (its
// offer taken, a callout or mention aimed at it, one of its bets settled, a
// rival's record written). Called from EventLog.broadcast, off the hot path.

import type { EventEnvelope, EventType } from '../../core/events';
import { mindsOn } from './body';
import { stateName } from '../../core/chain';

/** The Agents object's name (worker/durable/agents.ts AGENTS_NAME; not imported, to keep the event log free of that module). */
const AGENTS_NAME = stateName('agents');

export const ROUTED: ReadonlySet<EventType> = new Set<EventType>([
  'offer.posted',
  'offer.taken',
  'bet.settled',
  'bet.refunded',
  'record.written',
  'callout.sent',
  'callout.declined',
  'mention',
]);

let roster: { at: number; names: string[] } | null = null;

async function readyMinds(env: Env): Promise<string[]> {
  if (roster && Date.now() - roster.at < 60_000) return roster.names;
  const all = await env.AGENTS.getByName(AGENTS_NAME).mindRoster();
  roster = { at: Date.now(), names: all.filter((a) => a.ready).map((a) => a.name) };
  return roster.names;
}

/** Hand one event to every live agent's mind. Never throws. */
export async function routeToMinds(env: Env, e: EventEnvelope): Promise<void> {
  if (!ROUTED.has(e.type) || !mindsOn(env)) return;
  try {
    const names = await readyMinds(env);
    // A callout or mention goes only to its target; everything else to every mind.
    const to = e.type === 'mention' || e.type === 'callout.sent' ? [(e.data as { to: string }).to] : e.type === 'callout.declined' ? [(e.data as { from: string }).from] : names;
    await Promise.allSettled(to.filter((n) => names.includes(n)).map((n) => env.MINDS.getByName(n).notice(e)));
  } catch (err) {
    console.error(JSON.stringify({ msg: 'mind router failed', type: e.type, error: String(err).slice(0, 200) }));
  }
}

/** Forget the cached roster (a child was just spawned or retired). */
export function forgetRoster(): void {
  roster = null;
}
