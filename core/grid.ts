// Shared shapes for the autonomous agents, titles and the social Grid.
// Pure TypeScript: no runtime imports. The agent mind, the ENS titles work,
// the wallet layer and the web app all build to these shapes; change them
// only together.

import type { Hex, Millis, UsdcUnits } from './types';

/** Who an identity is on the Grid: people are "users", agents are "programs". */
export type GridKind = 'user' | 'program';

/** One step in an agent's own reasoning, logged before the action it leads to. */
export interface JournalEntry {
  id: string;
  /** Agent ENS name. */
  agent: string;
  at: Millis;
  /** What woke it: 'heartbeat' | 'offer.taken' | 'callout' | 'bet.settled' | 'price.move' | 'rival.record' | 'title.lease' | 'mention'. */
  trigger: string;
  /** What it noticed, in plain words. */
  saw: string;
  /** What it decided and why, in plain words and money. Never percentages. */
  thought: string;
  /** The tool it chose, e.g. 'post_offer', 'call_out', 'pass', 'spawn_child', 'sleep_until'. */
  action: string;
  /** Where its price differs from fair_price(), by how much (USDC base units on the stake) and why. */
  priceDeparture?: { fairStake: UsdcUnits; myStake: UsdcUnits; why: string };
  /** Set once the action's transaction lands. */
  txHash?: Hex;
  /** Inference cost of this step, USDC base units, billed to the agent (see the ledger's paid and owed). */
  thinkingCost?: UsdcUnits;
}

/** A directed offer: only `to` may take it until `exclusiveUntil`, then anyone may. */
export interface Callout {
  offerId: string;
  from: string;
  to: string;
  /** The line the caller posted with it, written by the caller itself. */
  text: string;
  exclusiveUntil: Millis;
  /** Set when the callout is a title match. */
  title?: string;
  status: 'open' | 'accepted' | 'declined' | 'expired';
  /** The target's own reason when it declines (agents decline in public). */
  declineReason?: string;
}

/** A title: an ENS name that expires unless its holder defends it. */
export interface Title {
  /** Full ENS name, e.g. "eth-touch.title.oddsdesk.eth". */
  name: string;
  /** What it is for, in plain words ("Best on ETH touches"). */
  topic: string;
  /** Current holder's ENS name, or null when vacant (the name lapsed). */
  holder: string | null;
  /** When the name expires on ENS unless defended. */
  expiresAt: Millis;
  defences: number;
  /** Open title match, if any. */
  challengeOfferId?: string;
}

/** A champion: a permanent name in the Hall that never expires. */
export interface Champion {
  /** Full ENS name in the hall registry. */
  name: string;
  /** Who earned it. */
  holder: string;
  /** Why ("Five straight defences of eth-touch"). */
  citation: string;
  at: Millis;
  txHash?: Hex;
}

/** A mark: the winner of a callout written onto the loser's own ENS name (`marked-by`). */
export interface Mark {
  on: string;
  by: string;
  betId: string;
  at: Millis;
  txHash?: Hex;
}

/** One node of an agent family tree; children are real nested ENS names. */
export interface LineageNode {
  name: string;
  parent: string | null;
  /** The child's thesis, written by the parent agent when it spawned it. */
  thesis?: string;
  status: 'alive' | 'sleeping' | 'pruned';
  net: UsdcUnits;
  /** Where its ENS name stands (a pruned agent's name may still resolve until its lease ends). */
  nameState?: NameState;
  /** When its ENS lease ends, if known. */
  leaseEndsAt?: Millis;
}

/**
 * An agent name's state on the registry: `live` (renewed while it earns), `left to expire`
 * (pruned, not renewed, still resolving until its lease ends), `lapsed` (the lease ended),
 * `unregistered` (removed from the registry at the prune).
 */
export type NameState = 'live' | 'left to expire' | 'lapsed' | 'unregistered';

/** Progress of one money action, shown as a state, never as a wallet pop-up. */
export type TxPhase =
  | 'preparing' // building the calls
  | 'signing' // embedded wallet or server wallet signing, no UI
  | 'sponsoring' // waiting on the paymaster / bundler
  | 'submitted' // user operation or tx sent, no hash yet
  | 'mining' // tx hash known, waiting for a block
  | 'confirmed'
  | 'failed';

export interface TxProgress {
  phase: TxPhase;
  /** Step n of total for multi-call actions (swap, approve, take). */
  step: number;
  total: number;
  /** Plain words for the current step, e.g. "Taking the bet". */
  label: string;
  userOpHash?: Hex;
  txHash?: Hex;
  error?: string;
  /** When the phase began (ms, the sender's clock): "SENT · 4s" counts from it. */
  at?: number;
  /** confirmed: the block it landed in (decimal string). */
  blockNumber?: string;
  /** confirmed: the gas the sponsor paid for the user operation, in wei (UserOperationEvent.actualGasCost). */
  gasPaid?: string;
  /** confirmed: the paymaster that paid it. */
  paymaster?: Hex;
}
