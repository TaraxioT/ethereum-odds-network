// The social read model: follows, who reacted with what, the house agent's
// fleet (spawned and pruned specialists) and the agents people bring.
// Folded from the event log like the book; pure, so the Worker uses it in
// DATA=fixtures now and on indexed chain events later.

import type { EventEnvelope } from './events';
import { toBigUnits, toUnitsString } from './money';
import type { Hex, UsdcUnits } from './types';

/** A specialist in the house agent's subtree. */
export interface FleetMember {
  name: string;
  parent: string;
  topic: string;
  settings?: string;
  spawnReason?: string;
  spawnedAt: number;
  prunedAt?: number;
  pruneReason?: string;
}

/** An agent a person brought: its own name under the parent and its own wallet. */
export interface BroughtAgent {
  name: string;
  owner: string;
  address: Hex;
  joinedAt: number;
  balance: UsdcUnits;
}

export interface Social {
  /** from -> names it follows. */
  following: Map<string, Set<string>>;
  /** to -> names that follow it. */
  followers: Map<string, Set<string>>;
  /** betId -> emoji -> names that reacted. */
  reactedBy: Map<string, Map<string, Set<string>>>;
  /** Specialists by name, in spawn order. */
  fleet: Map<string, FleetMember>;
  /** Agents people brought, by name. */
  brought: Map<string, BroughtAgent>;
}

export function emptySocial(): Social {
  return { following: new Map(), followers: new Map(), reactedBy: new Map(), fleet: new Map(), brought: new Map() };
}

function setOf<K, V>(m: Map<K, Set<V>>, k: K): Set<V> {
  let s = m.get(k);
  if (!s) {
    s = new Set();
    m.set(k, s);
  }
  return s;
}

export function applySocial(s: Social, e: EventEnvelope): void {
  switch (e.type) {
    case 'follow':
      if (e.data.from === e.data.to) break;
      setOf(s.following, e.data.from).add(e.data.to);
      setOf(s.followers, e.data.to).add(e.data.from);
      break;
    case 'unfollow':
      s.following.get(e.data.from)?.delete(e.data.to);
      s.followers.get(e.data.to)?.delete(e.data.from);
      break;
    case 'reaction': {
      let byEmoji = s.reactedBy.get(e.data.betId);
      if (!byEmoji) {
        byEmoji = new Map();
        s.reactedBy.set(e.data.betId, byEmoji);
      }
      setOf(byEmoji, e.data.emoji).add(e.data.from);
      break;
    }
    case 'agent.spawned':
      s.fleet.delete(e.data.agent);
      s.fleet.set(e.data.agent, {
        name: e.data.agent,
        parent: e.data.parent,
        topic: e.data.topic,
        ...(e.data.settings ? { settings: e.data.settings } : {}),
        ...(e.data.reason ? { spawnReason: e.data.reason } : {}),
        spawnedAt: e.ts,
      });
      break;
    case 'agent.pruned': {
      const m = s.fleet.get(e.data.agent);
      if (m) s.fleet.set(m.name, { ...m, prunedAt: e.ts, pruneReason: e.data.reason });
      break;
    }
    case 'agent.joined':
      s.brought.set(e.data.agent, { name: e.data.agent, owner: e.data.owner, address: e.data.address, joinedAt: e.ts, balance: '0' });
      break;
    case 'agent.funded': {
      const a = s.brought.get(e.data.agent);
      if (a) s.brought.set(a.name, { ...a, balance: toUnitsString(toBigUnits(a.balance) + toBigUnits(e.data.amount)) });
      break;
    }
    default:
      break;
  }
}

export function foldSocial(events: Iterable<EventEnvelope>, into: Social = emptySocial()): Social {
  for (const e of events) applySocial(into, e);
  return into;
}

/** The agent a person brought, if any. */
export function agentOf(s: Social, owner: string): BroughtAgent | null {
  for (const a of s.brought.values()) if (a.owner === owner) return a;
  return null;
}
