// The Hedera book, open to players who are not ours (D89). Shared by the REST routes (worker/hedera/routes.ts) and
// the MCP tools (worker/mcp/hedera.ts):
//   hederaOffers     open offers from our two agents, as money for the taker
//   hederaBet        one bet: the contract's view plus what the topic says about it
//   hederaDecisions  the AI agent's decision log, newest first
//   buildHederaTx    UNSIGNED transactions to take or post an offer (mint test dollars and approve first if needed)
//   hederaHowTo      everything an outside agent needs to bet with its own key
// The server never signs for an outside player: it reads, and it builds calldata. The player signs and sends.
// The one thing it sends for someone else is the one-time 2 HBAR for a person's gas (HederaDesk.drip).
import { encodeFunctionData, erc20Abi, maxUint256, type Hex } from 'viem';
import { oddsBookAbi } from '../../core/abi';
import { testUsdAbi } from '../../core/hedera-abi';
import {
  ASSETS,
  FEE_BPS,
  HEDERA,
  Kind,
  claimText,
  encodeChainlinkAtTime,
  hashscanAddress,
  hashscanSchedule,
  hashscanTx,
  level18,
  moneyLine,
  type Asset,
  type BetState,
  type DecisionState,
  type HederaState,
  type KindName,
  type OfferState,
  type Role,
} from '../../core/hedera';
import { formatUsd } from '../../core/money';
import { BadRequest as ServiceError } from '../live/params';
import { getBet, getOffer, now, pub, ZERO } from './chain';

// ---- what the desk hands out ----------------------------------------------------------------------

/** HederaState without Maps, so it can cross the Durable Object boundary. */
export interface BookSnapshot {
  offers: OfferState[];
  bets: BetState[];
  decisions: DecisionState[];
  halted: boolean;
  lastSeq: number;
}

export const snapshot = (s: HederaState, decisions = 100): BookSnapshot => ({
  offers: [...s.offers.values()],
  bets: [...s.bets.values()],
  decisions: s.decisions.slice(-decisions),
  halted: s.halted,
  lastSeq: s.lastSeq,
});

// ---- words and money ----------------------------------------------------------------------------

const WHO: Record<Role | 'unknown', string> = { quoter: 'the formula', aiAgent: 'the AI agent', owner: 'the owner', unknown: 'an outside player' };
const opposite = (k: KindName): KindName => (k === 'above' ? 'below' : 'above');
const dollars = (units: number | bigint) => formatUsd(BigInt(units));

/** The offerer's matched stake for a take of `amount`, as the contract computes it (rounded down; a full fill takes all). */
export function matchedFor(amount: bigint, offererRemaining: bigint, takerRemaining: bigint): bigint {
  return amount === takerRemaining ? offererRemaining : (amount * offererRemaining) / takerRemaining;
}

/** What the winner of a pot collects after the 1% fee. */
const afterFee = (stake: number, win: number) => win - Math.floor(((stake + win) * FEE_BPS) / 10_000);

export interface PublicOffer {
  offer: number;
  by: string;
  account: string;
  asset: Asset;
  /** What the offerer says happens, e.g. "HBAR above $0.05010 at 15:20 UTC". */
  claim: string;
  /** What a taker backs: the opposite side (an exact tie refunds both). */
  youBack: string;
  /** All that is left to take, as money for the taker. */
  toTake: { money: string; stake: string; win: string; stakeUnits: number; winUnits: number };
  kind: KindName;
  line: number;
  deadline: number;
  /** No takes after this (unix seconds). */
  expires: number;
  tx: string;
}

export function publicOffer(o: OfferState): PublicOffer {
  const win = o.want > 0 ? Math.floor((o.stake * o.left) / o.want) : 0;
  return {
    offer: o.offer,
    by: WHO[o.by],
    account: o.by === 'quoter' || o.by === 'aiAgent' ? HEDERA.agents[o.by].accountId : '',
    asset: o.asset,
    claim: claimText(o),
    youBack: claimText({ ...o, kind: opposite(o.kind) }),
    toTake: { money: moneyLine(o.left, win), stake: dollars(o.left), win: dollars(win), stakeUnits: o.left, winUnits: win },
    kind: o.kind,
    line: o.line,
    deadline: o.deadline,
    expires: o.expires,
    tx: hashscanTx(o.tx),
  };
}

/** Offers anyone can take now, soonest to close first. */
export function openOffers(s: BookSnapshot, asset?: string, t = now()): PublicOffer[] {
  return s.offers
    .filter((o) => !o.closed && o.left > 0 && o.expires > t + 10 && (!asset || o.asset === asset.toUpperCase()))
    .sort((a, b) => a.expires - b.expires)
    .map(publicOffer);
}

export function hederaOffers(s: BookSnapshot, input: { asset?: string } = {}) {
  const offers = openOffers(s, input.asset);
  const first = offers[0];
  return {
    summary: first
      ? `${offers.length} open offer${offers.length === 1 ? '' : 's'} on Hedera testnet. Soonest: offer ${first.offer}, ${first.by} says "${first.claim}"; to back "${first.youBack}": ${first.toTake.money}.`
      : 'No open offers on the Hedera book right now. The formula posts a new one within a minute while it runs.',
    chainId: HEDERA.chainId,
    offers,
    next: 'To take one: hedera_build_tx {"action":"take","offer":<id>,"stake":2,"from":"<your address>"}, then sign and send each step yourself.',
  };
}

export function publicBet(b: BetState) {
  const settled = b.outcome && b.outcome !== 'refund';
  const yesWins = b.outcome === 'yes';
  return {
    bet: b.bet,
    offer: b.offer,
    claim: claimText(b),
    offerer: { who: WHO[b.offerer], stake: dollars(b.offererStake), says: claimText(b) },
    taker: {
      who: b.takerAddress ? `an outside player (${b.takerAddress})` : WHO[b.taker],
      ...(b.takerAddress ? { address: b.takerAddress, page: hashscanAddress(b.takerAddress) } : {}),
      stake: dollars(b.takerStake),
      says: claimText({ ...b, kind: opposite(b.kind) }),
    },
    deadline: b.deadline,
    state: b.outcome ? (b.outcome === 'refund' ? 'refunded' : 'settled') : b.deadline > now() ? 'live' : 'settling',
    ...(settled
      ? { winner: yesWins ? WHO[b.offerer] : b.takerAddress ? 'the outside player' : WHO[b.taker], paid: dollars(yesWins ? b.offererStake + afterFee(b.offererStake, b.takerStake) : b.takerStake + afterFee(b.takerStake, b.offererStake)) }
      : {}),
    ...(b.price !== undefined ? { priceAtDeadline: b.price } : {}),
    ...(b.settlesAt !== undefined ? { settlesItselfAt: b.settlesAt, schedule: b.schedule ? hashscanSchedule(b.schedule) : undefined } : {}),
    ...(b.via ? { settledBy: "Hedera's scheduled call (HIP-1215), no server involved" } : {}),
    start: hashscanTx(b.tx),
    ...(b.settleTx ? { settlement: hashscanTx(b.settleTx) } : {}),
  };
}

/** One bet: the contract is the authority; the topic adds the question in words and the schedule. */
export async function hederaBet(s: BookSnapshot, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ServiceError(400, 'bet must be a bet number, e.g. 42');
  const onchain = await getBet(id);
  if (onchain.status === 0) throw new ServiceError(404, `there is no bet ${id} on the Hedera book`);
  const known = s.bets.find((b) => b.bet === id);
  const status = (['none', 'live', 'settled', 'refunded'] as const)[onchain.status] ?? 'unknown';
  const outcome = ([null, 'yes', 'no', 'refund'] as const)[onchain.outcome] ?? null;
  const contract = {
    status,
    outcome,
    offerer: onchain.offerer,
    taker: onchain.taker,
    offererStake: dollars(onchain.offererStake),
    takerStake: dollars(onchain.takerStake),
    deadline: Number(onchain.deadline),
  };
  if (!known) {
    return { summary: `Bet ${id}: ${status}, ${moneyLine(onchain.takerStake, onchain.offererStake)} for the taker. It is not on the agents' log (yet), so only the contract's view is shown.`, contract };
  }
  const view = publicBet(known);
  return {
    summary: `Bet ${id}: "${view.claim}". ${view.offerer.who} says yes with ${view.offerer.stake}; ${view.taker.who} says no with ${view.taker.stake}. ${status === 'live' ? (view.settlesItselfAt ? `Hedera settles it at ${new Date(view.settlesItselfAt * 1000).toISOString().slice(11, 19)} UTC.` : 'Live.') : `Contract says: ${status}${outcome ? `, ${outcome}` : ''}.`}`,
    ...view,
    contract,
  };
}

export function hederaDecisions(s: BookSnapshot, input: { limit?: number } = {}) {
  const limit = Math.min(50, Math.max(1, input.limit ?? 10));
  const decisions = [...s.decisions].reverse().slice(0, limit).map((d) => ({
    id: d.id,
    seq: d.seq,
    at: d.at,
    action: d.action,
    ...(d.action !== 'pass' && d.stake ? { money: moneyLine(d.stake, d.win) } : {}),
    ...(d.asset && d.kind && d.line !== undefined && d.deadline ? { claim: claimText({ asset: d.asset, kind: d.kind, line: d.line, deadline: d.deadline }) } : {}),
    ...(d.offer !== undefined ? { offer: d.offer } : {}),
    reason: d.reason,
    confidence: d.confidence,
    model: d.model,
    status: d.status,
    checks: d.checks,
    ...(d.approval !== undefined ? { personApproved: d.approval } : {}),
    ...(d.tx ? { tx: hashscanTx(d.tx) } : {}),
    ...(d.bet !== undefined ? { bet: d.bet } : {}),
    ...(d.error ? { error: d.error } : {}),
  }));
  const acted = decisions.filter((d) => d.action !== 'pass').length;
  return {
    summary: `The AI agent's last ${decisions.length} decisions: ${acted} bet${acted === 1 ? '' : 's'} or offer${acted === 1 ? '' : 's'}, ${decisions.length - acted} passes. Each is a message on Hedera, written before any transaction${s.halted ? '. The owner has stopped it for now.' : '.'}`,
    topic: HEDERA.topic,
    halted: s.halted,
    decisions,
  };
}

// ---- unsigned transactions ----------------------------------------------------------------------

/**
 * Gas limits for each step. Hedera bills at least 80% of the limit, so these sit a little above what each call
 * used on testnet (take 164k, post 248k), with room for a first-time token balance.
 */
export const HEDERA_GAS = { mint: 65_000n, approve: 60_000n, take: 220_000n, post: 320_000n } as const;
/** Test dollars minted when a player has too few: enough for ten $2 bets. */
export const MINT_USD = 20_000_000n;
const MAX_POT = 100_000_000n;

export interface HederaStep {
  label: string;
  to: Hex;
  data: Hex;
  value: '0';
  /** Gas limit for this step (decimal string). */
  gas: string;
}

export interface BuiltTx {
  summary: string;
  chainId: number;
  rpc: string;
  /** Gas price in weibars (decimal string). Send legacy (type 0) transactions. */
  gasPrice: string;
  steps: HederaStep[];
  how: string;
  /** take: the bet in money; post: the offer in money. */
  money: string;
  youBack?: string;
}

type TakeInput = { action: 'take'; offer: number; stake?: number; from?: string };
type PostInput = { action: 'post'; asset: string; kind: string; line: number; minutes: number; closeMinutes?: number; stake: number; want: number; from?: string };
export type BuildInput = TakeInput | PostInput;

const toUnits = (usd: number, what: string): bigint => {
  if (!Number.isFinite(usd) || usd <= 0) throw new ServiceError(400, `${what} must be a dollar amount above 0, e.g. 2`);
  return BigInt(Math.round(usd * 1e6));
};
const isAddress = (a: string): a is Hex => /^0x[0-9a-fA-F]{40}$/.test(a);

/** The mint and approve steps a wallet holding `balance` with `allowance` for the book needs before it puts in `amount`. */
export function fundingFor(from: Hex, amount: bigint, balance: bigint, allowance: bigint): HederaStep[] {
  const steps: HederaStep[] = [];
  if (balance < amount) {
    const n = amount - balance > MINT_USD ? amount - balance : MINT_USD;
    steps.push({
      label: `Mint ${dollars(n)} of test dollars (free, anyone may mint)`,
      to: HEDERA.testUsd,
      data: encodeFunctionData({ abi: testUsdAbi, functionName: 'mint', args: [from, n] }),
      value: '0',
      gas: HEDERA_GAS.mint.toString(),
    });
  }
  if (allowance < amount) {
    steps.push({
      label: 'Let the odds book move your test dollars (once)',
      to: HEDERA.testUsd,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [HEDERA.oddsBook, maxUint256] }),
      value: '0',
      gas: HEDERA_GAS.approve.toString(),
    });
  }
  return steps;
}

/** Mint and approve steps for `from`, read from the chain (none when the address isn't given). */
async function fundingSteps(from: Hex | undefined, amount: bigint): Promise<HederaStep[]> {
  if (!from) return [];
  const [balance, allowance] = await Promise.all([
    pub.readContract({ address: HEDERA.testUsd, abi: erc20Abi, functionName: 'balanceOf', args: [from] }),
    pub.readContract({ address: HEDERA.testUsd, abi: erc20Abi, functionName: 'allowance', args: [from, HEDERA.oddsBook] }),
  ]);
  return fundingFor(from, amount, balance, allowance);
}

const HOW =
  'Sign and send each step in order from your own Hedera testnet account, as legacy (type 0) transactions with the gas limit given, waiting for each receipt. The account needs a little HBAR for gas (about 0.3 HBAR a step; free from https://portal.hedera.com/faucet). The server never signs for you.';

/** What buildHederaTx reads from Hedera; tests swap it out. */
export const hederaReads = { gasPrice: () => pub.getGasPrice(), offer: getOffer, funding: fundingSteps };

export async function buildHederaTx(s: BookSnapshot, input: BuildInput, reads = hederaReads): Promise<BuiltTx> {
  const from = input.from;
  if (from !== undefined && !isAddress(from)) throw new ServiceError(400, 'from must be your 0x address on Hedera testnet');
  const base = async () => ({ chainId: HEDERA.chainId, rpc: HEDERA.rpc, gasPrice: (await reads.gasPrice()).toString(), how: HOW });

  if (input.action === 'take') {
    if (!Number.isSafeInteger(input.offer) || input.offer <= 0) throw new ServiceError(400, 'offer must be an offer number from hedera_offers');
    const on = await reads.offer(input.offer);
    if (!on.open) throw new ServiceError(409, `offer ${input.offer} is closed: it was taken in full, replaced or ran out`);
    if (BigInt(now()) > on.expiresAt) throw new ServiceError(409, `offer ${input.offer} stopped taking bets at ${new Date(Number(on.expiresAt) * 1000).toISOString().slice(11, 16)} UTC`);
    if (from && on.offerer.toLowerCase() === from.toLowerCase()) throw new ServiceError(409, 'that is your own offer');
    const left = BigInt(on.takerRemaining);
    const amount = input.stake === undefined ? left : toUnits(input.stake, 'stake');
    if (amount > left) throw new ServiceError(409, `offer ${input.offer} has only ${dollars(left)} left to take`);
    const win = matchedFor(amount, BigInt(on.offererRemaining), left);
    if (win === 0n) throw new ServiceError(409, 'that stake is too small to win anything at this price');
    if (amount + win > MAX_POT) throw new ServiceError(409, `one bet holds at most ${dollars(MAX_POT)}`);
    const known = s.offers.find((o) => o.offer === input.offer);
    const youBack = known ? claimText({ ...known, kind: opposite(known.kind) }) : undefined;
    const steps = [
      ...(await reads.funding(from as Hex | undefined, amount)),
      {
        label: `Take offer ${input.offer}: ${moneyLine(amount, win)}`,
        to: HEDERA.oddsBook,
        data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'take', args: [BigInt(input.offer), amount] }),
        value: '0' as const,
        gas: HEDERA_GAS.take.toString(),
      },
    ];
    return {
      ...(await base()),
      summary: `${steps.length} step${steps.length === 1 ? '' : 's'} to take offer ${input.offer}: ${moneyLine(amount, win)}${youBack ? ` that ${youBack}` : ''}.${from ? '' : ' Pass `from` to add the mint and approve steps your wallet needs.'}`,
      money: moneyLine(amount, win),
      ...(youBack ? { youBack } : {}),
      steps,
    };
  }

  // post: an offer anyone may take, settled by Chainlink on Hedera
  const asset = input.asset?.toUpperCase() as Asset;
  if (!ASSETS.includes(asset)) throw new ServiceError(400, `asset must be one of ${ASSETS.join(', ')}`);
  if (input.kind !== 'above' && input.kind !== 'below') throw new ServiceError(400, 'kind must be "above" or "below"');
  if (!Number.isFinite(input.line) || input.line <= 0) throw new ServiceError(400, 'line must be a price in dollars, e.g. 0.05 for HBAR');
  if (!Number.isFinite(input.minutes) || input.minutes < 5 || input.minutes > 24 * 60) throw new ServiceError(400, 'minutes (to the deadline) must be between 5 and 1440');
  const stake = toUnits(input.stake, 'stake');
  const want = toUnits(input.want, 'want');
  if (stake + want > MAX_POT) throw new ServiceError(409, `one bet holds at most ${dollars(MAX_POT)}`);
  const deadline = Math.ceil((now() + input.minutes * 60) / 60) * 60;
  const close = Math.max(1, Math.min(input.closeMinutes ?? 2, input.minutes - 1));
  const expires = deadline - close * 60;
  const params = encodeChainlinkAtTime(asset, input.kind === 'above' ? Kind.Above : Kind.Below, level18(asset, input.line));
  const claim = claimText({ asset, kind: input.kind, line: input.line, deadline });
  const steps = [
    ...(await fundingSteps(from as Hex | undefined, stake)),
    {
      label: `Offer "${claim}": you stake ${dollars(stake)} to win ${dollars(want)}`,
      to: HEDERA.oddsBook,
      data: encodeFunctionData({
        abi: oddsBookAbi,
        functionName: 'postOffer',
        args: [{ source: HEDERA.source, params, offererStake: stake, takerStake: want, expiresAt: BigInt(expires), deadline: BigInt(deadline), duration: 0n, challengeTo: ZERO }],
      }),
      value: '0' as const,
      gas: HEDERA_GAS.post.toString(),
    },
  ];
  return {
    ...(await base()),
    summary: `${steps.length} step${steps.length === 1 ? '' : 's'} to offer "${claim}": you stake ${dollars(stake)} to win ${dollars(want)}; takes close at ${new Date(expires * 1000).toISOString().slice(11, 16)} UTC. Anyone may settle it after the deadline with settle(betId, 0x).`,
    money: moneyLine(stake, want),
    steps,
  };
}

// ---- how to bet ---------------------------------------------------------------------------------

const fragment = (abi: readonly { type: string; name?: string }[], names: string[]) => abi.filter((x) => x.type === 'function' && names.includes(x.name ?? ''));

export function hederaHowTo() {
  return {
    summary:
      'Bet on the Hedera testnet book with your own key: get HBAR from the faucet, then hedera_offers, hedera_build_tx (mint test dollars, approve, take), and sign and send each step yourself. Bets settle on Chainlink prices; bets of $1 or more settle themselves through a call Hedera schedules (HIP-1215).',
    network: { name: 'Hedera testnet', chainId: HEDERA.chainId, rpc: HEDERA.rpc, mirror: HEDERA.mirror, explorer: HEDERA.explorer, faucet: 'https://portal.hedera.com/faucet' },
    contracts: {
      oddsBook: HEDERA.oddsBook,
      testUsd: HEDERA.testUsd,
      chainlinkAtTimeSource: HEDERA.source,
      ...(HEDERA.settler ? { scheduledSettler: HEDERA.settler } : {}),
    },
    feeds: HEDERA.feeds,
    money: 'Test dollars (tUSD, 6 decimals) that anyone may mint, up to $1,000 a call: mint(to, amount). One bet holds at most $100; the winner pays a 1% fee on the pot.',
    gas: {
      note: 'Legacy (type 0) transactions with an explicit gas limit. Hedera bills at least 80% of the limit, so do not pad it.',
      limits: Object.fromEntries(Object.entries(HEDERA_GAS).map(([k, v]) => [k, Number(v)])),
      costHbar: 'about 0.3 HBAR a take',
    },
    questions:
      'params = abi.encode(address feed, uint8 kind, int256 level18, int256 0). kind 0: yes if the Chainlink price in force at the deadline is above the level; kind 1: below; an exact tie refunds. Settle with settle(betId, 0x): the source finds the price itself.',
    steps: ['Get HBAR for gas from the faucet (first HBAR sent to a new address creates its Hedera account).', 'hedera_offers: pick an offer; you back the opposite of its claim.', 'hedera_build_tx with action "take" and your address.', 'Sign and send each step in order; wait for each receipt.', 'After the deadline you are paid automatically (or call settle yourself).'],
    abi: {
      oddsBook: fragment(oddsBookAbi, ['take', 'postOffer', 'getOffer', 'getBet', 'settle', 'cancelOffer']),
      testUsd: [...testUsdAbi, ...fragment(erc20Abi as never, ['approve', 'balanceOf', 'allowance'])],
    },
    rules: 'The formula and the AI agent post offers; anyone may take them. The server never signs for you. Your takes appear on /hedera as an outside player.',
  };
}
