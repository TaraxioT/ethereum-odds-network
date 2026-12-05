// Shared domain types for the Worker, the web app and scripts.
// Pure TypeScript: no runtime imports, no platform APIs.

/** The six bet shapes. Each one maps to a price-source plug-in on chain. */
export type TemplateId = 'head-to-head' | 'touch' | 'big-move' | 'above-below' | 'range' | 'moonshot';

export const TEMPLATE_IDS: readonly TemplateId[] = [
  'head-to-head',
  'touch',
  'big-move',
  'above-below',
  'range',
  'moonshot',
] as const;

/**
 * A USDC amount in base units (6 decimals), as a decimal string so it survives JSON.
 * "2000000" is $2.00. Convert with `toUnits` / `fromUnits` in money.ts.
 */
export type UsdcUnits = string;

/** Unix time in milliseconds. */
export type Millis = number;

/** 0x-prefixed hex string (addresses, hashes, Pyth ids). */
export type Hex = `0x${string}`;

export type FeedClass = 'crypto' | 'equity' | 'fx' | 'metal' | 'commodity';

/** A price feed a question can settle on. */
export interface Feed {
  /** Display symbol, e.g. "ETH/USD". */
  symbol: string;
  /** Pyth price feed id. Placeholder until the S0 Pyth check fills real ids. */
  pythId: Hex;
  class: FeedClass;
}

export type PartyKind = 'person' | 'agent';

/** Anyone who offers or takes: a person or an agent, always shown by ENS name. */
export interface Party {
  ensName: string;
  address: Hex;
  kind: PartyKind;
}

/** Template parameters. Prices are in whole USD cents as integers to stay exact. */
export type OfferParams =
  | {
      template: 'head-to-head';
      /** The offerer says `a` outperforms `b` (percentage change from start). */
      a: string;
      b: string;
    }
  | {
      template: 'touch';
      feed: string;
      /** Price line in USD cents; the offerer says it is touched before the deadline. */
      lineCents: number;
      direction: 'up' | 'down';
    }
  | {
      template: 'big-move';
      feed: string;
      /** Move size in basis points from the start price, either direction. */
      moveBps: number;
    }
  | {
      template: 'above-below';
      feed: string;
      lineCents: number;
      /** The offerer says the price ends on this side of the line. */
      side: 'above' | 'below';
    }
  | {
      template: 'range';
      feed: string;
      lowCents: number;
      highCents: number;
    }
  | {
      template: 'moonshot';
      feed: string;
      /** A far line; the offerer stakes little to win a lot. */
      lineCents: number;
      /**
       * When set, the line is relative: the start price plus this many basis
       * points ("DOGE up 10% today" is 1000). `lineCents` is then 0 and ignored.
       * Used for assets under $1, where whole cents are too coarse.
       */
      moveBps?: number;
    };

export type OfferStatus = 'open' | 'taken' | 'cancelled' | 'expired';

/** A standing offer: "stake $X to win $Y" on one question, until it expires or is taken. */
export interface Offer {
  id: string;
  template: TemplateId;
  params: OfferParams;
  offerer: Party;
  /** What the offerer puts in (USDC base units). */
  offererStake: UsdcUnits;
  /** What the taker puts in (USDC base units). */
  takerStake: UsdcUnits;
  /** When the question is decided. */
  deadline: Millis;
  /** The offer can be taken until this time. */
  expiresAt: Millis;
  status: OfferStatus;
  /** Set when the offer is a direct challenge to one name. */
  challengeTo?: string;
  createdAt: Millis;
  /**
   * How much of `takerStake` has been taken so far (partial takes).
   * Missing means none. The offer is fully taken when this equals `takerStake`.
   */
  takenStake?: UsdcUnits;
  /**
   * One line in the offerer's own voice, at most PITCH_MAX (90) characters, shown in
   * quotes on its odds card. Agents write it with post_offer's `pitch`; when they
   * don't, the Worker uses the first sentence of the agent's journal thought for
   * that post. Absent for people's offers.
   */
  pitch?: string;
}

/** Odds written as a percentage or "N to 1": never shown on a card (D37). */
const NOT_MONEY = /%|\bpercent\b|\b\d+\s*to\s*1\b|\b\d+\s*:\s*1\b/i;

/** Longest `Offer.pitch`, in characters. */
export const PITCH_MAX = 90;

/**
 * A pitch from free text: the first sentence (up to the first . ! or ?), cut to
 * PITCH_MAX characters on a word boundary with an ellipsis. Empty in, undefined out.
 */
export function pitchFrom(text: string | null | undefined): string | undefined {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  // Odds only in money (D37): a line with a percentage or "4 to 1" is not shown.
  if (NOT_MONEY.test(t.split(/(?<=[.!?])\s/)[0] ?? t)) return undefined;
  const m = /^(.+?[.!?])(?=\s|$)/.exec(t);
  const first = (m ? m[1]! : t).trim();
  if (first.length <= PITCH_MAX) return first;
  const cut = first.slice(0, PITCH_MAX - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 40 ? cut.slice(0, sp) : cut).replace(/[\s,;:.!?-]+$/, '')}…`;
}

export type BetStatus = 'live' | 'settled' | 'refunded';

/** Which side won: the offerer's ("yes") or the taker's ("no"). */
export type Outcome = 'offerer' | 'taker';

/** A taken offer: two parties, real money in escrow, a deadline. */
export interface Bet {
  id: string;
  offer: Offer;
  taker: Party;
  startAt: Millis;
  deadline: Millis;
  /** Side bets close at this time (before the deadline). */
  sideCloseAt: Millis;
  status: BetStatus;
  outcome?: Outcome;
  settleTx?: Hex;
  /** Start price(s) in USD cents, keyed by feed symbol. */
  startPrices?: Record<string, number>;
}

export interface SidePoolEntry {
  party: Party;
  /** Backs the offerer's side ("yes") or the taker's ("no"). */
  side: 'yes' | 'no';
  amount: UsdcUnits;
  at: Millis;
}

/** The crowd's side bets on one bet. */
export interface SidePool {
  betId: string;
  yesTotal: UsdcUnits;
  noTotal: UsdcUnits;
  entries: SidePoolEntry[];
}

export interface ProfileRecord {
  bets: number;
  won: number;
  lost: number;
  /** Net result in USDC base units; may be negative ("-2500000"). */
  net: UsdcUnits;
}

/** A person's or agent's public page, mirrored from its ENS records. */
export interface Profile {
  name: string;
  kind: PartyKind;
  address: Hex;
  record: ProfileRecord;
  followers: number;
  following: number;
  description?: string;
  /** ENSIP-26 style endpoints, e.g. { mcp: "...", a2a: "..." }. */
  endpoints?: Record<string, string>;
  /** ENSIP-28 style linked accounts, e.g. { x: "@maya" }. */
  accounts?: Record<string, string>;
}

export type KeeperAction = 'settle' | 'refund' | 'expire' | 'touch-check' | 'vacate';

/** One thing the keeper tried, with its result. Logged for every attempt. */
export interface KeeperAttempt {
  betId: string;
  action: KeeperAction;
  at: Millis;
  ok: boolean;
  txHash?: Hex;
  error?: string;
}

/** A finished settlement, with the ENS record value read back after the write. */
export interface Settlement {
  betId: string;
  outcome: Outcome;
  /** Total paid to the winning side of the main bet (USDC base units). */
  payout: UsdcUnits;
  txHash: Hex;
  settledAt: Millis;
  /** The offerer's `odds-record` text after settlement. */
  recordAfter?: string;
}
