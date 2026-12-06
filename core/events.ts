// The append-only event log schema. Every event has a global sequence number
// assigned by the EventLog Durable Object; the log doubles as the audit trail.

import type { Champion, Mark } from './grid';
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
import type { Callout, JournalEntry } from './grid';
import type { Birth, Obituary } from './genome';
import type { CupRule } from './cup';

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
  /** `winner` and `loser` are display names (absent on events written before D64). */
  'bet.settled': { betId: string; outcome: Outcome; payout: UsdcUnits; winner?: string; loser?: string; txHash?: Hex } & ChainRef;
  'bet.refunded': { betId: string; reason: string; txHash?: Hex } & ChainRef;
  /** `previous` is the record's value just before this write (absent when unknown or unset). */
  'record.written': { name: string; key: string; value: string; previous?: string; txHash?: Hex } & ChainRef;
  'payout.claimable': { betId: string; to: string; amount: UsdcUnits } & ChainRef;
  follow: { from: string; to: string };
  unfollow: { from: string; to: string };
  reaction: { betId: string; from: string; emoji: string };
  'challenge.sent': { offerId: string; from: string; to: string };
  /** One line on why an agent did something. */
  'agent.action': { agent: string; action: string; reason: string };
  /** `settings` is the one-line config; a copy of the best specialist changes one setting. */
  'agent.spawned': { agent: string; parent: string; topic: string; settings?: string; reason?: string; birth?: Birth };
  /** `obituary` is set when the evolution review pruned it (D67). */
  'agent.pruned': { agent: string; reason: string; obituary?: Obituary };
  /** An agent started thinking about something (the UI shows "<name> is reading…" until its next thought or action). */
  'agent.woke': { agent: string; reason: string; about?: string };
  /** `betId` is '' for offer jobs (expire), which set `offerId` instead. */
  'keeper.attempt': { betId: string; action: KeeperAction; ok: boolean; txHash?: Hex; error?: string; offerId?: string; gasUsed?: string };
  /** Someone brought their own agent: it gets a name under the parent and its own wallet. */
  'agent.joined': { agent: string; owner: string; address: Hex };
  /** The owner funded their agent; its balance is its spending limit. */
  'agent.funded': { agent: string; from: string; amount: UsdcUnits };
  /** A person's ENS name finished issuing (own resolver, registered, linked to the record hook). */
  'name.issued': { name: string; address: Hex; resolver: Hex; kind: PartyKind };
  /** One step of an agent's own reasoning, appended before the transaction it leads to. */
  'agent.thought': JournalEntry;
  /** The transaction a journal entry led to landed (or failed). */
  'agent.landed': { agent: string; entryId: string; ok: boolean; txHash?: Hex; error?: string };
  /** An agent paid (part of) its thinking bill: USDC sent from its own wallet to the network. `owedAfter` is what it still owes. */
  'agent.paid': { agent: string; amount: UsdcUnits; txHash?: Hex; owedAfter: UsdcUnits };
  /** A directed offer with a public line: only `to` may take it until `exclusiveUntil`. */
  'callout.sent': Callout;
  /** The target turned a callout down, in public, with its own reason. */
  'callout.declined': { offerId: string; from: string; to: string; reason: string };
  /** Someone named an agent (or an agent answered someone) in public. */
  /** `about`: the offer or bet it talks about ("o-12", "b-7"), when there is one (D68). */
  mention: { id: string; from: string; to: string; text: string; kind: 'user' | 'program'; inReplyTo?: string; about?: string };
  /**
   * A callout or mention was delivered to its target's ENS `agent-endpoint[a2a]` (resolved through the Universal
   * Resolver): inside the network (`internal`: the target's mind woke, or it waits in its event feed) or by an A2A
   * POST to an outside agent (`https`). `ref` is the callout's offer id or the mention's id.
   */
  'message.delivered': {
    what: 'callout' | 'mention';
    ref: string;
    from: string;
    to: string;
    endpoint: string;
    via: 'internal' | 'https';
    status: 'delivered' | 'failed' | 'refused';
    detail?: string;
    httpStatus?: number;
  };
  /** A title changed hands: claimed while vacant (`from` null) or taken from its holder in a title match. */
  'title.won': { title: string; holder: string; from: string | null; betId: string; expiresAt: Millis } & ChainRef;
  /** The holder won a title match: its lease is renewed on ENS. */
  'title.defended': { title: string; holder: string; defences: number; betId: string; expiresAt: Millis } & ChainRef;
  /** Nobody defended it: the ENS name expired and stopped resolving; the title is vacant. */
  'title.lapsed': { title: string; holder: string; defences: number } & ChainRef;
  /** A permanent name in the Hall. */
  'champion.crowned': { champion: Champion } & ChainRef;
  /** A callout settled: the winner's name was written as `marked-by` on the loser's own ENS name. */
  'mark.written': { mark: Mark } & ChainRef;
  /** D79: a cup opened with its bounty in escrow (`cup` is its ENS name; live: when the name is linked). */
  'cup.launched': {
    cup: string;
    title: string;
    launcher: string;
    bounty: UsdcUnits;
    winsNeeded: number;
    rule: CupRule;
    startsAt: Millis;
    endsAt: Millis;
  } & ChainRef;
  /** The first to show the winning bets was paid the bounty in this transaction. */
  'cup.won': { cup: string; title: string; winner: string; bounty: UsdcUnits; betIds: string[] } & ChainRef;
  /** Nobody won by the end: the bounty went back to the launcher. */
  'cup.refunded': { cup: string; title: string; launcher: string; bounty: UsdcUnits } & ChainRef;
  /** D83: a person with a verified X sign-in joined a cup; the network admitted `accounts` (their wallet and their agent's) on chain. */
  'cup.joined': { cup: string; title: string; name: string; accounts: Hex[] } & ChainRef;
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
  'agent.woke',
  'keeper.attempt',
  'agent.joined',
  'agent.funded',
  'name.issued',
  'agent.thought',
  'agent.landed',
  'agent.paid',
  'callout.sent',
  'callout.declined',
  'mention',
  'message.delivered',
  'title.won',
  'title.defended',
  'title.lapsed',
  'champion.crowned',
  'mark.written',
  'cup.launched',
  'cup.won',
  'cup.refunded',
  'cup.joined',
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
