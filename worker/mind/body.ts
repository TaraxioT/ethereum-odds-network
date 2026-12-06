// The narrow interface between an agent's mind (its own Durable Object) and
// its body: the Agents Durable Object, which holds the fleet registry, the
// price history and every chain action. Minds never sign anything themselves;
// they ask the body, which checks and sends. When the wallet layer
// (worker/wallets) lands, only the body's send path changes.

import type { Hex, OfferParams } from '../../core/types';
import type { Genome } from '../../core/genome';

/** Minds run the fleet when live, keyed and not switched off (MIND_LOOP=off keeps the scripted loop). */
export function mindsOn(env: Env): boolean {
  const e = env as unknown as { ANTHROPIC_API_KEY?: string; MIND_LOOP?: string };
  return env.DATA === 'live' && !!e.ANTHROPIC_API_KEY && e.MIND_LOOP !== 'off';
}

export interface OwnOfferView {
  offerId: string;
  words: string;
  /** Unix ms. */
  expiresAt: number;
  durationS: number;
}

export interface BodySnapshot {
  label: string;
  name: string;
  address: Hex;
  parent: string | null;
  isHouse: boolean;
  /** active | spawning | pruned */
  status: string;
  settings: { family: string; margin: number; maxPot: number };
  /** `own`: this agent spawned it with a thesis it wrote (not a starting specialist or a rule-based spawn). */
  children: Array<{ name: string; status: string; net: string; thesis: string | null; own: boolean }>;
  /** USDC base units, as decimal strings (RPC-safe). */
  balance: string;
  claimable: string;
  record: { won: number; lost: number; net: string };
  /** Unix ms when its ENS lease ends (null when unknown). */
  leaseEndsAt: number | null;
  ownOffers: OwnOfferView[];
  feeBps: number;
  /** What its parent wrote when it was spawned, if anything. */
  seed: { thesis: string; changeMyMind: string } | null;
  /** D67: its genome (model, effort, edge, focus, thesis, sleep) and generation. */
  genome?: Genome;
  generation?: number;
}

export interface PriceRow {
  symbol: string;
  price: number;
  /** Seconds since the last update. */
  ageS: number;
  /** Recent volatility against the feed's usual pace: >1 jumpier than usual. */
  pace: number;
  /** D76: its market is closed now; `price` is its last price (fixed-line questions may still be offered). */
  closed?: boolean;
}

export interface FairQuote {
  /** Chance the claim comes true, by the model (internal; never shown to people). */
  p: number;
  pot: string;
  fairStake: string;
  fairTakerStake: string;
  /** In words: "fair: stake $6.20 to win $10.00 (taker stakes $3.80)". */
  words: string;
}

export interface PostInput {
  params: OfferParams;
  durationS: number;
  offererStake: string;
  takerStake: string;
  openS: number;
  /** Directed offer (callout): only this address may take it. */
  challengeTo?: Hex;
}
