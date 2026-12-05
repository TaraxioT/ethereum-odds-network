// Swap-then-bet and payout-in-preferred-token for accounts whose keys the Worker
// holds (house agents, user agents, test users). Framework-free: give it a viem
// WalletClient with an account, a PublicClient and a TradingApi. Every step waits
// for its receipt before the next, so a plain EOA works without EIP-5792.
import {
  encodeFunctionData,
  erc20Abi,
  type Account,
  type Address,
  type Chain,
  type Hash,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
} from 'viem';
import { oddsBookAbi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import type { Quote, TradingApi, TxRequest } from './client';
import { NATIVE } from './constants';
import { readPaymentPreference, type PaymentPreference } from './ensip31';
import { SwapFailed, UniswapBadResponse } from './errors';

export type Wallet = WalletClient<Transport, Chain, Account>;

export interface FlowContext {
  wallet: Wallet;
  publicClient: PublicClient;
  api: TradingApi;
  /** Defaults to the deployed Sepolia OddsBook. */
  oddsBook?: Address;
  /** Called after each transaction is mined; for logs. */
  onTx?: (step: string, hash: Hash, receipt: TransactionReceipt) => void;
}

/** OddsBook.OfferInput, as in core/abi.ts. */
export interface OfferInput {
  source: Address;
  params: `0x${string}`;
  offererStake: bigint;
  takerStake: bigint;
  expiresAt: bigint;
  deadline: bigint;
  duration: bigint;
  challengeTo: Address;
}

export interface SwapResult {
  hash: Hash;
  quote: Quote;
  /** USDC the wallet's balance rose by. */
  usdcReceived: bigint;
}

const bookOf = (ctx: FlowContext) => ctx.oddsBook ?? SEPOLIA.oddsBook;
const me = (ctx: FlowContext) => ctx.wallet.account.address;

async function mined(ctx: FlowContext, step: string, hash: Hash): Promise<TransactionReceipt> {
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash });
  ctx.onTx?.(step, hash, receipt);
  if (receipt.status !== 'success') throw new SwapFailed(`${step} reverted (${hash})`);
  return receipt;
}

/** Send one API-built call from the wallet. Gas is estimated by the node, never hard-coded. */
async function sendCall(ctx: FlowContext, step: string, tx: TxRequest): Promise<{ hash: Hash; receipt: TransactionReceipt }> {
  const hash = await ctx.wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value, account: ctx.wallet.account, chain: ctx.wallet.chain });
  return { hash, receipt: await mined(ctx, step, hash) };
}

/**
 * Send EIP-5792 style calls one by one from a plain EOA, waiting for each
 * receipt (the fallback when the wallet has no atomic `wallet_sendCalls`).
 */
export async function sendCallsSequentially(ctx: FlowContext, calls: TxRequest[], label = 'call'): Promise<Hash[]> {
  const hashes: Hash[] = [];
  for (const [i, c] of calls.entries()) hashes.push((await sendCall(ctx, `${label} ${i}`, c)).hash);
  return hashes;
}

async function usdcBalance(ctx: FlowContext, who: Address = me(ctx)): Promise<bigint> {
  return ctx.publicClient.readContract({ address: ctx.api.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
}

/** Approve exactly `amount` to `spender` if the current allowance is lower. Returns the tx hash or null. */
export async function approveIfNeeded(ctx: FlowContext, token: Address, spender: Address, amount: bigint): Promise<Hash | null> {
  const allowance = await ctx.publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [me(ctx), spender] });
  if (allowance >= amount) return null;
  const hash = await ctx.wallet.writeContract({
    address: token,
    abi: erc20Abi,
    functionName: 'approve',
    args: [spender, amount],
    account: ctx.wallet.account,
    chain: ctx.wallet.chain,
  });
  await mined(ctx, 'approve', hash);
  return hash;
}

/**
 * Make sure the wallet holds at least `usdcNeeded` USDC, swapping `tokenIn`
 * (ETH by default) for exactly the shortfall. Returns null if no swap was needed.
 */
export async function ensureUsdc(ctx: FlowContext, usdcNeeded: bigint, tokenIn: Address = NATIVE): Promise<SwapResult | null> {
  const before = await usdcBalance(ctx);
  if (before >= usdcNeeded) return null;
  const shortfall = usdcNeeded - before;
  const quote = await ctx.api.quoteExactUsdcOut({ tokenIn, usdcAmount: shortfall, swapper: me(ctx) });
  if (tokenIn.toLowerCase() !== NATIVE) {
    const approval = await ctx.api.checkApproval({ token: tokenIn, amount: quote.maxAmountIn, walletAddress: me(ctx) });
    if (approval) await approveIfNeeded(ctx, tokenIn, approval.spender, quote.maxAmountIn);
  }
  const tx = await ctx.api.buildSwap(quote, { permit2Disabled: true });
  const { hash } = await sendCall(ctx, 'swap to USDC', tx);
  const after = await usdcBalance(ctx);
  if (after - before < shortfall) {
    throw new SwapFailed(`swap ${hash} delivered ${after - before} USDC units, needed ${shortfall}`);
  }
  return { hash, quote, usdcReceived: after - before };
}

export interface SwapThenTakeResult {
  swap: SwapResult | null;
  approveHash: Hash | null;
  takeHash: Hash;
  betId: bigint;
}

/** Pay in ETH (or `tokenIn`), take `takerAmount` USDC of offer `offerId`. */
export async function swapThenTake(
  ctx: FlowContext,
  args: { offerId: bigint; takerAmount: bigint; tokenIn?: Address },
): Promise<SwapThenTakeResult> {
  const book = bookOf(ctx);
  const swap = await ensureUsdc(ctx, args.takerAmount, args.tokenIn);
  const approveHash = await approveIfNeeded(ctx, ctx.api.usdc, book, args.takerAmount);
  const { result: betId, request } = await ctx.publicClient.simulateContract({
    address: book,
    abi: oddsBookAbi,
    functionName: 'take',
    args: [args.offerId, args.takerAmount],
    account: ctx.wallet.account,
  });
  const takeHash = await ctx.wallet.writeContract({ ...request, chain: ctx.wallet.chain });
  await mined(ctx, 'take', takeHash);
  return { swap, approveHash, takeHash, betId };
}

export interface SwapThenPostResult {
  swap: SwapResult | null;
  approveHash: Hash | null;
  postHash: Hash;
  offerId: bigint;
}

/** Pay in ETH (or `tokenIn`), post an offer escrowing `input.offererStake` USDC. */
export async function swapThenPost(ctx: FlowContext, args: { input: OfferInput; tokenIn?: Address }): Promise<SwapThenPostResult> {
  const book = bookOf(ctx);
  const swap = await ensureUsdc(ctx, args.input.offererStake, args.tokenIn);
  const approveHash = await approveIfNeeded(ctx, ctx.api.usdc, book, args.input.offererStake);
  const { result: offerId, request } = await ctx.publicClient.simulateContract({
    address: book,
    abi: oddsBookAbi,
    functionName: 'postOffer',
    args: [args.input],
    account: ctx.wallet.account,
  });
  const postHash = await ctx.wallet.writeContract({ ...request, chain: ctx.wallet.chain });
  await mined(ctx, 'postOffer', postHash);
  return { swap, approveHash, postHash, offerId };
}

// ---- the same steps as calls, for senders that queue their own transactions ----------------
// The Worker's serialized sender (worker/live/tx.ts sendAs) and the browser's
// embedded wallet send calls one by one. These build the exact calls
// swapThenTake / swapThenPost / payoutInPreferred send, without sending them.

export interface PlannedCall extends TxRequest {
  /** "swap", "approve" or "claim", for logs and UI steps. */
  label: 'swap' | 'approve' | 'claim';
}

/**
 * The first step of swapThenTake / swapThenPost: a Uniswap swap from ETH to
 * exactly `usdcAmount` USDC for `swapper` (exact-output quote, no Permit2).
 */
export async function ethToUsdcCall(api: TradingApi, swapper: Address, usdcAmount: bigint): Promise<{ call: PlannedCall; quote: Quote }> {
  const quote = await api.quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount, swapper, permit2Disabled: true });
  const tx = await api.buildSwap(quote, { permit2Disabled: true });
  return { call: { to: tx.to, data: tx.data, value: tx.value, label: 'swap' }, quote };
}

/**
 * The calls payoutInPreferred sends: claim (if the contract holds a payout),
 * an exact USDC approval to the spender the API names (if the allowance is
 * short), then the swap of `amount` USDC into the preferred token. Empty when
 * the preference is USDC.
 */
export async function payoutCalls(
  publicClient: Pick<PublicClient, 'readContract'>,
  api: TradingApi,
  owner: Address,
  args: { preference: PaymentPreference; amount: bigint; claimable?: bigint; oddsBook?: Address },
): Promise<{ calls: PlannedCall[]; quote: Quote | null }> {
  const calls: PlannedCall[] = [];
  if ((args.claimable ?? 0n) > 0n) {
    calls.push({ to: args.oddsBook ?? SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'claim' }), value: 0n, label: 'claim' });
  }
  if (args.amount <= 0n || args.preference.token.toLowerCase() === api.usdc.toLowerCase()) return { calls, quote: null };
  const approval = await api.checkApproval({ token: api.usdc, amount: args.amount, walletAddress: owner });
  if (approval) {
    const allowance = await publicClient.readContract({ address: api.usdc, abi: erc20Abi, functionName: 'allowance', args: [owner, approval.spender] });
    if (allowance < args.amount) {
      calls.push({ to: api.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [approval.spender, args.amount] }), value: 0n, label: 'approve' });
    }
  }
  const quote = await api.quoteExactIn({ tokenIn: api.usdc, tokenOut: args.preference.token, amount: args.amount, swapper: owner, permit2Disabled: true });
  const tx = await api.buildSwap(quote, { permit2Disabled: true });
  if (approval && approval.spender.toLowerCase() !== tx.to.toLowerCase()) {
    throw new UniswapBadResponse(`approved spender ${approval.spender} differs from swap target ${tx.to}; not sending`);
  }
  calls.push({ to: tx.to, data: tx.data, value: tx.value, label: 'swap' });
  return { calls, quote };
}

export interface PayoutResult {
  claimHash: Hash | null;
  claimed: bigint;
  preference: PaymentPreference;
  /** USDC swapped (0 when the preference is USDC or there was nothing to pay). */
  usdcIn: bigint;
  swapHash: Hash | null;
  approveHash: Hash | null;
  /** Quoted output and the guaranteed minimum, in the output token's base units. */
  expectedOut: bigint;
  minOut: bigint;
}

/**
 * Claim any USDC OddsBook holds for the account, then swap the winnings into the
 * token the account's ENS name prefers (ENSIP-31). `amount` overrides how much
 * USDC to convert (for winnings paid straight to the wallet at settlement, which
 * is the usual case: OddsBook only credits `claimable` when a transfer fails).
 */
export async function payoutInPreferred(
  ctx: FlowContext,
  args: { ensName?: string; preference?: PaymentPreference; amount?: bigint; universalResolver?: Address },
): Promise<PayoutResult> {
  const book = bookOf(ctx);
  let claimHash: Hash | null = null;
  const claimable = await ctx.publicClient.readContract({ address: book, abi: oddsBookAbi, functionName: 'claimable', args: [me(ctx)] });
  if (claimable > 0n) {
    const { request } = await ctx.publicClient.simulateContract({ address: book, abi: oddsBookAbi, functionName: 'claim', account: ctx.wallet.account });
    claimHash = await ctx.wallet.writeContract({ ...request, chain: ctx.wallet.chain });
    await mined(ctx, 'claim', claimHash);
  }
  const preference =
    args.preference ??
    (args.ensName
      ? await readPaymentPreference(ctx.publicClient, args.ensName, {
          universalResolver: args.universalResolver ?? SEPOLIA.universalResolver,
          chainId: ctx.api.chainId,
          usdc: ctx.api.usdc,
        })
      : { token: ctx.api.usdc, source: 'default' as const, reason: 'unset' as const, raw: null });

  const usdcIn = args.amount ?? claimable;
  const base = { claimHash, claimed: claimable, preference, approveHash: null, swapHash: null, expectedOut: usdcIn, minOut: usdcIn };
  if (usdcIn === 0n || preference.token.toLowerCase() === ctx.api.usdc.toLowerCase()) return { ...base, usdcIn: 0n };

  // Approve first (exactly the amount, to the spender the API names), then quote,
  // so the quote is fresh when the swap is sent.
  const approval = await ctx.api.checkApproval({ token: ctx.api.usdc, amount: usdcIn, walletAddress: me(ctx) });
  const approveHash = approval ? await approveIfNeeded(ctx, ctx.api.usdc, approval.spender, usdcIn) : null;
  const quote = await ctx.api.quoteExactIn({ tokenIn: ctx.api.usdc, tokenOut: preference.token, amount: usdcIn, swapper: me(ctx), permit2Disabled: true });
  const tx = await ctx.api.buildSwap(quote, { permit2Disabled: true });
  if (approval && approval.spender.toLowerCase() !== tx.to.toLowerCase()) {
    throw new UniswapBadResponse(`approved spender ${approval.spender} differs from swap target ${tx.to}; not sending`);
  }
  const { hash: swapHash } = await sendCall(ctx, 'swap winnings', tx);
  return { ...base, usdcIn, approveHash, swapHash, expectedOut: quote.amountOut, minOut: quote.minAmountOut };
}
