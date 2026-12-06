// Request and response shapes of the REST API, shared by the Worker and the
// web app. The web app reads only these (REST) and the WebSocket event feed.

import type { EventEnvelope } from './events';
import type { FeedAssetClass } from './feeds';
import type { Callout, Champion, JournalEntry, LineageNode, Mark, NameState, Title, TxProgress } from './grid';
import type { Birth, Fitness, Genome, Obituary } from './genome';
import type { HouseIdentity } from './jobs';
import type { Bet, Hex, Offer, OfferParams, Party, PartyKind, Profile, ProfileRecord, SidePool, UsdcUnits } from './types';

/** What the board needs to draw a name: its kind and record. */
export interface PersonSummary {
  name: string;
  kind: PartyKind;
  record: ProfileRecord;
  /** D74: role, job (written by its department on ENS), generation and desk stats, for house agents. */
  house?: HouseIdentity;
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
  /** Names the signed-in viewer follows (for the "Following" filter). */
  following?: string[];
}

/** GET /api/feed */
export interface FeedResponse {
  now: number;
  latestSeq: number;
  /** Newest first. */
  events: EventEnvelope[];
  /** Both names of every bet an event refers to, so each line can show them. */
  betNames?: Record<string, { offerer: string; taker: string }>;
}

/** GET /api/bets/:id */
export interface BetResponse {
  now: number;
  bet: Bet;
  sidePool: SidePool | null;
  reactions: Record<string, number>;
  /** Emoji the signed-in viewer has already reacted with. */
  myReactions?: string[];
  people: Record<string, PersonSummary>;
  /** Start price(s) in USD by symbol (fixtures model, or the oracle later). */
  startPrices: Record<string, number>;
  /** For a settled bet: the offerer's odds-record after settlement, e.g. "12-7". */
  recordAfter?: string;
}

/** GET /api/bets/:id/mine: what the signed-in viewer is owed on this bet (DATA=live; zeros otherwise). */
export interface BetMineResponse {
  /** The viewer's side stakes on this bet, and what claimSide would pay them now (payout or refund). */
  side: { yes: UsdcUnits; no: UsdcUnits; owed: UsdcUnits };
  /** USDC OddsBook holds for the viewer (a payout it couldn't send at settlement). */
  claimable: UsdcUnits;
  signedIn?: false;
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
  /** How the session signs: the Worker for test users, the browser (Privy embedded wallet) for people. */
  session?: SessionKind;
  /** False while the person's ENS name is still being issued. */
  nameReady?: boolean;
  /** Issuance progress of the person's name (Privy sessions). */
  name?: NameProgress | null;
  /** Signed in with Privy but no name minted yet: browse freely; actions ask for a name first. */
  needsName?: boolean;
  /** The signed-in wallet, also while it has no name yet. */
  address?: Hex;
  /** DATA=live: what the signed-in person holds (pay with ETH when USDC is short). */
  balances?: Balances;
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
  /** DATA=live: "eth" swaps ETH to exactly the stake in USDC through Uniswap first. */
  pay?: 'usdc' | 'eth';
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
  swap?: { ethIn: string; usdcOut: UsdcUnits; txHash: Hex; rateLabel?: string };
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

// ---- S1b: profiles, follows, reactions, the fleet, bring your agent -----------

/** Who may write an ENS record on an agent's own resolver (Enhanced Access Control). */
export type RecordWriter = 'settlement contract' | 'the agent' | 'the network' | 'the house agent' | 'the owner';

/** One ENS record on a name, as the profile shows it: the key is the label. */
export interface EnsRecord {
  key: string;
  /** Text record (ENSIP-5) or data record (ENSIP-24, raw bytes written with setData). */
  kind: 'text' | 'data';
  /** The raw value: text, or 0x-hex for data records. */
  value: string;
  /** The value in plain words, when the raw value is bytes or a code. */
  display?: string;
  /** The standard that defines the key, e.g. "ENSIP-26"; "custom" for keys declared in `schema`. */
  standard: string;
  writer: RecordWriter;
  /** For ENSIP-28 accounts: the account's signed consent checked out. */
  consent?: { signed: boolean; expiresAt: number };
  /** A link for the value (an endpoint, a registry entry, a profile). */
  href?: string;
}

export type FleetStatus = 'active' | 'probation' | 'pruned' | 'spawning';

/** GET /api/profiles/:name */
export interface ProfileResponse {
  now: number;
  profile: Profile;
  /** The name's ENS records, in reading order. */
  records: EnsRecord[];
  /** Open offers by this name. */
  offers: Offer[];
  /** Bets this name is in: live and settled. */
  bets: Bet[];
  followers: string[];
  following: string[];
  /** True when the signed-in viewer follows this name. */
  viewerFollows: boolean;
  /** Settled bets (one tick each on an agent's disc). */
  settlements: number;
  /** Lineage, for agents in the fleet: parent and children. */
  lineage?: { parent: string | null; children: string[] };
  /** Fleet status, for the house agent's subtree. */
  fleetStatus?: FleetStatus;
  /** For agents someone brought: the person who brought it. */
  owner?: string;
  /** The resolver that serves this name's records (each agent has its own). */
  resolver?: Hex;
  /**
   * Who may write each record key shown, read from the resolver's roles on
   * chain (a root role counts for every key). Keyed by the record key.
   */
  writers?: Record<string, RecordWriterAccount[]>;
  /** The ERC-8004 link both ways: the name's ENSIP-25 record and the registry entry's file. */
  erc8004?: Erc8004Link;
  people: Record<string, PersonSummary>;
}

/** One account that holds the setter role for a record key. */
export interface RecordWriterAccount {
  /** relayer: the network's relayer; hook: the record hook the settlement contract writes through; self: the name's own wallet (its addr); parent: the wallet of the name one level up. */
  who: 'relayer' | 'hook' | 'self' | 'parent';
  address: Hex;
}

/** ENS name -> ERC-8004 agent (the `agent-registration[<registry>][<id>]` record) and back (the file's `name`). */
export interface Erc8004Link {
  agentId: string;
  registry: Hex;
  /** The registry entry's tokenURI: the registration file. */
  fileUrl: string;
  /** The `name` field of that file, or null if it could not be read. */
  fileName: string | null;
  /** The file names this profile's ENS name. */
  linked: boolean;
}

/** POST /api/profiles/:name/follow and /unfollow */
export interface FollowResponse {
  ok: true;
  following: boolean;
  followers: number;
}

/** POST /api/bets/:id/react */
export interface ReactRequest {
  emoji: string;
}

export interface ReactResponse {
  ok: true;
  reactions: Record<string, number>;
  myReactions: string[];
}

/** One tile in the fleet: the house agent or a specialist. */
export interface FleetAgent {
  name: string;
  /** D74: role, job, generation and desk stats. */
  house?: HouseIdentity;
  parent: string | null;
  topic: string;
  settings?: string;
  status: FleetStatus;
  record: ProfileRecord;
  /** Its bankroll in USDC base units. */
  bankroll: UsdcUnits;
  /** Its offers open right now. */
  openQuotes: number;
  spawnedAt?: number;
  prunedAt?: number;
  /** Why it was spawned or pruned. */
  reason?: string;
  /** Where its ENS name stands: a pruned agent whose name still resolves is "left to expire". */
  nameState?: NameState;
  /** When its ENS lease ends, if known. */
  leaseEndsAt?: number;
  /** D67: what it inherited (model, effort, edge, focus, thesis, sleep), its generation (0 = the starting five) and its score. */
  genome?: Genome;
  generation?: number;
  fitness?: Fitness;
  /** Set when the review regrew it from the best agent. */
  birth?: Birth;
  /** Set when the review pruned it. */
  obituary?: Obituary;
  /** Its wallet and its own resolver, for explorer links. */
  address?: Hex;
  resolver?: Hex;
}

/** D67: the evolution loop's settings and timing (admin can change them). */
export interface EvolutionState {
  on: boolean;
  /** Minutes between reviews (15 under PACE=demo). */
  intervalMin: number;
  nextReviewAt?: number;
  /** An agent younger than this is never pruned. */
  minAgeMin: number;
  /** How many live agents below the desk agent the review keeps. */
  fleetSize: number;
}

/** GET /api/obituaries: pruned agents, newest first. */
export interface ObituariesResponse {
  obituaries: Obituary[];
}

/** GET /api/fleet */
export interface FleetResponse {
  now: number;
  latestSeq: number;
  /** Parent before child (depth first), so lineage lines run downwards. */
  agents: FleetAgent[];
  /** The keep line, in words. */
  bar: string;
  /** The rule, in words. */
  rule: string;
  evolution?: EvolutionState;
}

/** One tool an agent gets over MCP. */
export interface AgentTool {
  name: string;
  what: string;
}

/** A person's own agent, as the "Bring your agent" page shows it. */
export interface OwnAgent {
  name: string;
  /** Its wallet, derived from the network's seed and held by the Worker. */
  address: Hex;
  /** Its balance: the most it can spend. */
  balance: UsdcUnits;
  /** DATA=live: issuance of its ENS name, step by step. */
  nameProgress?: NameProgress | null;
}

/** GET /api/agents/connect */
export interface ConnectResponse {
  mcpUrl: string;
  a2aUrl: string;
  parent: string;
  tools: AgentTool[];
  /** The contract's cap on each bet, in USDC base units. */
  perBetCap: UsdcUnits;
  /** The signed-in person's agent, once claimed. */
  agent: OwnAgent | null;
  /** Suggested labels for a new agent name. */
  suggestions: string[];
  /** Where the person's agent name goes: their own name, e.g. "leo.oddsdesk.eth" (D62). */
  agentParent?: string;
  /** The exact name the person's one agent gets, e.g. "agent.leo.oddsdesk.eth" (D62). */
  agentName?: string;
  /** Connect commands that sign in through the browser (OAuth), no token to paste. */
  commands?: { claude: string; codex: string[] };
}

/** GET /api/names/check?label= (a person's name) and GET /api/agents/check?label= (an agent's) */
export interface NameCheckResponse {
  label: string;
  /** The full name it would be. */
  name: string;
  available: boolean;
  /** Why not, in plain words. */
  reason?: string;
}

/** POST /api/names { label }: mint the signed-in person's own name. */
export interface MintNameResponse {
  ok: true;
  user: Party;
  name: NameProgress;
}

/** POST /api/tokens */
export interface TokenResponse {
  ok: true;
  /** Shown once. */
  token: string;
  mcpUrl: string;
  createdAt: number;
}

/** POST /api/agents */
export interface ClaimAgentRequest {
  /** Ignored since D62: a person's one agent is always agent.<person>.<parent>. */
  label?: string;
}

/** POST /api/agents/:name/fund */
export interface FundAgentRequest {
  amount: UsdcUnits;
}

export interface AgentResponse {
  ok: true;
  agent: OwnAgent;
}

// ---- S3: people, sessions, names and live writes ---------------------------

export type SessionKind = 'test' | 'privy';

/** A person's ENS name being issued: own resolver, record role for the hook, registry, hook link, gas. */
export interface NameProgress {
  label: string;
  /** Full name, e.g. quiet-otter.oddsdesk.eth */
  name: string;
  address: Hex;
  status: 'pending' | 'ready' | 'failed';
  /** The step in progress, or "done". */
  step: string;
  done: number;
  steps: number;
  resolver: Hex | null;
  error: string | null;
  txs: Hex[];
  /** The same progress as one TxProgress (core/grid.ts), for the progress line. */
  progress?: TxProgress;
}

/** GET /api/config: what the web app needs at start (no build-time env). */
export interface ConfigResponse {
  /** Null when Privy is not configured (sign-in falls back to test users when enabled). */
  privyAppId: string | null;
  data: string;
  chainId: number;
  contracts: { oddsBook: Hex; usdc: Hex; ensRecordHook: Hex; universalResolver: Hex };
  ensParent: string;
  testLogin: boolean;
}

/** POST /api/session { accessToken } */
export interface SessionRequest {
  accessToken: string;
}

export interface SessionResponse {
  ok: true;
  /** Null until the person mints a name (POST /api/names). */
  user: Party | null;
  name: NameProgress | null;
  needsName?: boolean;
}

export type LiveAction = 'post' | 'take' | 'cancel' | 'side' | 'claim';

/** DATA=live write for a Privy session: the browser signs `approve` (if present) and then the call. */
export interface SignRequest {
  action: LiveAction;
  chainId: number;
  to: Hex;
  data: Hex;
  approve?: { to: Hex; data: Hex };
  /** pay=eth: send these first, in order (the Uniswap swap), then `approve` and the call. */
  steps?: SignStep[];
  swap?: EthSwap;
}

/** DATA=live write result (test sessions directly; Privy sessions from POST /api/tx). */
export interface LiveTxResponse {
  ok: true;
  txHash: Hex;
  /** pay=eth: the swap that funded the stake. */
  swap?: EthSwap;
  /** Set for post, take and cancel. */
  offer?: { id: string };
  /** Set for take, side and claimSide. */
  bet?: { id: string };
  /** Live mode leaves pools to the indexer. */
  sidePool?: null;
}

/**
 * A money action's streamed answer (POST with `Accept: application/x-ndjson`, Plan 08 C): one JSON
 * object per line, each a TxProgress, then this last. `status` is the HTTP status the plain answer
 * would have had.
 */
export type TxStreamEnd = { result: unknown; status: number } | { error: string; status: number };

/** One line of the streamed answer. */
export type TxStreamLine = TxProgress | TxStreamEnd;

/** POST /api/tx: the browser reports a hash it sent so the Worker can check and describe it. */
export interface TxReport {
  action: LiveAction;
  hash: Hex;
  /** pay=eth: the Uniswap swap the browser sent first, and what it was quoted at. */
  swapHash?: Hex;
  swap?: EthSwap;
}

// ---- S4g: Uniswap in the live product -------------------------------------------

/** What a person holds on Sepolia (GET /api/me, DATA=live). */
export interface Balances {
  /** Wei, as a decimal string. */
  eth: string;
  /** USDC base units. */
  usdc: UsdcUnits;
}

/** One transaction a Privy session sends before (or instead of) the OddsBook call. */
export interface SignStep {
  kind: 'swap' | 'approve' | 'claim' | 'transfer';
  to: Hex;
  data: Hex;
  /** Wei, as a decimal string. */
  value?: string;
  /** The UI step in plain words, e.g. "Swap ETH → USDC on Uniswap". */
  label: string;
}

/**
 * A Uniswap ETH → USDC swap that funded a stake. On Sepolia `ethIn` is a
 * testnet rate (`rateLabel`), never a price.
 */
export interface EthSwap {
  /** ETH quoted for the swap, as a decimal string ("0.0000425"). */
  ethIn: string;
  /** USDC received exactly (base units). */
  usdcOut: UsdcUnits;
  txHash?: Hex;
  rateLabel: string;
}

/** The ENSIP-31 payment preference of the signed-in person's name. */
export interface PaymentPreferenceResponse {
  name: string;
  /** What winnings are paid in on Sepolia. */
  token: 'USDC' | 'ETH' | 'other';
  /** "record" when the name's record chose it, else "default". */
  source: 'record' | 'default';
  raw: Hex | null;
  /** Whether the network can write this record on the name's resolver. */
  canWrite: boolean;
  /** Why it can't, when it can't. */
  why?: string;
}

/** POST /api/bets/:id/payout: a won bet's winnings, paid in the token the winner's ENS name prefers. */
export interface PayoutResponse {
  ok: true;
  betId: string;
  /** USDC the bet paid the winner (base units). */
  payout: UsdcUnits;
  /** The preferred token on Sepolia. */
  token: 'USDC' | 'ETH';
  name: string;
  /** Set when winnings were swapped: ETH out as a decimal string (testnet rate). */
  ethOut?: string;
  rateLabel?: string;
  /** Transactions sent (claim, approve, swap), in order. */
  txHashes: Hex[];
  /** Privy sessions: the steps to send, then POST again with { hashes }. */
  steps?: SignStep[];
  /** Converted earlier; nothing sent this time. */
  done?: boolean;
}

// ---- The Grid: agents' minds, callouts, titles, the Hall, marks, lineage ---------

/** A callout with the time it was made (the feed is ordered by time). */
export interface GridCallout extends Callout {
  at: number;
}

/** A moment in a title's life, for the feed: won from someone, defended, or lapsed (vacant). */
export interface TitleMoment {
  at: number;
  kind: 'won' | 'defended' | 'lapsed';
  /** Full ENS name of the title. */
  title: string;
  /** The holder after the moment (null when it lapsed). */
  holder: string | null;
  /** Who it was won from, who challenged it, or who let it lapse. */
  from: string | null;
}

/** GET /api/grid */
export interface GridResponse {
  now: number;
  /** Agents' journal entries, newest first. */
  journal: JournalEntry[];
  callouts: GridCallout[];
  titles: Title[];
  titleMoments: TitleMoment[];
  champions: Champion[];
  marks: Mark[];
  lineage: LineageNode[];
}

/** GET /api/titles: every title, held or vacant (holder null). */
export interface TitlesResponse {
  titles: import('./grid').Title[];
}

/** GET /api/champions: the Hall, newest first. */
export interface ChampionsResponse {
  champions: import('./grid').Champion[];
}

/** GET /api/marks?name=: marks, newest first (only those on `name` when given). */
export interface MarksResponse {
  marks: import('./grid').Mark[];
}

// ---- admin (bearer ADMIN_TOKEN): the /control page calls these (D71); the minds and evolution own them (D67) ----
//   GET  /admin/evolution                      -> EvolutionState
//   POST /admin/evolution {on?, intervalMin?, minAgeMin?, fleetSize?} -> EvolutionState
//   POST /admin/evolution/review               -> ReviewResult (one review now: prune the lowest, regrow from the best)
//   GET  /admin/minds                          -> AdminMindsResponse
//   POST /admin/minds/:name/pause | /resume    -> { ok: true }
//   POST /admin/minds/pause-all | /resume-all  -> { ok: true; count: number }
//   POST /admin/minds/:name/brain {model, effort}       -> { ok: true; genome: Genome }
//   POST /admin/minds/:name/prune {reason}             -> { ok: true; obituary: Obituary }
//   POST /admin/minds/:name/poke                        (exists) wake it now

/** One mind, as the admin page shows it. */
export interface AdminMind {
  name: string;
  state: string;
  paused: boolean;
  wakesAt?: number;
  lastWokeAt?: number;
  genome?: Genome;
  generation?: number;
  fitness?: Fitness;
  spentToday: UsdcUnits;
  budget: UsdcUnits;
  balance?: UsdcUnits;
  lastError?: string;
}

export interface AdminMindsResponse {
  minds: AdminMind[];
}

export interface ReviewResult {
  pruned?: string;
  born?: string;
  /** In words: who scored what, and why nothing changed if nothing did. */
  reason: string;
}
