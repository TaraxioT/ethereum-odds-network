// GET /api/uniswap/quote?usdc=<units>&tokenIn=ETH&swapper=0x..
// How much of `tokenIn` buys exactly `usdc` USDC base units, and the calls that
// do it (EIP-5792 batch from /swap_5792). The web app appends its USDC approve
// and OddsBook call. On Sepolia the rate is a testnet rate, never a price.
import { isAddress, type Address } from 'viem';
import { error, json } from '../http';
import { createTradingApi, type TradingApi } from './client';
import { NATIVE } from './constants';
import { NoRouteFound, UniswapError, UniswapRateLimited, UniswapTimeout } from './errors';

/** OddsBook's per-bet pot cap is $100, so no stake swap needs more. */
const MAX_USDC_UNITS = 100_000_000n;

export async function getUniswapQuote(
  req: Request,
  env: Env,
  makeApi: (env: Env) => TradingApi = (e) => createTradingApi({ apiKey: e.UNISWAP_API_KEY, decisionOrigin: 'human_mediated' }),
): Promise<Response> {
  const url = new URL(req.url);
  const usdcParam = url.searchParams.get('usdc') ?? '';
  const tokenParam = url.searchParams.get('tokenIn') ?? 'ETH';
  const swapper = url.searchParams.get('swapper') ?? '';

  if (!/^[0-9]{1,12}$/.test(usdcParam) || BigInt(usdcParam) === 0n) {
    return error(400, 'usdc must be a positive whole number of USDC base units (6 decimals)');
  }
  const usdc = BigInt(usdcParam);
  if (usdc > MAX_USDC_UNITS) return error(400, `usdc must be at most ${MAX_USDC_UNITS} (the $100 pot cap)`);
  if (!isAddress(swapper)) return error(400, 'swapper must be a 0x address');
  // Only ETH for now: /swap_5792 ignores x-permit2-disabled, and its ERC-20 batch
  // (approve Permit2, then the router) is unproven without a Permit2 signature.
  if (tokenParam.toUpperCase() !== 'ETH' && tokenParam.toLowerCase() !== NATIVE) {
    return error(400, 'tokenIn must be ETH (other tokens are not supported yet)');
  }
  const tokenIn: Address = NATIVE;
  if (!env.UNISWAP_API_KEY) return error(503, 'Uniswap is not configured');

  const api = makeApi(env);
  try {
    const quote = await api.quoteExactUsdcOut({ tokenIn, usdcAmount: usdc, swapper });
    const batch = await api.buildSwapBatch(quote);
    const testnet = api.chainId !== 1;
    return json({
      ok: true,
      chainId: api.chainId,
      rateLabel: testnet ? 'testnet rate' : 'market rate',
      note: testnet
        ? 'Sepolia pools are not priced like mainnet. This amount is only what the testnet pool asks; it is not a price.'
        : undefined,
      tokenIn,
      usdcOut: usdc.toString(),
      amountIn: quote.amountIn.toString(),
      maxAmountIn: quote.maxAmountIn.toString(),
      routing: quote.routing,
      route: quote.routeString,
      quoteId: quote.response.quote.quoteId,
      // Quotes go stale fast; fetch a new one if the person waits longer than this.
      freshForSeconds: 30,
      calls: batch.calls.map((c) => ({ to: c.to, data: c.data, value: c.value.toString() })),
    });
  } catch (err) {
    if (err instanceof NoRouteFound) return error(404, err.message);
    if (err instanceof UniswapRateLimited) return error(429, 'Uniswap is busy; try again in a few seconds');
    if (err instanceof UniswapTimeout) return error(504, err.message);
    if (err instanceof UniswapError) return error(502, err.message);
    throw err;
  }
}
