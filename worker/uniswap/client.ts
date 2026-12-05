// Uniswap Trading API client: plain fetch, no framework, usable from the Worker
// and from Node scripts. One client paces its own requests under the key's
// 6 requests per second, shares identical in-flight requests, and backs off on
// 429 and 5xx. Every response is checked before anything is returned for signing.
import { decodeFunctionData, erc20Abi, isAddress, isHex, type Address, type Hex } from 'viem';
import {
  MAX_RETRIES,
  MIN_REQUEST_INTERVAL_MS,
  NATIVE,
  REQUEST_TIMEOUT_MS,
  ROUTER_VERSION,
  SEPOLIA_CHAIN_ID,
  SEPOLIA_USDC,
  TRADING_API_URL,
  isAllowedSpender,
  isAllowedSwapTarget,
} from './constants';
import { NoRouteFound, UniswapBadResponse, UniswapError, UniswapRateLimited, UniswapTimeout } from './errors';

export type DecisionOrigin = 'autonomous' | 'human_mediated';

export interface TradingApiOptions {
  apiKey: string;
  chainId?: number;
  usdc?: Address;
  baseUrl?: string;
  /** Injected for tests; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** `autonomous` for agents, `human_mediated` when a person confirms each swap. */
  decisionOrigin?: DecisionOrigin;
  minIntervalMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** A transaction as the API returns it, checked and with `value` as a bigint. */
export interface TxRequest {
  to: Address;
  data: Hex;
  value: bigint;
}

export interface SwapTx extends TxRequest {
  chainId: number;
  /** The API's gas limit, for reference; senders should still estimate. */
  gasLimit?: bigint;
}

/** The CLASSIC quote object, passed back unchanged to /swap and /swap_5792. */
export interface ClassicQuote {
  chainId: number;
  swapper: Address;
  tradeType: 'EXACT_INPUT' | 'EXACT_OUTPUT';
  input: { amount: string; token: Address; maximumAmount?: string };
  output: { amount: string; token: Address; recipient?: Address; minimumAmount?: string };
  slippage: number;
  routeString?: string;
  quoteId?: string;
  gasFee?: string;
  gasUseEstimate?: string;
  [key: string]: unknown;
}

export interface QuoteResponse {
  requestId?: string;
  routing: string;
  quote: ClassicQuote;
  permitData: unknown;
  [key: string]: unknown;
}

/** What our callers use: the raw response plus the amounts as bigints. */
export interface Quote {
  response: QuoteResponse;
  chainId: number;
  swapper: Address;
  tokenIn: Address;
  tokenOut: Address;
  tradeType: 'EXACT_INPUT' | 'EXACT_OUTPUT';
  /** Expected input. For exact output, send up to `maxAmountIn`. */
  amountIn: bigint;
  maxAmountIn: bigint;
  /** Expected output. For exact input, at least `minAmountOut` arrives. */
  amountOut: bigint;
  minAmountOut: bigint;
  routing: string;
  routeString?: string;
  /** Whether the quote was made in the no-Permit2 (proxy approval) mode; /swap must match. */
  permit2Disabled: boolean;
}

export interface Approval extends TxRequest {
  /** The contract the API wants approved (decoded from the calldata and checked). */
  spender: Address;
  amount: bigint;
}

export interface SwapBatch {
  chainId: number;
  from: Address;
  /** Calls for `wallet_sendCalls`; append the approve and OddsBook calls after them. */
  calls: TxRequest[];
}

interface ApiErrorBody {
  errorCode?: string;
  detail?: string;
  requestId?: string;
  message?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface QuoteExactUsdcOutArgs {
  tokenIn: Address;
  /** USDC base units (6 decimals) to receive exactly. */
  usdcAmount: bigint;
  swapper: Address;
  slippage?: number;
  permit2Disabled?: boolean;
}

export interface QuoteExactInArgs {
  tokenIn: Address;
  tokenOut: Address;
  /** Input base units to spend exactly. */
  amount: bigint;
  swapper: Address;
  slippage?: number;
  permit2Disabled?: boolean;
}

export type TradingApi = ReturnType<typeof createTradingApi>;

export function createTradingApi(options: TradingApiOptions) {
  if (!options.apiKey) throw new UniswapError('UNISWAP_API_KEY is not set');
  const chainId = options.chainId ?? SEPOLIA_CHAIN_ID;
  const usdc = options.usdc ?? SEPOLIA_USDC;
  const baseUrl = options.baseUrl ?? TRADING_API_URL;
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const minInterval = options.minIntervalMs ?? MIN_REQUEST_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  const sleep = options.sleep ?? defaultSleep;
  const agentInfo = JSON.stringify({
    integration_name: 'swap-integration',
    decision_origin: options.decisionOrigin ?? 'autonomous',
    version: '1.6.0',
  });

  // Pacing: each request starts at least `minInterval` after the previous one.
  let nextSlot = 0;
  const waitForSlot = async () => {
    const now = Date.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + minInterval;
    if (at > now) await sleep(at - now);
  };
  // Single flight: identical requests in progress share one answer.
  const inFlight = new Map<string, Promise<unknown>>();

  async function attempt(path: string, body: unknown, permit2Disabled: boolean): Promise<unknown> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-api-key': options.apiKey,
      'x-universal-router-version': ROUTER_VERSION,
      'x-agent-info': agentInfo,
    };
    if (permit2Disabled) headers['x-permit2-disabled'] = 'true';

    let lastError: UniswapError = new UniswapError(`${path}: no attempt made`);
    for (let tries = 0; tries <= maxRetries; tries++) {
      await waitForSlot();
      let res: Response;
      try {
        res = await doFetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        lastError = timedOut
          ? new UniswapTimeout(`Uniswap ${path} did not answer within ${timeoutMs} ms`)
          : new UniswapError(`Uniswap ${path} request failed: ${String(err)}`);
        await sleep(backoff(tries));
        continue;
      }
      const text = await res.text();
      let parsed: unknown = undefined;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        // fall through with parsed undefined
      }
      if (res.ok) {
        if (parsed === undefined || typeof parsed !== 'object' || parsed === null) {
          throw new UniswapBadResponse(`Uniswap ${path} returned a non-JSON body`, res.status);
        }
        return parsed;
      }
      const err = (parsed ?? {}) as ApiErrorBody;
      const detail = err.detail ?? err.message ?? text.slice(0, 200);
      if (res.status === 404 && err.errorCode === 'NoRouteFoundError') {
        throw new NoRouteFound(`No Uniswap route: ${detail}`, 404, err.errorCode, err.requestId);
      }
      if (res.status === 429) {
        lastError = new UniswapRateLimited(`Uniswap rate limit hit on ${path}`, 429, err.errorCode, err.requestId);
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(tries));
        continue;
      }
      if (res.status >= 500) {
        lastError =
          res.status === 504
            ? new UniswapTimeout(`Uniswap ${path} timed out upstream (504)`, 504, err.errorCode, err.requestId)
            : new UniswapError(`Uniswap ${path} failed (${res.status}): ${detail}`, res.status, err.errorCode, err.requestId);
        await sleep(backoff(tries));
        continue;
      }
      // 4xx other than 429: the request itself is wrong; retrying will not help.
      throw new UniswapError(
        `Uniswap ${path} rejected the request (${res.status} ${err.errorCode ?? ''}): ${detail}`,
        res.status,
        err.errorCode,
        err.requestId,
      );
    }
    throw lastError;
  }

  function post<T>(path: string, body: unknown, permit2Disabled: boolean): Promise<T> {
    const key = `${path}|${permit2Disabled}|${JSON.stringify(body)}`;
    const existing = inFlight.get(key);
    if (existing) return existing as Promise<T>;
    const p = attempt(path, body, permit2Disabled).finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p as Promise<T>;
  }

  async function quote(
    type: 'EXACT_INPUT' | 'EXACT_OUTPUT',
    tokenIn: Address,
    tokenOut: Address,
    amount: bigint,
    swapper: Address,
    slippage: number,
    permit2Disabled: boolean,
  ): Promise<Quote> {
    if (!isAddress(swapper)) throw new UniswapError(`swapper is not an address: ${swapper}`);
    if (amount <= 0n) throw new UniswapError('amount must be positive');
    const body = {
      type,
      amount: amount.toString(),
      tokenIn,
      tokenOut,
      tokenInChainId: String(chainId),
      tokenOutChainId: String(chainId),
      swapper,
      slippageTolerance: slippage,
    };
    const res = await post<QuoteResponse>('/quote', body, permit2Disabled);
    return toQuote(res, permit2Disabled);
  }

  function toQuote(res: QuoteResponse, permit2Disabled: boolean): Quote {
    if (!['CLASSIC', 'WRAP', 'UNWRAP'].includes(res.routing)) {
      throw new UniswapBadResponse(`Unsupported routing ${res.routing}: only on-chain (CLASSIC) swaps are used`);
    }
    const q = res.quote;
    if (!q?.input?.amount || !q.output?.amount) throw new UniswapBadResponse('Quote is missing input or output amounts');
    if (Number(q.chainId) !== chainId) throw new UniswapBadResponse(`Quote is for chain ${q.chainId}, expected ${chainId}`);
    const amountIn = BigInt(q.input.amount);
    const amountOut = BigInt(q.output.amount);
    return {
      response: res,
      chainId,
      swapper: q.swapper,
      tokenIn: q.input.token,
      tokenOut: q.output.token,
      tradeType: q.tradeType,
      amountIn,
      maxAmountIn: BigInt(q.input.maximumAmount ?? q.input.amount),
      amountOut,
      minAmountOut: BigInt(q.output.minimumAmount ?? q.output.amount),
      routing: res.routing,
      routeString: q.routeString,
      permit2Disabled,
    };
  }

  function checkTx(raw: { to?: string; data?: string; value?: string } | undefined, what: string): TxRequest {
    if (!raw || !raw.to || !isAddress(raw.to)) throw new UniswapBadResponse(`${what}: missing or invalid "to"`);
    if (!raw.data || !isHex(raw.data) || raw.data === '0x') {
      throw new UniswapBadResponse(`${what}: empty calldata (the quote may have expired; quote again)`);
    }
    let value: bigint;
    try {
      value = BigInt(raw.value ?? '0');
    } catch {
      throw new UniswapBadResponse(`${what}: invalid value ${raw.value}`);
    }
    return { to: raw.to, data: raw.data, value };
  }

  function checkSwapTarget(tx: TxRequest, what: string) {
    if (!isAllowedSwapTarget(chainId, tx.to)) {
      throw new UniswapBadResponse(`${what}: target ${tx.to} is not a known Universal Router or swap proxy`);
    }
  }

  return {
    chainId,
    usdc,

    /** Quote paying `tokenIn` (ETH by default elsewhere) for exactly `usdcAmount` USDC. */
    quoteExactUsdcOut({ tokenIn, usdcAmount, swapper, slippage = 1, permit2Disabled = true }: QuoteExactUsdcOutArgs) {
      return quote('EXACT_OUTPUT', tokenIn, usdc, usdcAmount, swapper, slippage, permit2Disabled);
    },

    /** Quote spending exactly `amount` of `tokenIn` for as much `tokenOut` as the route gives. */
    quoteExactIn({ tokenIn, tokenOut, amount, swapper, slippage = 1, permit2Disabled = true }: QuoteExactInArgs) {
      return quote('EXACT_INPUT', tokenIn, tokenOut, amount, swapper, slippage, permit2Disabled);
    },

    /**
     * The approval the API says the swapper needs for an ERC-20 input, or null.
     * The spender is decoded and must be a no-Permit2 proxy (or Permit2).
     */
    async checkApproval(args: { token: Address; amount: bigint; walletAddress: Address; permit2Disabled?: boolean }): Promise<Approval | null> {
      if (args.token.toLowerCase() === NATIVE) return null;
      const res = await post<{ approval: { to: string; data: string; value?: string } | null }>(
        '/check_approval',
        { walletAddress: args.walletAddress, token: args.token, amount: args.amount.toString(), chainId },
        args.permit2Disabled ?? true,
      );
      if (!res.approval) return null;
      const tx = checkTx(res.approval, 'check_approval');
      if (tx.to.toLowerCase() !== args.token.toLowerCase()) {
        throw new UniswapBadResponse(`check_approval: approval targets ${tx.to}, not the token ${args.token}`);
      }
      let spender: Address;
      let amount: bigint;
      try {
        const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data });
        if (decoded.functionName !== 'approve') throw new Error(decoded.functionName);
        [spender, amount] = decoded.args as readonly [Address, bigint];
      } catch {
        throw new UniswapBadResponse('check_approval: calldata is not an ERC-20 approve');
      }
      if (!isAllowedSpender(spender)) throw new UniswapBadResponse(`check_approval: unexpected spender ${spender}`);
      return { ...tx, spender, amount };
    },

    /** The transaction for a quote (POST /swap). Uses the quote's own Permit2 mode. */
    async buildSwap(q: Quote, opts: { permit2Disabled?: boolean } = {}): Promise<SwapTx> {
      const permit2Disabled = opts.permit2Disabled ?? q.permit2Disabled;
      if (permit2Disabled !== q.permit2Disabled) {
        throw new UniswapError('buildSwap: Permit2 mode must match the quote (quote again)');
      }
      if (!permit2Disabled && q.response.permitData) {
        throw new UniswapError('buildSwap: this quote needs a Permit2 signature; quote with permit2Disabled');
      }
      const res = await post<{ swap?: { to?: string; data?: string; value?: string; chainId?: number; gasLimit?: string } }>(
        '/swap',
        { quote: q.response.quote },
        permit2Disabled,
      );
      const tx = checkTx(res.swap, 'swap');
      checkSwapTarget(tx, 'swap');
      if (res.swap?.chainId !== undefined && Number(res.swap.chainId) !== chainId) {
        throw new UniswapBadResponse(`swap: chain ${res.swap.chainId}, expected ${chainId}`);
      }
      if (q.tokenIn.toLowerCase() === NATIVE && tx.value > q.maxAmountIn) {
        throw new UniswapBadResponse(`swap: value ${tx.value} exceeds the quoted maximum ${q.maxAmountIn}`);
      }
      return { ...tx, chainId, gasLimit: res.swap?.gasLimit ? BigInt(res.swap.gasLimit) : undefined };
    },

    /**
     * Calls for an EIP-5792 batch (POST /swap_5792). The caller appends its own
     * USDC approve and OddsBook call and sends them with `wallet_sendCalls`.
     * Note: /swap_5792 ignores x-permit2-disabled (FEEDBACK.md); use ETH input here.
     */
    async buildSwapBatch(q: Quote): Promise<SwapBatch> {
      const res = await post<{ from?: string; chainId?: number; calls?: { to?: string; data?: string; value?: string }[] }>(
        '/swap_5792',
        { quote: q.response.quote },
        q.permit2Disabled,
      );
      if (!Array.isArray(res.calls) || res.calls.length === 0) throw new UniswapBadResponse('swap_5792: no calls');
      const calls = res.calls.map((c, i) => checkTx(c, `swap_5792 call ${i}`));
      for (const [i, c] of calls.entries()) {
        const isApprove = c.data.slice(0, 10).toLowerCase() === '0x095ea7b3';
        if (isApprove) {
          if (c.to.toLowerCase() !== q.tokenIn.toLowerCase()) throw new UniswapBadResponse(`swap_5792 call ${i}: approve on an unexpected token`);
          const spender = `0x${c.data.slice(34, 74)}`;
          if (!isAllowedSpender(spender)) throw new UniswapBadResponse(`swap_5792 call ${i}: unexpected spender ${spender}`);
        } else {
          checkSwapTarget(c, `swap_5792 call ${i}`);
        }
      }
      if (res.chainId !== undefined && Number(res.chainId) !== chainId) {
        throw new UniswapBadResponse(`swap_5792: chain ${res.chainId}, expected ${chainId}`);
      }
      return { chainId, from: (res.from ?? q.swapper) as Address, calls };
    },
  };
}

/** Exponential backoff with jitter: ~250 ms, 500 ms, 1 s, 2 s … capped at 8 s. */
function backoff(tries: number): number {
  return Math.min(250 * 2 ** tries, 8_000) + Math.floor(Math.random() * 100);
}
