// Request and response shapes of the REST API, shared by the Worker and the
// web app. The web app reads only these (REST) and the WebSocket event feed.

import type { EventEnvelope } from './events';
import type { FeedAssetClass } from './feeds';
import type { Bet, Hex, Offer, OfferParams, Party, PartyKind, ProfileRecord, SidePool, UsdcUnits } from './types';

/** What the board needs to draw a name: its kind and record. */
export interface PersonSummary {
  name: string;
  kind: PartyKind;
  record: ProfileRecord;
}

/** A feed as the pickers see it: live price and whether its market is open now. */
export interface FeedInfo {
  symbol: string;
  label: string;
  assetClass: FeedAssetClass;
  price: number;
  marketOpen: boolean;
  /** When a closed market opens next (ms), if closed. */
  nextOpen?: number;
  /** Whole-cent lines are too coarse under $1; such feeds only allow relative templates. */
  relativeOnly: boolean;
}

/** GET /api/offers */
export interface BoardResponse {
  now: number;
  latestSeq: number;
  /** Open offers (not fully taken, not expired or cancelled). */
  offers: Offer[];
  /** Live bets, plus bets settled or refunded in the last 6 hours. */
  bets: Bet[];
  sidePools: SidePool[];
  people: Record<string, PersonSummary>;
  feeds: FeedInfo[];
}

/** GET /api/feed */
export interface FeedResponse {
  now: number;
  latestSeq: number;
  /** Newest first. */
  events: EventEnvelope[];
}

/** GET /api/bets/:id */
export interface BetResponse {
  now: number;
  bet: Bet;
  sidePool: SidePool | null;
  reactions: Record<string, number>;
  people: Record<string, PersonSummary>;
  /** Start price(s) in USD by symbol (fixtures model, or the oracle later). */
  startPrices: Record<string, number>;
  /** For a settled bet: the offerer's odds-record after settlement, e.g. "12-7". */
  recordAfter?: string;
}

/** GET /api/offers/:id */
export interface OfferResponse {
  now: number;
  offer: Offer;
  /** Taker-side amounts that can be taken now, largest first. Empty when it can't be taken. */
  takeOptions: UsdcUnits[];
  people: Record<string, PersonSummary>;
  /** ETH price in USD, for the "pay in ETH through Uniswap" estimate. */
  ethUsd: number;
  /** Bets made from this offer so far. */
  bets: Bet[];
  /** Why the offer can't be taken right now, if it can't (market closed, expired, ...). */
  blocked?: string;
}

/** GET /api/prices?symbols=A,B&from=&to=&step= */
export interface PricesResponse {
  now: number;
  series: Record<string, Array<[number, number]>>;
}

/** GET /api/me */
export interface MeResponse {
  user: Party | null;
  profile: PersonSummary | null;
  /** True when /dev/login is enabled (automation and fixtures). */
  testLogin: boolean;
  data: string;
}

/** GET /api/people */
export interface PeopleResponse {
  people: PersonSummary[];
}

/** POST /api/offers */
export interface PostOfferRequest {
  params: OfferParams;
  /** What the offerer stakes, in USDC base units. */
  offererStake: UsdcUnits;
  /** What the taker stakes, in USDC base units. */
  takerStake: UsdcUnits;
  deadline: number;
  expiresAt: number;
  challengeTo?: string;
}

/** POST /api/offers/:id/take */
export interface TakeRequest {
  /** Taker-side amount to take, in USDC base units. */
  amount: UsdcUnits;
  pay: 'usdc' | 'eth';
}

export interface TakeResponse {
  ok: true;
  bet: Bet;
  /** Present when paid in ETH: the Uniswap swap that funded the stake. */
  swap?: { ethIn: string; usdcOut: UsdcUnits; txHash: Hex };
}

/** POST /api/bets/:id/side */
export interface SideBetRequest {
  side: 'yes' | 'no';
  amount: UsdcUnits;
}

export interface ApiError {
  ok: false;
  error: string;
}
