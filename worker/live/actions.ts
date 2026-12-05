// DATA=live writes: POST /api/offers, /api/offers/:id/take, /api/offers/:id/cancel,
// /api/bets/:id/side, /api/claim (same bodies as fixtures mode) and POST /api/tx.
// Test-login sessions: the Worker signs with key 1000+n (approve once, then the call)
// and answers LiveTxResponse. Privy sessions: the Worker answers { sign } and the
// browser signs with the embedded wallet, then reports the hash to POST /api/tx.

import { encodeFunctionData, parseEventLogs } from 'viem';
import type { LiveAction, LiveTxResponse, SignRequest, TxReport } from '../../core/api';
import { erc20Abi, oddsBookAbi } from '../../core/abi';
import { KEY_INDEX, SEPOLIA } from '../../core/chain';
import type { Hex, Party } from '../../core/types';
import { readSession, type SessionPayload } from '../auth/cookie';
import { error, json } from '../http';
import { partyOf } from '../session';
import { MIN_TAKE_MICRO, NO_SIDE_BETS_MESSAGE, TAKE_RULE_MESSAGE, takeAmountAllowed } from '../../core/limits';
import { publicClient } from './clients';
import { ensAddress } from './ens';
import { BadRequest, betKey, buildOfferInput, chainId, checkClaim, checkPay, checkSide, checkTake, offerKey, type Pay } from './params';
import { checkSwapTx, planEthSwap } from './pay';
import { approvalCalls, revertReason, sendAs, type Call } from './tx';

interface Planned {
  action: LiveAction;
  call: Call;
  /** USDC the call pulls from the sender (0 for cancel and claim). */
  spend: bigint;
  /** "eth": swap ETH to exactly `spend` USDC through Uniswap first. */
  pay?: Pay;
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BadRequest(400, 'expected a JSON body');
  }
}

const bookCall = (label: string, data: Hex): Call => ({ to: SEPOLIA.oddsBook, data, label });

function signedIn(request: Request, env: Env): { session: SessionPayload; user: Party } {
  const session = readSession(request, env);
  const user = session ? partyOf(session, env) : null;
  if (!session || !user) throw new BadRequest(401, 'sign in first');
  return { session, user };
}

/** Readable message for a chain refusal ("take failed: OfferClosed" -> "OfferClosed"). */
export function chainMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /failed: (.+?)(?: \(tx 0x[0-9a-f]+\))?$/i.exec(msg);
  return m ? m[1]! : msg;
}

export const FRIENDLY: Record<string, string> = {
  OfferClosed: 'this offer is no longer open',
  OfferExpiredErr: 'this offer has expired',
  NotChallenged: 'this offer is a challenge to someone else',
  SelfTake: "you can't take your own offer",
  BadAmount: 'that amount is not allowed',
  PotTooLarge: 'that is over the per-bet maximum',
  BetNotLive: 'this bet is over',
  SidesClosed: 'side bets closed halfway through the bet',
  NothingToClaim: 'there is nothing to claim',
  NotSettled: 'this bet is not settled yet',
  NotOfferer: 'only the offerer can cancel',
  BadTimes: 'the deadline or expiry is not allowed',
  BadParams: 'the question parameters are not valid',
  Paused: 'the odds book is paused',
  NoSideBets: NO_SIDE_BETS_MESSAGE,
  TakeTooSmall: TAKE_RULE_MESSAGE,
  StakeTooSmall: 'each stake must be at least 0.50 USDC',
  ERC20InsufficientBalance: 'not enough USDC',
};

export const friendly = (reason: string) => FRIENDLY[reason] ?? reason;

/** Describe a mined OddsBook transaction: ids from its logs. */
export async function describeTx(env: Env, hash: Hex, from?: Hex): Promise<LiveTxResponse> {
  const pc = publicClient(env);
  const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 90_000, pollingInterval: 2_000 });
  if (from && receipt.from.toLowerCase() !== from.toLowerCase()) throw new BadRequest(403, 'that transaction was not sent by you');
  if (receipt.to?.toLowerCase() !== SEPOLIA.oddsBook.toLowerCase()) throw new BadRequest(400, 'that transaction is not an odds book call');
  if (receipt.status !== 'success') throw new BadRequest(409, `transaction ${hash} reverted`);
  const logs = parseEventLogs({ abi: oddsBookAbi, logs: receipt.logs.filter((l) => l.address.toLowerCase() === SEPOLIA.oddsBook.toLowerCase()) });
  const out: LiveTxResponse = { ok: true, txHash: hash };
  for (const log of logs) {
    const args = log.args as Record<string, unknown>;
    if (log.eventName === 'OfferPosted' || log.eventName === 'OfferCancelled') out.offer = { id: offerKey(args.offerId as bigint) };
    if (log.eventName === 'OfferTaken') {
      out.offer = { id: offerKey(args.offerId as bigint) };
      out.bet = { id: betKey(args.betId as bigint) };
    }
    if (log.eventName === 'SideBet' || log.eventName === 'SideClaimed') {
      out.bet = { id: betKey(args.betId as bigint) };
      out.sidePool = null;
    }
  }
  return out;
}

/** Plan -> run (test user) or hand to the browser (Privy). */
async function execute(request: Request, env: Env, plan: (user: Party) => Promise<Planned>): Promise<Response> {
  try {
    const { session, user } = signedIn(request, env);
    const p = await plan(user);
    const pc = publicClient(env);
    const swap = p.pay === 'eth' && p.spend > 0n ? await planEthSwap(env, user.address, p.spend) : null;
    if (p.spend > 0n && !swap) {
      const balance = await pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [user.address] });
      if (balance < p.spend) return error(409, `not enough USDC: you have ${Number(balance) / 1e6}, this needs ${Number(p.spend) / 1e6}`);
    }
    const approve = await approvalCalls(env, user.address, p.spend);

    if (session.k === 'test') {
      const sent = await sendAs(env, KEY_INDEX.testUser(session.n), [...(swap ? [swap.call] : []), ...approve, p.call]);
      const body = await describeTx(env, sent.at(-1)!.hash);
      if (swap) body.swap = { ...swap.info, txHash: sent[0]!.hash };
      return json(body, { status: p.action === 'post' || p.action === 'take' || p.action === 'side' ? 201 : 200 });
    }

    // Privy: simulate when no approval is pending (with one pending, the call would fail on allowance).
    if (approve.length === 0 && !swap) {
      try {
        await pc.call({ account: user.address, to: p.call.to, data: p.call.data });
      } catch (err) {
        return error(409, friendly(revertReason(err)));
      }
    }
    const sign: SignRequest = {
      action: p.action,
      chainId: SEPOLIA.chainId,
      to: p.call.to,
      data: p.call.data,
      ...(approve[0] ? { approve: { to: approve[0].to, data: approve[0].data } } : {}),
      ...(swap ? { steps: [swap.step], swap: swap.info } : {}),
    };
    return json({ ok: true, sign });
  } catch (err) {
    if (err instanceof BadRequest) return error(err.status, err.message);
    const reason = chainMessage(err);
    if (reason in FRIENDLY || /^[A-Z][A-Za-z0-9]+$/.test(reason)) return error(409, friendly(reason));
    console.error(JSON.stringify({ msg: 'live write failed', path: new URL(request.url).pathname, error: String(err).slice(0, 400) }));
    return error(502, `the transaction did not go through: ${reason.slice(0, 200)}`);
  }
}

function needId(id: string, prefix: 'o' | 'b'): bigint {
  const n = chainId(id, prefix);
  if (n === null) throw new BadRequest(404, `no ${prefix === 'o' ? 'offer' : 'bet'} ${id}`);
  return n;
}

/** POST /api/offers (live) */
export function livePostOffer(request: Request, env: Env): Promise<Response> {
  return execute(request, env, async (user) => {
    const body = (await readBody(request)) as Record<string, unknown>;
    let challenge: Hex | undefined;
    if (body.challengeTo !== undefined) {
      if (typeof body.challengeTo !== 'string' || !body.challengeTo.endsWith(`.${SEPOLIA.ensParent}`)) throw new BadRequest(400, 'challengeTo must be a name on the network');
      if (body.challengeTo === user.ensName) throw new BadRequest(400, "you can't challenge yourself");
      const to = await ensAddress(env, body.challengeTo);
      if (!to) throw new BadRequest(400, `no one is called ${body.challengeTo}`);
      challenge = to;
    }
    const { input } = buildOfferInput(body, Date.now(), challenge);
    if (input.offererStake < MIN_TAKE_MICRO || input.takerStake < MIN_TAKE_MICRO) throw new BadRequest(400, 'each stake must be at least 0.50 USDC');
    return {
      action: 'post',
      spend: input.offererStake,
      pay: checkPay(body),
      call: bookCall('postOffer', encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [input] })),
    };
  });
}

/** POST /api/offers/:id/take (live) */
export function liveTakeOffer(request: Request, env: Env, id: string): Promise<Response> {
  return execute(request, env, async () => {
    const offerId = needId(id, 'o');
    const { amount, pay } = checkTake(await readBody(request));
    const offer = await publicClient(env).readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [offerId] });
    if (/^0x0{40}$/i.test(offer.offerer)) throw new BadRequest(404, `no offer ${id}`);
    if (!offer.open) throw new BadRequest(409, FRIENDLY.OfferClosed!);
    const allowed = takeAmountAllowed(amount, BigInt(offer.takerRemaining));
    if (!allowed.ok) throw new BadRequest(400, allowed.reason);
    return { action: 'take', spend: amount, pay, call: bookCall('take', encodeFunctionData({ abi: oddsBookAbi, functionName: 'take', args: [offerId, amount] })) };
  });
}

/** POST /api/offers/:id/cancel (live) */
export function liveCancelOffer(request: Request, env: Env, id: string): Promise<Response> {
  return execute(request, env, async () => {
    const offerId = needId(id, 'o');
    return { action: 'cancel', spend: 0n, call: bookCall('cancelOffer', encodeFunctionData({ abi: oddsBookAbi, functionName: 'cancelOffer', args: [offerId] })) };
  });
}

/** POST /api/bets/:id/side (live) */
export function liveSideBet(request: Request, env: Env, id: string): Promise<Response> {
  return execute(request, env, async (user) => {
    const betId = needId(id, 'b');
    const { onYes, amount } = checkSide(await readBody(request));
    // The contract lets anyone side-bet; the network keeps side pools for the crowd, as in fixtures mode.
    const bet = await publicClient(env).readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [betId] });
    if (bet.status === 0) throw new BadRequest(404, `no bet ${id}`);
    // Touch and big-move bets (the touch source) have no side pool: the contract reverts NoSideBets.
    if (bet.source.toLowerCase() === SEPOLIA.touchSource.toLowerCase()) throw new BadRequest(409, NO_SIDE_BETS_MESSAGE);
    const me = user.address.toLowerCase();
    if (bet.offerer.toLowerCase() === me || bet.taker.toLowerCase() === me) throw new BadRequest(409, "you're in this bet; side bets are for the crowd");
    return { action: 'side', spend: amount, call: bookCall('sideBet', encodeFunctionData({ abi: oddsBookAbi, functionName: 'sideBet', args: [betId, onYes, amount] })) };
  });
}

/** POST /api/claim (live): { betId } claims a side-bet payout, {} withdraws claimable USDC. */
export function liveClaim(request: Request, env: Env): Promise<Response> {
  return execute(request, env, async () => {
    const { betId } = checkClaim(await readBody(request));
    const data =
      betId === null
        ? encodeFunctionData({ abi: oddsBookAbi, functionName: 'claim' })
        : encodeFunctionData({ abi: oddsBookAbi, functionName: 'claimSide', args: [betId] });
    return { action: 'claim', spend: 0n, call: bookCall(betId === null ? 'claim' : 'claimSide', data) };
  });
}

/** POST /api/tx { action, hash }: a Privy session reports a transaction it sent. */
export async function reportTx(request: Request, env: Env): Promise<Response> {
  try {
    const { user } = signedIn(request, env);
    const body = (await readBody(request)) as Partial<TxReport>;
    if (typeof body.hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(body.hash)) throw new BadRequest(400, 'hash must be a transaction hash');
    const res = await describeTx(env, body.hash as Hex, user.address);
    if (body.swapHash !== undefined) res.swap = await checkSwapTx(env, body.swapHash, user.address, body.swap);
    return json(res);
  } catch (err) {
    if (err instanceof BadRequest) return error(err.status, err.message);
    return error(502, `could not read that transaction: ${String(err).slice(0, 200)}`);
  }
}

/** Live writes are only for DATA=live; fixtures mode keeps its own handlers. */
export const isLive = (env: Env): boolean => env.DATA === 'live';
