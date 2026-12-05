// The append-only event log schema. Every event has a global sequence number
// assigned by the EventLog Durable Object; the log doubles as the audit trail.

import type {
  Bet,
  Hex,
  KeeperAction,
  Millis,
  Offer,
  Outcome,
  Party,
  UsdcUnits,
} from './types';

/** Payload for each event type. */
export interface EventPayloads {
  'offer.posted': { offer: Offer };
  'offer.cancelled': { offerId: string; by: string };
  'offer.expired': { offerId: string };
  'offer.taken': { bet: Bet };
  'sidebet.placed': { betId: string; party: Party; side: 'yes' | 'no'; amount: UsdcUnits };
  'bet.settled': { betId: string; outcome: Outcome; payout: UsdcUnits; txHash?: Hex };
  'bet.refunded': { betId: string; reason: string; txHash?: Hex };
  'record.written': { name: string; key: string; value: string; txHash?: Hex };
  'payout.claimable': { betId: string; to: string; amount: UsdcUnits };
  follow: { from: string; to: string };
  unfollow: { from: string; to: string };
  reaction: { betId: string; from: string; emoji: string };
  'challenge.sent': { offerId: string; from: string; to: string };
  /** One line on why an agent did something. */
  'agent.action': { agent: string; action: string; reason: string };
  /** `settings` is the one-line config; a copy of the best specialist changes one setting. */
  'agent.spawned': { agent: string; parent: string; topic: string; settings?: string; reason?: string };
  'agent.pruned': { agent: string; reason: string };
  'keeper.attempt': { betId: string; action: KeeperAction; ok: boolean; txHash?: Hex; error?: string };
  /** Someone brought their own agent: it gets a name under the parent and its own wallet. */
  'agent.joined': { agent: string; owner: string; address: Hex };
  /** The owner funded their agent; its balance is its spending limit. */
  'agent.funded': { agent: string; from: string; amount: UsdcUnits };
}

export type EventType = keyof EventPayloads;

export const EVENT_TYPES = [
  'offer.posted',
  'offer.cancelled',
  'offer.expired',
  'offer.taken',
  'sidebet.placed',
  'bet.settled',
  'bet.refunded',
  'record.written',
  'payout.claimable',
  'follow',
  'unfollow',
  'reaction',
  'challenge.sent',
  'agent.action',
  'agent.spawned',
  'agent.pruned',
  'keeper.attempt',
  'agent.joined',
  'agent.funded',
] as const satisfies readonly EventType[];

/** The envelope stored and broadcast for one event. */
export type EventEnvelope<T extends EventType = EventType> = {
  [K in T]: {
    /** Global, strictly increasing sequence number. */
    seq: number;
    /** When the event was appended (ms since epoch). */
    ts: Millis;
    type: K;
    data: EventPayloads[K];
  };
}[T];

/** An event before the log assigns `seq` and `ts`. */
export type NewEvent<T extends EventType = EventType> = {
  [K in T]: { type: K; data: EventPayloads[K] };
}[T];

export function isEventType(value: string): value is EventType {
  return (EVENT_TYPES as readonly string[]).includes(value);
}
