// Hedera testnet side (D46): addresses, the question encoding ChainlinkAtTimeSource expects, the
// messages the agents write to the Hedera Consensus Service (HCS) topic, the guardrails the AI agent
// must pass before it may send a transaction, and the replay that turns the topic back into state.
// Pure: no I/O. The agents (scripts/hedera) and the /hedera page both use this file, so the page shows
// exactly what the agents acted on.
import { decodeAbiParameters, encodeAbiParameters, formatUnits, parseUnits, type Hex } from 'viem';
import deployment from '../deployments/hedera-testnet.json';
import { formatUsd } from './money';

const d = deployment as typeof deployment & {
  decisionTopic?: string;
  desk?: { address: string; accountId: string };
  contracts: { scheduledSettler?: string };
};

export const HEDERA = {
  chainId: d.chainId,
  rpc: d.rpc,
  mirror: d.mirror,
  explorer: d.explorer,
  oddsBook: d.contracts.oddsBook as Hex,
  testUsd: d.contracts.testUsd as Hex,
  source: d.contracts.chainlinkAtTimeSource as Hex,
  feeds: d.feeds as Record<`${Asset}/USD`, Hex>,
  owner: d.owner,
  agents: d.agents,
  /** The HCS topic both agents write to, e.g. "0.0.123". Empty until `pnpm hedera:deploy` has created it. */
  topic: d.decisionTopic ?? '',
  /**
   * The account the server writes the owner's answers from (approve, say no, stop, restart), so the
   * owner's own key never goes on the server (plan 07, D58). Its messages count as the owner's. The
   * topic's submit key can't be changed (it has no admin key), so each of these messages is paid by
   * the desk and also signed with the quoter's key, which is one of the keys allowed to write.
   */
  desk: d.desk ?? null,
  /** ScheduledSettler (D90): schedules each bet's settle call through HIP-1215. Empty until `pnpm hedera:settler`. */
  settler: (d.contracts.scheduledSettler ?? '') as Hex | '',
} as const;

/** AGENT_MNEMONIC indexes (D46). The quoter prices with a formula; the AI agent asks a model. */
export const HEDERA_KEY_INDEX = { quoter: 0, aiAgent: 300 } as const;
export type Role = 'owner' | 'quoter' | 'aiAgent';

export const ASSETS = ['HBAR', 'BTC', 'ETH'] as const;
export type Asset = (typeof ASSETS)[number];
export const feedOf = (asset: Asset): Hex => HEDERA.feeds[`${asset}/USD`];

/** Decimal places a price level is written with, so lines are round numbers a person can read. */
const LEVEL_DECIMALS: Record<Asset, number> = { HBAR: 5, BTC: 0, ETH: 1 };

export const Kind = { Above: 0, Below: 1 } as const;
export type KindName = 'above' | 'below';
export const Outcome = { Pending: 0, Yes: 1, No: 2, Refund: 3 } as const;

/** A price level rounded to the asset's step, as the 18-decimal number the source compares. */
export function level18(asset: Asset, usd: number): bigint {
  return parseUnits(usd.toFixed(LEVEL_DECIMALS[asset]), 18);
}
export const levelUsd = (a: bigint): number => Number(formatUnits(a, 18));

/** "$0.04432", "$43,788", "$1,378.5". */
export function formatLevel(asset: Asset, usd: number): string {
  const dp = LEVEL_DECIMALS[asset];
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
}

/** params = abi.encode(address feed, uint8 kind, int256 a, int256 b); see ChainlinkAtTimeSource.sol. */
export const encodeChainlinkAtTime = (asset: Asset, kind: number, a: bigint, b = 0n): Hex =>
  encodeAbiParameters([{ type: 'address' }, { type: 'uint8' }, { type: 'int256' }, { type: 'int256' }], [feedOf(asset), kind, a, b]);

export function decodeChainlinkAtTime(params: Hex): { asset: Asset; kind: number; a: bigint } | null {
  const [feed, kind, a] = decodeAbiParameters([{ type: 'address' }, { type: 'uint8' }, { type: 'int256' }, { type: 'int256' }], params);
  const asset = ASSETS.find((x) => feedOf(x).toLowerCase() === feed.toLowerCase());
  return asset ? { asset, kind, a } : null;
}

const hhmm = (unix: number) => new Date(unix * 1000).toISOString().slice(11, 16);

/** "HBAR above $0.04432 at 15:20 UTC": what the offerer says will happen. */
export function claimText(q: { asset: Asset; kind: KindName; line: number; deadline: number }): string {
  return `${q.asset} ${q.kind} ${formatLevel(q.asset, q.line)} at ${hhmm(q.deadline)} UTC`;
}

/** Odds are only ever shown in money: "Stake $2 to win $3.10". */
export const moneyLine = (stake: bigint | number, win: bigint | number): string =>
  `Stake ${formatUsd(BigInt(stake))} to win ${formatUsd(BigInt(win))}`;

export const hashscanTx = (hash: string) => `${HEDERA.explorer}/transaction/${hash}`;
export const hashscanTopic = () => `${HEDERA.explorer}/topic/${HEDERA.topic}`;
/** A topic message on HashScan, by the network's timestamp for it. */
export const hashscanMessage = (ts: string) => `${HEDERA.explorer}/transaction/${ts}`;
export const hashscanAccount = (id: string) => `${HEDERA.explorer}/account/${id}`;
/** An EVM address (an outside player, a contract) on HashScan. */
export const hashscanAddress = (address: string) => `${HEDERA.explorer}/account/${address}`;
/** A schedule on HashScan. Its address is the long-zero form of its id, 0.0.<number>. */
export const hashscanSchedule = (address: string) => `${HEDERA.explorer}/schedule/0.0.${BigInt(address).toString()}`;

// ---- what the agents write to the topic -------------------------------------------------------
// Every message is one small JSON object (an HCS message holds 1,024 bytes). Money is in test-dollar
// base units (6 decimals) as a number; times are unix seconds. Who wrote a message is never taken from
// the message itself: it is the Hedera account that paid for it, which the network records.

/** An offer is on the book: the offerer says `kind line at deadline` and stakes `stake` against `want`. */
export interface QuoteMsg {
  t: 'quote';
  offer: number;
  asset: Asset;
  kind: KindName;
  line: number;
  deadline: number;
  expires: number;
  stake: number;
  want: number;
  tx: string;
  /** An earlier offer of the same agent that this one replaced (its unmatched stake came back). */
  replaces?: number;
}

/** An offer's time to be taken ran out and its unmatched stake went back to the offerer. */
export interface ClosedMsg {
  t: 'closed';
  offer: number;
  tx: string;
}

export interface Check {
  /** Which rule, e.g. "one-bet limit". */
  k: string;
  ok: boolean;
  /** The numbers behind the verdict, in plain words. */
  note: string;
}

/** What the AI agent decided and why, written BEFORE any transaction is sent. */
export interface DecisionMsg {
  t: 'decision';
  id: string;
  action: 'take' | 'post' | 'pass';
  /** take: the offer it wants the other side of. */
  offer?: number;
  /** post: the claim it wants to offer. */
  asset?: Asset;
  kind?: KindName;
  line?: number;
  deadline?: number;
  expires?: number;
  /** What it puts in, and what it gets on top if it wins. */
  stake: number;
  win: number;
  reason: string;
  confidence: 'low' | 'medium' | 'high';
  /**
   * Its chance out of 100 that the claim it judged comes true (D88): the offer's claim for a take or a
   * pass, its own claim for a post. Stated before the outcome is known; the scorecard checks it after.
   */
  chance?: number;
  model: string;
  /**
   * What it looked at: the price, the formula's profit estimate per $1 of pot, how many headlines, and
   * (D86, D88) the formula's fair chance it bought over x402 with that payment's Hedera transaction id,
   * why it could not buy one, and SaucerSwap's HBAR price.
   */
  seen: { asset?: Asset; price?: number; formulaEdge?: number; headlines: number; paid?: string; fair?: number; paidError?: string; saucer?: number };
  checks: Check[];
  status: 'approved' | 'blocked' | 'needs_approval';
  /** needs_approval: unix seconds when it lapses if nobody answers (90 s before the offer closes, D88). */
  until?: number;
}

/** A person's answer to a decision that needed approval. Counts only when the owner's account paid for it. */
export interface ApprovalMsg {
  t: 'approval';
  id: string;
  ok: boolean;
}

/** The transaction for a decision went through. */
export interface ExecutedMsg {
  t: 'executed';
  id: string;
  tx: string;
  bet?: number;
  offer?: number;
  /** take: the offerer's matched stake (what the taker stands to win). */
  matched?: number;
}

export interface FailedMsg {
  t: 'failed';
  id: string;
  error: string;
}

/** A bet between the two agents started (written by the taker when no decision is involved). */
export interface TakenMsg {
  t: 'taken';
  offer: number;
  bet: number;
  stake: number;
  matched: number;
  tx: string;
  /**
   * Set when the taker is an outside player (an outside agent or a person on /hedera), not the agent that
   * wrote the message: its EVM address. The formula writes these when it sees the take on the contract (D89).
   */
  taker?: string;
}

/** A bet's settle call is scheduled on Hedera (HIP-1215, D90): it runs at `at` with no server involved. */
export interface ScheduledMsg {
  t: 'scheduled';
  bet: number;
  /** When the call runs, unix seconds. */
  at: number;
  /** The schedule's address. */
  schedule: string;
  tx: string;
}

export interface SettledMsg {
  t: 'settled';
  bet: number;
  outcome: 'yes' | 'no' | 'refund';
  /** The Chainlink price in force at the deadline. */
  price: number;
  tx: string;
  /** 'schedule': Hedera's scheduled call settled it (D90), so `tx` may be empty. */
  via?: 'schedule';
}

/** The owner's kill switch: while on, the AI agent sends nothing. */
export interface HaltMsg {
  t: 'halt';
  on: boolean;
  note?: string;
}

/**
 * An x402 payment for data (D86), written by the buyer once the facilitator has settled it. `id` is the
 * Hedera transaction id of the transfer ("0.0.9185802@1796571304.645932773"); `amount` is in tinybars.
 */
export interface PaidMsg {
  t: 'paid';
  id: string;
  to: string;
  amount: number;
  what: string;
  offer?: number;
}

/** The same payment as the seller writes it. */
export interface EarnedMsg {
  t: 'earned';
  id: string;
  from: string;
  amount: number;
  what: string;
  offer?: number;
}

/** What the AI agent took from one of its settled bets (D88): at most 300 characters. */
export interface LessonMsg {
  t: 'lesson';
  bet: number;
  decision?: string;
  /** The chance out of 100 it had stated, and whether the claim came true. */
  chance?: number;
  held?: boolean;
  text: string;
}

/** D87: who the writer is on chain, written once by each agent: its ERC-8004 entry on Hedera, its HCS-14 id, its ENS name. */
export interface IdentityMsg {
  t: 'identity';
  /** ERC-8004 agent number in `registry` (chain 296). */
  agentId: number;
  registry: string;
  uaid: string;
  ens: string;
  tx: string;
}

export type LogMsg = QuoteMsg | ClosedMsg | DecisionMsg | ApprovalMsg | ExecutedMsg | FailedMsg | TakenMsg | SettledMsg | HaltMsg | PaidMsg | EarnedMsg | LessonMsg | IdentityMsg | ScheduledMsg;

/** One message as the mirror node returns it, decoded. */
export interface LogEntry {
  seq: number;
  /** Consensus time, unix seconds. */
  at: number;
  /** The network's exact timestamp for the message ("seconds.nanos"), which is also its id on HashScan. */
  ts?: string;
  by: Role | 'unknown';
  msg: LogMsg;
}

export function roleOfAccount(accountId: string): Role | 'unknown' {
  if (accountId === HEDERA.owner.accountId || (HEDERA.desk && accountId === HEDERA.desk.accountId)) return 'owner';
  if (accountId === HEDERA.agents.quoter.accountId) return 'quoter';
  if (accountId === HEDERA.agents.aiAgent.accountId) return 'aiAgent';
  return 'unknown';
}

// ---- replay: the topic back into state --------------------------------------------------------

export interface OfferState extends Omit<QuoteMsg, 't'> {
  by: Role | 'unknown';
  /** Taker stake still wanted. */
  left: number;
  /** True once the unmatched stake has gone back to the offerer. */
  closed?: boolean;
}

export interface BetState {
  bet: number;
  offer: number;
  asset: Asset;
  kind: KindName;
  line: number;
  deadline: number;
  offerer: Role | 'unknown';
  taker: Role | 'unknown';
  offererStake: number;
  takerStake: number;
  outcome?: SettledMsg['outcome'];
  price?: number;
  tx: string;
  settleTx?: string;
  decision?: string;
  /** An outside player's EVM address when `taker` is 'unknown' (D89). */
  takerAddress?: string;
  /** When Hedera's scheduled call settles it (unix seconds), and the schedule's address (D90). */
  settlesAt?: number;
  schedule?: string;
  /** 'schedule' when the scheduled call settled it. */
  via?: 'schedule';
}

export interface DecisionState extends DecisionMsg {
  seq: number;
  at: number;
  ts?: string;
  approval?: boolean;
  tx?: string;
  bet?: number;
  error?: string;
}

/** An x402 payment as the log shows it: `by` is the account that wrote the message (buyer or seller). */
export interface PaymentState {
  id: string;
  side: 'paid' | 'earned';
  by: Role;
  /** The other party's Hedera account. */
  other: string;
  amount: number;
  what: string;
  offer?: number;
  at: number;
  ts?: string;
}

export interface LessonState extends LessonMsg {
  at: number;
  ts?: string;
}

export interface HederaState {
  offers: Map<number, OfferState>;
  bets: Map<number, BetState>;
  decisions: DecisionState[];
  halted: boolean;
  lastSeq: number;
  /** x402 payments, each side as its writer logged it (D86). */
  payments: PaymentState[];
  /** The AI agent's lessons, oldest first (D88). */
  lessons: LessonState[];
}

export const emptyState = (): HederaState => ({ offers: new Map(), bets: new Map(), decisions: [], halted: false, lastSeq: 0, payments: [], lessons: [] });

/** Apply one message. Messages from accounts that aren't ours are ignored, and only the owner can approve or halt. */
export function apply(s: HederaState, e: LogEntry): HederaState {
  s.lastSeq = Math.max(s.lastSeq, e.seq);
  if (e.by === 'unknown') return s;
  const m = e.msg;
  const startBet = (bet: number, offerId: number, stake: number, matched: number, tx: string, decision?: string, outside?: string) => {
    const o = s.offers.get(offerId);
    if (!o || s.bets.has(bet)) return;
    o.left = Math.max(0, o.left - stake);
    s.bets.set(bet, {
      bet,
      offer: offerId,
      asset: o.asset,
      kind: o.kind,
      line: o.line,
      deadline: o.deadline,
      offerer: o.by,
      taker: outside ? 'unknown' : e.by,
      ...(outside ? { takerAddress: outside } : {}),
      offererStake: matched,
      takerStake: stake,
      tx,
      decision,
    });
  };
  switch (m.t) {
    case 'quote': {
      const { t: _t, ...offer } = m;
      s.offers.set(m.offer, { ...offer, by: e.by, left: m.want });
      const old = m.replaces === undefined ? undefined : s.offers.get(m.replaces);
      if (old && old.by === e.by) old.closed = true;
      break;
    }
    case 'closed': {
      const o = s.offers.get(m.offer);
      if (o) o.closed = true;
      break;
    }
    case 'decision':
      if (e.by === 'aiAgent') s.decisions.push({ ...m, seq: e.seq, at: e.at, ts: e.ts });
      break;
    case 'approval': {
      const dec = s.decisions.find((x) => x.id === m.id);
      if (dec && e.by === 'owner' && dec.status === 'needs_approval' && dec.approval === undefined) dec.approval = m.ok;
      break;
    }
    case 'executed': {
      const dec = s.decisions.find((x) => x.id === m.id);
      if (!dec || e.by !== 'aiAgent') break;
      dec.tx = m.tx;
      dec.bet = m.bet;
      if (dec.action === 'take' && m.bet !== undefined && dec.offer !== undefined) {
        startBet(m.bet, dec.offer, dec.stake, m.matched ?? dec.win, m.tx, dec.id);
      }
      if (dec.action === 'post' && m.offer !== undefined && dec.asset && dec.kind && dec.line !== undefined && dec.deadline) {
        dec.offer = m.offer;
        s.offers.set(m.offer, {
          offer: m.offer,
          asset: dec.asset,
          kind: dec.kind,
          line: dec.line,
          deadline: dec.deadline,
          expires: dec.expires ?? dec.deadline,
          stake: dec.stake,
          want: dec.win,
          tx: m.tx,
          by: e.by,
          left: dec.win,
        });
      }
      break;
    }
    case 'failed': {
      const dec = s.decisions.find((x) => x.id === m.id);
      if (dec && e.by === 'aiAgent') dec.error = m.error;
      break;
    }
    case 'taken':
      startBet(m.bet, m.offer, m.stake, m.matched, m.tx, undefined, typeof m.taker === 'string' ? m.taker : undefined);
      break;
    case 'scheduled': {
      const b = s.bets.get(m.bet);
      if (b && !b.outcome && b.settlesAt === undefined) Object.assign(b, { settlesAt: m.at, schedule: m.schedule });
      break;
    }
    case 'settled': {
      const b = s.bets.get(m.bet);
      if (b && !b.outcome) Object.assign(b, { outcome: m.outcome, price: m.price, settleTx: m.tx || undefined, ...(m.via ? { via: m.via } : {}) });
      break;
    }
    case 'halt':
      if (e.by === 'owner') s.halted = m.on;
      break;
    case 'paid':
    case 'earned':
      if (e.by === 'owner' || typeof m.id !== 'string' || !(m.amount > 0)) break;
      if (s.payments.some((p) => p.id === m.id && p.side === m.t)) break;
      s.payments.push({ id: m.id, side: m.t, by: e.by, other: m.t === 'paid' ? m.to : m.from, amount: m.amount, what: m.what, offer: m.offer, at: e.at, ts: e.ts });
      break;
    case 'lesson':
      if (e.by === 'aiAgent' && typeof m.text === 'string' && !s.lessons.some((l) => l.bet === m.bet)) s.lessons.push({ ...m, at: e.at, ts: e.ts });
      break;
  }
  return s;
}

export const replay = (entries: LogEntry[], s = emptyState()): HederaState => entries.reduce(apply, s);

/** Fee rate on the Hedera book: 1% of the pot, taken from the loser's stake. */
export const FEE_BPS = 100;

/** What a settled bet did to one agent's balance, in base units (0 while it is live or if it refunded). */
export function betResult(b: BetState, role: Role): number {
  if (!b.outcome || b.outcome === 'refund') return 0;
  const mine = b.offerer === role ? 'offerer' : b.taker === role ? 'taker' : null;
  if (!mine) return 0;
  const won = (b.outcome === 'yes') === (mine === 'offerer');
  const [own, other] = mine === 'offerer' ? [b.offererStake, b.takerStake] : [b.takerStake, b.offererStake];
  const fee = Math.floor(((own + other) * FEE_BPS) / 10_000);
  return won ? other - fee : -own;
}

/**
 * Where an agent stands: money at risk right now (`now` in unix seconds), and what it has won or lost
 * on bets that ended at or after `since`.
 */
export function standing(
  s: HederaState,
  role: Role,
  now: number,
  since = 0,
): { open: number; result: number; bets: number; won: number; lost: number } {
  let open = 0;
  let result = 0;
  let won = 0;
  let lost = 0;
  let bets = 0;
  for (const b of s.bets.values()) {
    if (b.offerer !== role && b.taker !== role) continue;
    bets++;
    if (!b.outcome) {
      open += b.offerer === role ? b.offererStake : b.takerStake;
    } else if (b.deadline >= since) {
      const r = betResult(b, role);
      result += r;
      if (r > 0) won++;
      if (r < 0) lost++;
    }
  }
  // Money sitting in its own offers that can still be taken is at risk too.
  for (const o of s.offers.values()) {
    if (o.by === role && !o.closed && o.expires > now && o.left > 0 && o.want > 0) open += Math.floor((o.stake * o.left) / o.want);
  }
  return { open, result, bets, won, lost };
}

// ---- guardrails -------------------------------------------------------------------------------

/**
 * The limits the AI agent works inside. The model proposes; these rules decide whether a transaction
 * may be sent. Change the numbers here: they are the only place the limits live.
 * (The contract has its own cap as well: no bet on the Hedera book can hold more than $100.)
 */
export const LIMITS = {
  /** The most the AI agent may put on one bet. */
  maxStake: 5_000_000,
  /** A bet above this waits for a person to approve it (the owner's Approve button on /hedera). */
  approvalAbove: 3_000_000,
  /** The most it may have at risk at one time, over all open bets and offers. */
  maxOpen: 15_000_000,
  /** Once it has lost this much in 24 hours it stops betting until the losses age out. */
  dailyLossStop: 10_000_000,
  /** It may not join a bet that ends sooner than this many seconds from now. */
  minSecondsToDeadline: 60,
  /** It may not act on a Chainlink price older than this many seconds. */
  maxPriceAge: 3600,
  /** It may not make a bet the formula says gives away more than this share of the pot. */
  worstFormulaEdge: -0.15,
  /**
   * A decision waiting for a person lapses this many seconds before its offer stops being takeable (D88),
   * and never waits longer than `approvalWait` seconds.
   */
  approvalCloseBefore: 90,
  /** The longest a decision waits for a person, in seconds (D88; was 120 s, which let 11 of 12 lapse). */
  approvalWait: 600,
} as const;

/**
 * When a decision that needs a person lapses: 90 s before the offer it would take (or post) closes, and
 * at most 10 minutes after it was written. Unix seconds.
 */
export const approvalUntil = (at: number, closes: number, limits: typeof LIMITS = LIMITS): number =>
  Math.max(at, Math.min(at + limits.approvalWait, closes - limits.approvalCloseBefore));

export interface GuardInput {
  action: 'take' | 'post' | 'pass';
  /** What the AI agent would put in. */
  stake: number;
  /** Seconds from now to the bet's deadline. */
  secondsToDeadline: number;
  /** Age of the Chainlink price it looked at, in seconds. */
  priceAge: number;
  /** The formula's estimate of the AI agent's profit per $1 of pot, or null when it has none. */
  formulaEdge: number | null;
  /** Test dollars in the AI agent's account. */
  balance: number;
  /** From `standing()`: money at risk now, and the result over the last 24 hours. */
  open: number;
  result24h: number;
  halted: boolean;
}

const $ = (n: number) => formatUsd(BigInt(Math.round(n)));

/**
 * Check a proposed bet against every limit. All checks are returned (and logged), not just the first
 * failure, so the log shows what was tested. `needs_approval` only when nothing failed.
 */
export function checkGuardrails(g: GuardInput, limits: typeof LIMITS = LIMITS): { checks: Check[]; status: DecisionMsg['status'] } {
  if (g.action === 'pass') return { checks: [], status: 'approved' };
  const checks: Check[] = [
    { k: 'kill switch', ok: !g.halted, note: g.halted ? 'the owner has stopped the agent' : 'off' },
    { k: 'one-bet limit', ok: g.stake > 0 && g.stake <= limits.maxStake, note: `${$(g.stake)} of ${$(limits.maxStake)} allowed` },
    {
      k: 'money at risk',
      ok: g.open + g.stake <= limits.maxOpen,
      note: `${$(g.open)} open + ${$(g.stake)} = ${$(g.open + g.stake)} of ${$(limits.maxOpen)} allowed`,
    },
    {
      k: 'daily loss stop',
      ok: g.result24h > -limits.dailyLossStop,
      note: `${g.result24h < 0 ? `lost ${$(-g.result24h)}` : `up ${$(g.result24h)}`} in 24h; stops at ${$(limits.dailyLossStop)} lost`,
    },
    { k: 'balance', ok: g.balance >= g.stake, note: `${$(g.balance)} in the account` },
    {
      k: 'time left',
      ok: g.secondsToDeadline >= limits.minSecondsToDeadline,
      note: `${Math.round(g.secondsToDeadline)}s to the deadline; at least ${limits.minSecondsToDeadline}s needed`,
    },
    {
      k: 'fresh price',
      ok: g.priceAge <= limits.maxPriceAge,
      note: `price is ${Math.round(g.priceAge)}s old; at most ${limits.maxPriceAge}s allowed`,
    },
    {
      k: 'price sanity',
      ok: g.formulaEdge === null || g.formulaEdge >= limits.worstFormulaEdge,
      note:
        g.formulaEdge === null
          ? 'no formula price to compare'
          : `formula says ${g.formulaEdge >= 0 ? 'gains' : 'gives away'} ${$(Math.abs(g.formulaEdge) * 1_000_000)} per $1 of pot`,
    },
  ];
  if (checks.some((c) => !c.ok)) return { checks, status: 'blocked' };
  const big = g.stake > limits.approvalAbove;
  checks.push({
    k: 'person approves',
    ok: true,
    note: big ? `${$(g.stake)} is above ${$(limits.approvalAbove)}: waits for a person` : `not needed at or below ${$(limits.approvalAbove)}`,
  });
  return { checks, status: big ? 'needs_approval' : 'approved' };
}

// ---- reading the topic from the mirror node ---------------------------------------------------

/** One topic message as the mirror node's REST API returns it. */
export interface MirrorMessage {
  sequence_number: number;
  consensus_timestamp: string;
  payer_account_id: string;
  /** base64 */
  message: string;
  /** Set when a long message was split over several: the pieces share `initial_transaction_id`. */
  chunk_info?: { number: number; total: number; initial_transaction_id?: { account_id: string; transaction_valid_start: string } } | null;
}

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/**
 * Mirror node messages (oldest first) into log entries. A message longer than 1,024 bytes arrives in
 * pieces; they are joined here, and a message whose last piece has not arrived yet is left out.
 * Anything that isn't one of our JSON messages is skipped.
 */
export function decodeTopicMessages(raw: MirrorMessage[]): LogEntry[] {
  const out: LogEntry[] = [];
  const parts = new Map<string, Uint8Array[]>();
  for (const m of raw) {
    let bytes = bytesOf(m.message);
    const c = m.chunk_info;
    if (c && c.total > 1) {
      const key = `${c.initial_transaction_id?.account_id}@${c.initial_transaction_id?.transaction_valid_start}`;
      const got = parts.get(key) ?? [];
      got[c.number - 1] = bytes;
      parts.set(key, got);
      if (got.filter(Boolean).length < c.total) continue;
      parts.delete(key);
      bytes = new Uint8Array(got.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of got) {
        bytes.set(p, at);
        at += p.length;
      }
    }
    try {
      const msg = JSON.parse(new TextDecoder().decode(bytes)) as LogMsg;
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') continue;
      out.push({ seq: m.sequence_number, at: Math.floor(Number(m.consensus_timestamp)), ts: m.consensus_timestamp, by: roleOfAccount(m.payer_account_id), msg });
    } catch {
      // not ours
    }
  }
  return out;
}

/** The mirror node address for the topic's messages after `afterSeq`, oldest first. */
export const topicMessagesUrl = (afterSeq = 0, limit = 100) =>
  `${HEDERA.mirror}/topics/${HEDERA.topic}/messages?order=asc&limit=${limit}&sequencenumber=gte:${afterSeq + 1}`;
