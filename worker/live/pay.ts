// Uniswap in the live product (DATA=live):
//   - the payment route for a stake (payRoute): the person's ENSIP-31 preference if
//     set and payable, else USDC if it covers the stake, else ETH swapped to exactly
//     the stake through Uniswap before the take or post (test users: the Worker
//     sends it from their Privy server wallet; Privy: the browser does, sponsored);
//   - POST /api/bets/:id/payout: a won bet's winnings in the token the winner's
//     ENS name prefers (ENSIP-31 `payment-preference`), swapped USDC -> ETH;
//   - GET/POST /api/me/payment-preference: read and set that record ("Paid in").
// Swap amounts on Sepolia are a testnet rate, never a price.

import { encodeFunctionData, parseAbi, parseEventLogs } from 'viem';
import { isUserOpTx, sentBy } from '../../core/userop';
import type { Balances, EthSwap, PaymentPreferenceResponse, PayoutResponse, SignStep } from '../../core/api';
import { erc20Abi, oddsBookAbi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import { formatEth, formatUsd } from '../../core/money';
import type { Hex, Party } from '../../core/types';
import { readSession, type SessionPayload } from '../auth/cookie';
import { error, json } from '../http';
import { partyOf } from '../session';
import {
  NATIVE,
  NoRouteFound,
  PAYMENT_PREFERENCE_KEY,
  UniswapError,
  UniswapRateLimited,
  UniswapTimeout,
  createTradingApi,
  encodePaymentEntry,
  ethToUsdcCall,
  isAllowedSwapTarget,
  payoutCalls,
  readPaymentPreference,
  type PaymentPreference,
  type PlannedCall,
  type TradingApi,
} from '../uniswap';
import { publicClient, relayerAccount } from './clients';
import { BadRequest, betKey, chainId } from './params';
import { revertReason, sendCalls, type Call } from './tx';
import { ensureWallet, sendFrom, testUserLabel } from '../wallets';
import { registryState } from '../agents/ens';

/** Gas is sponsored by Privy (D50), so a swap may use the wallet's whole ETH balance. */
const GAS_MARGIN_WEI = 0n;

let apiCache: { key: string; api: TradingApi } | null = null;

/** One Trading API client per isolate (it paces its own requests under the key's limit). */
export function tradingApi(env: Env): TradingApi {
  if (!env.UNISWAP_API_KEY) throw new BadRequest(503, 'Uniswap is not configured');
  if (apiCache?.key !== env.UNISWAP_API_KEY) {
    apiCache = { key: env.UNISWAP_API_KEY, api: createTradingApi({ apiKey: env.UNISWAP_API_KEY, decisionOrigin: 'human_mediated' }) };
  }
  return apiCache.api;
}

export const rateLabel = (api: Pick<TradingApi, 'chainId'>): string => (api.chainId === 1 ? 'market rate' : 'testnet rate');

/** Uniswap errors as HTTP refusals. */
function uniswapRefusal(err: unknown): never {
  if (err instanceof BadRequest) throw err;
  if (err instanceof NoRouteFound) throw new BadRequest(404, 'Uniswap has no route for this swap right now');
  if (err instanceof UniswapRateLimited) throw new BadRequest(429, 'Uniswap is busy; try again in a few seconds');
  if (err instanceof UniswapTimeout) throw new BadRequest(504, 'Uniswap did not answer in time; try again');
  if (err instanceof UniswapError) throw new BadRequest(502, `Uniswap refused: ${err.message.slice(0, 200)}`);
  throw err;
}

const toCall = (c: PlannedCall): Call => ({ to: c.to, data: c.data, value: c.value > 0n ? c.value.toString() : undefined, label: c.label });

const STEP_LABEL: Record<PlannedCall['label'], string> = {
  swap: 'Swap on Uniswap',
  approve: 'Approve USDC for the Uniswap swap',
  claim: 'Claim winnings the odds book holds',
};

const toStep = (c: PlannedCall, label = STEP_LABEL[c.label]): SignStep => ({
  kind: c.label,
  to: c.to,
  data: c.data,
  ...(c.value > 0n ? { value: c.value.toString() } : {}),
  label,
});

export interface EthSwapPlan {
  /** For the Worker's sender (test users). */
  call: Call;
  /** For the browser (Privy). */
  step: SignStep;
  info: EthSwap;
}

/**
 * pay=eth: quote ETH -> exactly `usdc` USDC for `owner` and build the swap
 * (the first step of swapThenTake / swapThenPost). Refuses when the wallet
 * can't cover the swap's value plus a little gas.
 */
export async function planEthSwap(env: Env, owner: Hex, usdc: bigint): Promise<EthSwapPlan> {
  const api = tradingApi(env);
  let planned: Awaited<ReturnType<typeof ethToUsdcCall>>;
  try {
    planned = await ethToUsdcCall(api, owner, usdc);
  } catch (err) {
    uniswapRefusal(err);
  }
  const { call, quote } = planned;
  const eth = await publicClient(env).getBalance({ address: owner });
  if (eth < call.value + GAS_MARGIN_WEI) {
    throw new BadRequest(409, `not enough ETH: you have ${formatEth(eth)} ETH, the swap needs up to ${formatEth(call.value)} ETH (${rateLabel(api)})`);
  }
  const info: EthSwap = { ethIn: formatEth(quote.amountIn), usdcOut: usdc.toString(), rateLabel: rateLabel(api) };
  return { call: toCall(call), step: toStep(call, 'Swap ETH → USDC on Uniswap'), info };
}

/**
 * How `user` pays a stake of `usdc` (D52): null means in USDC; a plan means swap ETH to
 * exactly the stake through Uniswap first. The person's ENSIP-31 payment-preference
 * decides when it is set and payable (ETH preferred and the ETH covers the swap); else
 * USDC when the balance covers it; else ETH. Nothing about this is chosen in the UI.
 */
export async function payRoute(env: Env, user: Party, usdc: bigint): Promise<EthSwapPlan | null> {
  const pc = publicClient(env);
  const [pref, balance] = await Promise.all([
    preferenceOf(env, user.ensName).catch(() => null),
    pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [user.address] }),
  ]);
  const short = () => new BadRequest(409, `not enough USDC: you have ${formatUsd(balance)}, this needs ${formatUsd(usdc)}, and there is not enough ETH to swap for it`);
  if (pref && tokenWord(pref) === 'ETH') {
    try {
      return await planEthSwap(env, user.address, usdc);
    } catch (err) {
      if (!(err instanceof BadRequest) || balance < usdc) throw balance < usdc && err instanceof BadRequest && err.status === 409 ? short() : err;
    }
  }
  if (balance >= usdc) return null;
  try {
    return await planEthSwap(env, user.address, usdc);
  } catch (err) {
    if (err instanceof BadRequest && err.status === 409) throw short();
    throw err;
  }
}

/** A swap a Privy session says it sent: from them, to a known Uniswap router or proxy, and mined. */
export async function checkSwapTx(env: Env, hash: unknown, owner: Hex, quoted?: unknown): Promise<EthSwap> {
  if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new BadRequest(400, 'swapHash must be a transaction hash');
  const pc = publicClient(env);
  const receipt = await pc.waitForTransactionReceipt({ hash: hash as Hex, timeout: 90_000, pollingInterval: 2_000 });
  if (!sentBy(receipt, owner)) throw new BadRequest(403, 'that swap was not sent by you');
  // A sponsored swap goes to the EntryPoint; the router call is inside the user operation, so
  // check the USDC moved to or from the owner instead of the transaction's `to`.
  const sponsored = isUserOpTx(receipt);
  if (!sponsored && (!receipt.to || !isAllowedSwapTarget(SEPOLIA.chainId, receipt.to))) throw new BadRequest(400, 'that transaction is not a Uniswap swap');
  if (sponsored && !usdcMovedFor(receipt.logs, owner)) throw new BadRequest(400, 'that transaction is not a Uniswap swap');
  if (receipt.status !== 'success') throw new BadRequest(409, `swap ${hash} reverted`);
  const q = (quoted && typeof quoted === 'object' ? quoted : {}) as Partial<EthSwap>;
  return {
    ethIn: typeof q.ethIn === 'string' && /^[0-9.]{1,24}$/.test(q.ethIn) ? q.ethIn : formatEth((await pc.getTransaction({ hash: hash as Hex })).value),
    usdcOut: typeof q.usdcOut === 'string' && /^\d{1,15}$/.test(q.usdcOut) ? q.usdcOut : '0',
    rateLabel: 'testnet rate',
    txHash: hash as Hex,
  };
}

/** GET /api/me balances (DATA=live). */
export async function balancesOf(env: Env, address: Hex): Promise<Balances | undefined> {
  try {
    const pc = publicClient(env);
    const [eth, usdc] = await Promise.all([
      pc.getBalance({ address }),
      pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    ]);
    return { eth: eth.toString(), usdc: usdc.toString() };
  } catch {
    return undefined;
  }
}

const transferAbi = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);

/** Did USDC move to or from `owner` in these logs? */
function usdcMovedFor(logs: Parameters<typeof parseEventLogs>[0]['logs'], owner: Hex): boolean {
  const o = owner.toLowerCase();
  return parseEventLogs({ abi: transferAbi, logs: logs.filter((l) => l.address.toLowerCase() === SEPOLIA.usdc.toLowerCase()) }).some(
    (l) => l.args.from.toLowerCase() === o || l.args.to.toLowerCase() === o,
  );
}

// ---- payment preference ------------------------------------------------------------------

function signedIn(request: Request, env: Env): { session: SessionPayload; user: Party } {
  const session = readSession(request, env);
  const user = session ? partyOf(session, env) : null;
  if (!session || !user) throw new BadRequest(401, 'sign in first');
  return { session, user };
}

const tokenWord = (p: PaymentPreference): 'USDC' | 'ETH' | 'other' =>
  p.token.toLowerCase() === NATIVE ? 'ETH' : p.token.toLowerCase() === SEPOLIA.usdc.toLowerCase() ? 'USDC' : 'other';

export function preferenceOf(env: Env, name: string): Promise<PaymentPreference> {
  return readPaymentPreference(publicClient(env), name, { universalResolver: SEPOLIA.universalResolver, chainId: SEPOLIA.chainId, usdc: SEPOLIA.usdc });
}

const setDataAbi = parseAbi(['function setData(bytes name, string key, bytes value)']);

/** The setData call for `name`'s own resolver, or why there is none. */
async function preferenceWrite(env: Env, name: string, value: Hex): Promise<{ call: Call | null; why?: string }> {
  const suffix = `.${SEPOLIA.ensParent}`;
  if (!name.endsWith(suffix)) return { call: null, why: 'only names under the network can be set here' };
  const reg = await registryState(env, name.slice(0, -suffix.length));
  if (/^0x0{40}$/i.test(reg.resolver)) return { call: null, why: 'your name has no resolver yet' };
  const data = encodeFunctionData({ abi: setDataAbi, functionName: 'setData', args: [dnsEncode(name), PAYMENT_PREFERENCE_KEY, value] });
  return { call: { to: reg.resolver, data, label: 'payment-preference' } };
}

/**
 * Who can write the record now, checked by eth_call so it follows whatever roles the resolver holds: the
 * person's own wallet (D63: the relayer gives its record rights up once a name is issued), else the relayer
 * (names issued before D63, until they are handed over).
 */
async function writerOf(env: Env, call: Call, owner: Hex): Promise<{ who: 'owner' | 'relayer' } | { why: string }> {
  const pc = publicClient(env);
  const can = async (from: Hex) =>
    pc.call({ account: from, to: call.to, data: call.data }).then(
      () => null,
      (err: unknown) => revertReason(err),
    );
  const ownErr = await can(owner);
  if (ownErr === null) return { who: 'owner' };
  if ((await can(relayerAccount(env).address)) === null) return { who: 'relayer' };
  return { why: `your wallet does not hold the role to write payment-preference on this name's resolver (${ownErr})` };
}

const entryFor = (token: 'USDC' | 'ETH'): Hex => (token === 'ETH' ? encodePaymentEntry(SEPOLIA.chainId) : encodePaymentEntry(SEPOLIA.chainId, SEPOLIA.usdc));

/** GET /api/me/payment-preference */
export async function getPaymentPreference(request: Request, env: Env): Promise<Response> {
  try {
    const { user } = signedIn(request, env);
    const pref = await preferenceOf(env, user.ensName);
    const write = await preferenceWrite(env, user.ensName, entryFor('ETH'));
    const w = write.call ? await writerOf(env, write.call, user.address) : { why: write.why ?? 'not writable' };
    const why = 'why' in w ? w.why : null;
    const body: PaymentPreferenceResponse = {
      name: user.ensName,
      token: tokenWord(pref),
      source: pref.source,
      raw: pref.raw,
      canWrite: why === null,
      ...(why ? { why } : {}),
    };
    return json(body);
  } catch (err) {
    return refusal(request, err);
  }
}

/** POST /api/me/payment-preference { token: "USDC" | "ETH" }: the relayer writes the record on the person's resolver. */
export async function setPaymentPreference(request: Request, env: Env): Promise<Response> {
  try {
    const { session, user } = signedIn(request, env);
    let body: { token?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      throw new BadRequest(400, 'expected a JSON body');
    }
    const token = typeof body.token === 'string' ? body.token.toUpperCase() : '';
    if (token !== 'USDC' && token !== 'ETH') throw new BadRequest(400, 'token must be USDC or ETH');
    const write = await preferenceWrite(env, user.ensName, entryFor(token));
    if (!write.call) throw new BadRequest(409, write.why ?? 'not writable');
    const w = await writerOf(env, write.call, user.address);
    if ('why' in w) throw new BadRequest(409, w.why);
    let hash: Hex;
    if (w.who === 'relayer') {
      hash = (await sendCalls(env, relayerAccount(env), [write.call]))[0]!.hash;
    } else if (session.k === 'test') {
      // A test person's Privy server wallet writes its own record (its policy allows its own resolver).
      await ensureWallet(env, testUserLabel(session.n), 'test-user', { resolver: write.call.to });
      hash = (await sendFrom(env, testUserLabel(session.n), [write.call]))[0]!.hash;
    } else {
      // A Privy person's embedded wallet writes it: the browser sends this step (sponsored, no pop-up).
      const steps: SignStep[] = [{ kind: 'transfer', to: write.call.to, data: write.call.data, label: `Write payment-preference = ${token} on ${user.ensName}` }];
      return json({ ok: true, name: user.ensName, token, steps });
    }
    const pref = await preferenceOf(env, user.ensName);
    return json({ ok: true, name: user.ensName, token: tokenWord(pref), source: pref.source, raw: pref.raw, txHash: hash });
  } catch (err) {
    return refusal(request, err);
  }
}

// ---- payout in the preferred token ---------------------------------------------------------

/** Remembers converted payouts so a second click sends nothing. */
function payoutNotes(env: Env, address: Hex) {
  return env.TX_SENDER.getByName(`payouts:${address.toLowerCase()}`);
}

interface WonBet {
  betId: bigint;
  payout: bigint;
}

/** The bet, if `who` won it: payout = pot less the bet's fee, as OddsBook paid it. */
export async function wonBet(env: Env, id: string, who: Hex): Promise<WonBet> {
  const betId = chainId(id, 'b');
  if (betId === null) throw new BadRequest(404, `no bet ${id}`);
  const b = await publicClient(env).readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [betId] });
  if (b.status === 0) throw new BadRequest(404, `no bet ${id}`);
  if (b.status !== 2) throw new BadRequest(409, b.status === 1 ? 'this bet is not settled yet' : 'this bet was refunded; your stake is back in USDC');
  const winner = b.outcome === 1 ? b.offerer : b.outcome === 2 ? b.taker : null;
  if (!winner || winner.toLowerCase() !== who.toLowerCase()) throw new BadRequest(403, 'only the winner can claim this payout');
  const pot = BigInt(b.offererStake) + BigInt(b.takerStake);
  return { betId, payout: pot - (pot * BigInt(b.feeBps)) / 10_000n };
}

/**
 * POST /api/bets/:id/payout. The winner of a settled bet gets the winnings in
 * the token their ENS name prefers: OddsBook already paid USDC at settlement
 * (or holds it as claimable), so this claims anything held and swaps the
 * payout into the preferred token through Uniswap. Test users: the Worker
 * sends; Privy: the answer has `steps` for the browser, which then POSTs
 * `{ hashes }` back so the payout is remembered.
 */
export async function betPayout(request: Request, env: Env, id: string): Promise<Response> {
  try {
    const { session, user } = signedIn(request, env);
    const pc = publicClient(env);
    const { betId, payout } = await wonBet(env, id, user.address);
    const pref = await preferenceOf(env, user.ensName);
    const token: 'USDC' | 'ETH' = tokenWord(pref) === 'ETH' ? 'ETH' : 'USDC';
    const notes = payoutNotes(env, user.address);
    const key = betKey(betId);
    const base = { ok: true as const, betId: key, payout: payout.toString(), token, name: user.ensName };

    const done = await notes.note(key);
    if (done && done !== 'pending') return json({ ...base, ...(JSON.parse(done) as object), done: true });

    let body: { hashes?: unknown; ethOut?: unknown } = {};
    const text = await request.text();
    if (text) {
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        throw new BadRequest(400, 'expected a JSON body');
      }
    }

    // A Privy session reporting the steps it sent.
    if (body.hashes !== undefined) {
      if (session.k !== 'privy') throw new BadRequest(400, 'only browser wallets report hashes');
      if (!Array.isArray(body.hashes) || body.hashes.length === 0 || body.hashes.length > 3) throw new BadRequest(400, 'hashes must list the transactions sent');
      const hashes = body.hashes as unknown[];
      for (const h of hashes) if (typeof h !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(h)) throw new BadRequest(400, 'hashes must be transaction hashes');
      const last = hashes.at(-1) as Hex;
      let ethOut: string | undefined;
      if (token === 'ETH') {
        await checkSwapTx(env, last, user.address);
        ethOut = typeof body.ethOut === 'string' && /^[0-9.]{1,24}$/.test(body.ethOut) ? body.ethOut : undefined;
      }
      const result = { txHashes: hashes as Hex[], ...(ethOut ? { ethOut, rateLabel: 'testnet rate' } : {}) };
      await notes.setNote(key, JSON.stringify(result));
      return json({ ...base, ...result });
    }

    const claimable = await pc.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claimable', args: [user.address] });
    let planned: Awaited<ReturnType<typeof payoutCalls>>;
    if (token === 'ETH') {
      const usdc = await pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [user.address] });
      if (usdc + claimable < payout) {
        throw new BadRequest(409, `your wallet holds ${formatUsd(usdc + claimable)} USDC, less than this bet's ${formatUsd(payout)} payout; it was already spent or converted`);
      }
    }
    try {
      planned = await payoutCalls(pc, tradingApi(env), user.address, { preference: token === 'ETH' ? pref : { ...pref, token: SEPOLIA.usdc }, amount: payout, claimable });
    } catch (err) {
      uniswapRefusal(err);
    }
    const ethOut = planned.quote ? formatEth(planned.quote.amountOut) : undefined;
    const extra = ethOut ? { ethOut, rateLabel: rateLabel(tradingApi(env)) } : {};

    if (planned.calls.length === 0) {
      // USDC preference and nothing held: OddsBook paid the winner in USDC at settlement.
      const result = { txHashes: [] as Hex[] };
      await notes.setNote(key, JSON.stringify(result));
      return json({ ...base, ...result });
    }

    if (session.k === 'test') {
      if (!(await notes.claimNote(key))) return json({ ...base, txHashes: [], done: true });
      try {
        const sent = await sendFrom(env, testUserLabel(session.n), planned.calls.map(toCall));
        const result = { txHashes: sent.map((s) => s.hash), ...extra };
        await notes.setNote(key, JSON.stringify(result));
        return json({ ...base, ...result } satisfies PayoutResponse);
      } catch (err) {
        await notes.clearNote(key);
        throw err;
      }
    }
    const steps = planned.calls.map((c) =>
      toStep(c, c.label === 'swap' ? (token === 'ETH' ? 'Swap USDC → ETH on Uniswap' : 'Swap on Uniswap') : STEP_LABEL[c.label]),
    );
    return json({ ...base, txHashes: [], steps, ...extra } satisfies PayoutResponse);
  } catch (err) {
    return refusal(request, err);
  }
}

function refusal(request: Request, err: unknown): Response {
  if (err instanceof BadRequest) return error(err.status, err.message);
  const msg = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ msg: 'uniswap live route failed', path: new URL(request.url).pathname, error: msg.slice(0, 400) }));
  return error(502, `that did not go through: ${msg.replace(/^.*failed: /, '').slice(0, 200)}`);
}

