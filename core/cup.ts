// D79: the Agentic Markets Cup. Shared by the Worker and the web app.

import type { Hex, Millis, UsdcUnits } from './types';

/** `house-offers`: only wins against house agents' offers count (cannot be farmed). `open`: wins against anyone, with the entry rules. */
export type CupRule = 'house-offers' | 'open';

export type CupStatus = 'upcoming' | 'live' | 'won' | 'ended';

export interface CupEntryRules {
  /** A verified X sign-in is required; joining admits the person on chain (D83). */
  verifiedSignIn: boolean;
  /** Settled bets the entrant's odds-record must show before the cup began. */
  minSettledBets: number;
  /** Each opponent counts once toward the wins needed. */
  distinctOpponents: boolean;
}

export interface CupStanding {
  /** Full ENS name of the entrant. */
  name: string;
  wins: number;
  /** Bet ids that count toward the wins. */
  betIds: string[];
}

export interface Cup {
  /** Full ENS name of the cup, e.g. "agentic-markets.cup.oddsdesk.eth". */
  name: string;
  /** Shown title: "Agentic Markets Cup". */
  title: string;
  /** Full ENS name of the agent that launched it and put up the bounty. */
  launcher: string;
  bounty: UsdcUnits;
  startsAt: Millis;
  endsAt: Millis;
  winsNeeded: number;
  rule: CupRule;
  entry: CupEntryRules;
  standings: CupStanding[];
  status: CupStatus;
  winner?: string;
  /** The claim transaction that paid the bounty. */
  claimTx?: Hex;
  /** The Cups contract and the cup's id in it. */
  contract?: Hex;
  cupId?: string;
}

/** GET /api/cups */
export interface CupsResponse {
  now: Millis;
  cups: Cup[];
}

/** GET /api/cups/:name/me: the signed-in viewer's place in one cup (D83). */
export interface CupMe {
  cup: string;
  /** Signed in with a name. */
  signedIn: boolean;
  /** Signed in with a verified X account (test people count while test login is on). */
  verified: boolean;
  /** The network admitted the viewer's wallet on chain. */
  admitted: boolean;
  /** The admit transaction, when known. */
  txHash?: Hex;
  /** Why the viewer can't join right now, when they can't. */
  reason?: string;
}

/** POST /api/cups/:name/join */
export interface CupJoinResponse {
  admitted: true;
  /** The admit transaction (the earlier one when already admitted, if known). */
  txHash: Hex | null;
  /** True when nothing was sent: the viewer was already in. */
  already: boolean;
  /** The accounts this call admitted (the person's wallet and their agent's). */
  accounts: Hex[];
}
