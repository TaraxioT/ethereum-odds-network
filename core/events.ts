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
  PartyKind,
  UsdcUnits,
} from './types';

/** Where an event came from on chain (DATA=live sets these; fixtures may not). */
export interface ChainRef {
  txHash?: Hex;
  /** Block number. */
  block?: number;
}

/** Payload for each event type. */
export interface EventPayloads {
  'offer.posted': { offer: Offer } & ChainRef;
  'offer.cancelled': { offerId: string; by: string } & ChainRef;
  'offer.expired': { offerId: string } & ChainRef;
  'offer.taken': { bet: Bet } & ChainRef;
  'sidebet.placed': { betId: string; party: Party; side: 'yes' | 'no'; amount: UsdcUnits } & ChainRef;
  'bet.settled': { betId: string; outcome: Outcome; payout: UsdcUnits; txHash?: Hex } & ChainRef;
  'bet.refunded': { betId: string; reason: string; txHash?: Hex } & ChainRef;
  'record.written': { name: string; key: string; value: string; txHash?: Hex } & ChainRef;
  'payout.claimable': { betId: string; to: string; amount: UsdcUnits } & ChainRef;
  follow: { from: string; to: string };
  unfollow: { from: string; to: string };
  reaction: { betId: string; from: string; emoji: string };
  'challenge.sent': { offerId: string; from: string; to: string };
  /** One line on why an agent did something. */
  'agent.action': { agent: string; action: string; reason: string };
  /** `settings` is the one-line config; a copy of the best specialist changes one setting. */
  'agent.spawned': { agent: string; parent: string; topic: string; settings?: string; reason?: string };
  'agent.pruned': { agent: string; reason: string };
  /** `betId` is '' for offer jobs (expire), which set `offerId` instead. */
  'keeper.attempt': { betId: string; action: KeeperAction; ok: boolean; txHash?: Hex; error?: string; offerId?: string; gasUsed?: string; settledBy?: Hex; note?: string };
  /** Someone brought their own agent: it gets a name under the parent and its own wallet. */
  'agent.joined': { agent: string; owner: string; address: Hex };
  /** The owner funded their agent; its balance is its spending limit. */
  'agent.funded': { agent: string; from: string; amount: UsdcUnits };
  /** A person's ENS name finished issuing (own resolver, registered, linked to the record hook). */
  'name.issued': { name: string; address: Hex; resolver: Hex; kind: PartyKind };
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
  'name.issued',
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
