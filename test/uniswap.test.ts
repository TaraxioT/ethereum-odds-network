import { exports } from 'cloudflare:workers';
import { encodeFunctionData, erc20Abi, maxUint256, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  NATIVE,
  NoRouteFound,
  SEPOLIA_USDC,
  UniswapBadResponse,
  UniswapError,
  UniswapRateLimited,
  createTradingApi,
  decodePaymentPreference,
  encodePaymentEntry,
  preferenceFromRecord,
  preferredTokenOn,
} from '../worker/uniswap';
import { getUniswapQuote } from '../worker/uniswap/rest';

const SWAPPER = '0x2B0e1A93B3a9a0D0da8f2f9d39c1b2bD4fc5D8E1';
const ROUTER = '0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b';
const LEGACY_PROXY = '0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9';

// Trimmed from a live Sepolia response (5 Dec 2026): ETH -> exactly 2 USDC.
const quoteBody = {
  requestId: 'r1',
  routing: 'CLASSIC',
  permitData: null,
  permitTransaction: null,
  quote: {
    chainId: 11155111,
    swapper: SWAPPER,
    tradeType: 'EXACT_OUTPUT',
    input: { amount: '42506669669940', token: NATIVE, maximumAmount: '43356803063338' },
    output: { amount: '2000000', token: SEPOLIA_USDC, recipient: SWAPPER, minimumAmount: '2000000' },
    slippage: 2,
    routeString: '[v4] 100.00% = [0.05%]',
    quoteId: 'q1',
  },
};
const swapBody = { requestId: 'r2', swap: { to: ROUTER, from: SWAPPER, data: '0x3593564c00', value: '0x276ecad85e2a', chainId: 11155111, gasLimit: '324096' } };

interface Call {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function mockFetch(responses: Array<{ status?: number; body: unknown; headers?: Record<string, string> } | Error>) {
  const calls: Call[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    if (next instanceof Error) throw next;
    return new Response(typeof next.body === 'string' ? next.body : JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: next.headers,
    });
  };
  return { fn: fn as typeof fetch, calls };
}

const api = (fetchFn: typeof fetch) =>
  createTradingApi({ apiKey: 'test-key', fetch: fetchFn, minIntervalMs: 0, sleep: async () => {} });

describe('Trading API client', () => {
  it('quotes exact USDC out with the right body and headers', async () => {
    const m = mockFetch([{ body: quoteBody }]);
    const q = await api(m.fn).quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: 2_000_000n, swapper: SWAPPER });
    expect(m.calls[0]!.url).toBe('https://trade-api.gateway.uniswap.org/v1/quote');
    expect(m.calls[0]!.body).toMatchObject({
      type: 'EXACT_OUTPUT',
      amount: '2000000',
      tokenIn: NATIVE,
      tokenOut: SEPOLIA_USDC,
      tokenInChainId: '11155111',
      tokenOutChainId: '11155111',
      swapper: SWAPPER,
    });
    expect(m.calls[0]!.headers['x-api-key']).toBe('test-key');
    expect(m.calls[0]!.headers['x-permit2-disabled']).toBe('true');
    expect(m.calls[0]!.headers['x-universal-router-version']).toBe('2.0');
    expect(JSON.parse(m.calls[0]!.headers['x-agent-info']!)).toMatchObject({ decision_origin: 'autonomous' });
    expect(q.amountIn).toBe(42506669669940n);
    expect(q.maxAmountIn).toBe(43356803063338n);
    expect(q.amountOut).toBe(2_000_000n);
    expect(q.permit2Disabled).toBe(true);
  });

  it('quotes exact input both ways', async () => {
    const body = structuredClone(quoteBody);
    body.quote.tradeType = 'EXACT_INPUT';
    const m = mockFetch([{ body }]);
    await api(m.fn).quoteExactIn({ tokenIn: SEPOLIA_USDC, tokenOut: NATIVE, amount: 5_000_000n, swapper: SWAPPER });
    expect(m.calls[0]!.body).toMatchObject({ type: 'EXACT_INPUT', amount: '5000000', tokenIn: SEPOLIA_USDC, tokenOut: NATIVE });
  });

  it('builds the swap from {quote} and checks the target', async () => {
    const m = mockFetch([{ body: quoteBody }, { body: swapBody }]);
    const a = api(m.fn);
    const q = await a.quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: 2_000_000n, swapper: SWAPPER });
    const tx = await a.buildSwap(q, { permit2Disabled: true });
    expect(m.calls[1]!.url).toMatch(/\/swap$/);
    expect(m.calls[1]!.body).toEqual({ quote: quoteBody.quote });
    expect(m.calls[1]!.headers['x-permit2-disabled']).toBe('true');
    expect(tx).toMatchObject({ to: ROUTER, data: '0x3593564c00', value: 0x276ecad85e2an, chainId: 11155111, gasLimit: 324096n });
  });

  it('refuses a swap to an unknown contract, empty calldata, or value above the quote', async () => {
    for (const swap of [
      { ...swapBody.swap, to: '0x1111111111111111111111111111111111111111' },
      { ...swapBody.swap, data: '0x' },
      { ...swapBody.swap, value: '0x' + (43356803063338n + 1n).toString(16) },
    ]) {
      const m = mockFetch([{ body: quoteBody }, { body: { swap } }]);
      const a = api(m.fn);
      const q = await a.quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: 2_000_000n, swapper: SWAPPER });
      await expect(a.buildSwap(q)).rejects.toBeInstanceOf(UniswapBadResponse);
    }
  });

  it('refuses a Permit2 mode mismatch and UniswapX routing', async () => {
    const m = mockFetch([{ body: quoteBody }, { body: { ...quoteBody, routing: 'DUTCH_V2' } }]);
    const a = api(m.fn);
    const q = await a.quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: 2_000_000n, swapper: SWAPPER });
    await expect(a.buildSwap(q, { permit2Disabled: false })).rejects.toBeInstanceOf(UniswapError);
    await expect(a.quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: 1n, swapper: SWAPPER })).rejects.toBeInstanceOf(UniswapBadResponse);
  });

  it('maps NoRouteFoundError to NoRouteFound without retrying', async () => {
    const m = mockFetch([{ status: 404, body: { errorCode: 'NoRouteFoundError', detail: 'No route with sufficient liquidity was found for this pair.' } }]);
    const err = await api(m.fn)
      .quoteExactIn({ tokenIn: SEPOLIA_USDC, tokenOut: '0x1111111111111111111111111111111111111111', amount: 1n, swapper: SWAPPER })
      .catch((e) => e);
    expect(err).toBeInstanceOf(NoRouteFound);
    expect(err.message).toMatch(/No Uniswap route/);
    expect(m.calls).toHaveLength(1);
  });

  it('does not retry a 400 and says why', async () => {
    const m = mockFetch([{ status: 400, body: { errorCode: 'RequestValidationError', detail: '"swapper" is required' } }]);
    const err = await api(m.fn).quoteExactIn({ tokenIn: NATIVE, tokenOut: SEPOLIA_USDC, amount: 1n, swapper: SWAPPER }).catch((e) => e);
    expect(err).toBeInstanceOf(UniswapError);
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/swapper/);
    expect(m.calls).toHaveLength(1);
  });

  it('backs off on 429 and 5xx, then succeeds', async () => {
    const m = mockFetch([
      { status: 429, body: { errorCode: 'Ratelimited' } },
      { status: 500, body: { errorCode: 'InternalError' } },
      new Error('socket hang up'),
      { body: quoteBody },
    ]);
    const q = await api(m.fn).quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: 2_000_000n, swapper: SWAPPER });
    expect(q.amountOut).toBe(2_000_000n);
    expect(m.calls).toHaveLength(4);
  });

  it('gives up with UniswapRateLimited after the retries', async () => {
    const m = mockFetch(Array.from({ length: 5 }, () => ({ status: 429, body: {} })));
    await expect(api(m.fn).quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: 1n, swapper: SWAPPER })).rejects.toBeInstanceOf(UniswapRateLimited);
    expect(m.calls).toHaveLength(5);
  });

  it('shares one request between identical concurrent calls', async () => {
    const m = mockFetch([{ body: quoteBody }]);
    const a = api(m.fn);
    const args = { tokenIn: NATIVE, usdcAmount: 2_000_000n, swapper: SWAPPER } as const;
    const [x, y] = await Promise.all([a.quoteExactUsdcOut(args), a.quoteExactUsdcOut(args)]);
    expect(x.amountIn).toBe(y.amountIn);
    expect(m.calls).toHaveLength(1);
  });

  it('decodes and checks the approval spender', async () => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [LEGACY_PROXY, maxUint256] });
    const m = mockFetch([
      { body: { approval: { to: SEPOLIA_USDC, from: SWAPPER, data, value: '0x00', chainId: 11155111 } } },
      { body: { approval: null } },
      { body: { approval: { to: SEPOLIA_USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [SWAPPER, 1n] }) } } },
    ]);
    const a = api(m.fn);
    const args = { token: SEPOLIA_USDC, amount: 5_000_000n, walletAddress: SWAPPER } as const;
    const ap = await a.checkApproval(args);
    expect(ap?.spender).toBe(LEGACY_PROXY);
    expect(ap?.amount).toBe(maxUint256);
    expect(m.calls[0]!.body).toEqual({ walletAddress: SWAPPER, token: SEPOLIA_USDC, amount: '5000000', chainId: 11155111 });
    expect(await a.checkApproval({ ...args, amount: 1n })).toBeNull();
    await expect(a.checkApproval({ ...args, amount: 2n })).rejects.toBeInstanceOf(UniswapBadResponse);
    expect(await a.checkApproval({ ...args, token: NATIVE })).toBeNull();
  });

  it('returns /swap_5792 calls and checks each one', async () => {
    const m = mockFetch([
      { body: quoteBody },
      { body: { from: SWAPPER, chainId: 11155111, calls: [{ to: ROUTER, data: '0x3593564c00', value: '0x276ecad85e2a' }] } },
      { body: { calls: [{ to: '0x1111111111111111111111111111111111111111', data: '0xdeadbeef', value: '0x0' }] } },
    ]);
    const a = api(m.fn);
    const q = await a.quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: 2_000_000n, swapper: SWAPPER });
    const batch = await a.buildSwapBatch(q);
    expect(m.calls[1]!.url).toMatch(/\/swap_5792$/);
    expect(batch.calls).toEqual([{ to: ROUTER, data: '0x3593564c00', value: 0x276ecad85e2an }]);
    await expect(a.buildSwapBatch(q)).rejects.toBeInstanceOf(UniswapBadResponse);
  });
});

describe('ENSIP-31 payment-preference', () => {
  const SEPOLIA = 11155111;
  // The ENSIP-31 example record: USDC on Ethereum, USDC on Base, native ETH on Ethereum.
  const example =
    '0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100' as Hex;

  it('decodes the ENSIP-31 example', () => {
    const entries = decodePaymentPreference(example)!;
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ chainType: 0, chainId: 1, address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' });
    expect(entries[1]).toMatchObject({ chainId: 8453, address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' });
    expect(entries[2]).toMatchObject({ chainId: 1, address: null });
    expect(preferredTokenOn(entries, 1)).toBe('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48');
    expect(preferredTokenOn(entries, SEPOLIA)).toBeNull();
  });

  it('encodes entries that decode back (Sepolia native and token)', () => {
    expect(encodePaymentEntry(SEPOLIA)).toBe('0x0001000003aa36a700');
    expect(encodePaymentEntry(1, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48')).toBe('0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48');
    // The house agent's live record (MockUSDC on Sepolia).
    const house = '0x0001000003aa36a714240b0316df57887dbbe58b586508b19e633a14aa' as Hex;
    expect(preferredTokenOn(decodePaymentPreference(house)!, SEPOLIA)).toBe('0x240b0316df57887dbbe58b586508b19e633a14aa');
    expect(preferredTokenOn(decodePaymentPreference(encodePaymentEntry(SEPOLIA))!, SEPOLIA)).toBe(NATIVE);
  });

  it('uses the earliest entry for the chain', () => {
    const rec = `${encodePaymentEntry(1)}${encodePaymentEntry(SEPOLIA).slice(2)}${encodePaymentEntry(SEPOLIA, SEPOLIA_USDC).slice(2)}` as Hex;
    expect(preferenceFromRecord(rec, SEPOLIA, SEPOLIA_USDC)).toMatchObject({ token: NATIVE, source: 'record' });
  });

  it('treats an empty record as no preference (USDC)', () => {
    expect(decodePaymentPreference('0x')).toEqual([]);
    expect(preferenceFromRecord('0x', SEPOLIA, SEPOLIA_USDC)).toMatchObject({ token: SEPOLIA_USDC, source: 'default', reason: 'unset' });
  });

  it('ignores the whole record when any entry is malformed', () => {
    const good = encodePaymentEntry(SEPOLIA).slice(2);
    const malformed: Record<string, Hex> = {
      truncatedHeader: '0x000100',
      wrongVersion: '0x0002000003aa36a700',
      zeroChainRef: '0x00010000000014a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      chainRefPastEnd: '0x0001000009aa36a7',
      missingAddrLen: '0x0001000003aa36a7',
      addressPastEnd: '0x0001000003aa36a714240b0316df57',
      evmAddressWrongLength: '0x0001000003aa36a70a240b0316df57887dbbe58b',
      leadingZeroChainId: '0x000100000400aa36a700',
      oddHex: '0x0001000003aa36a70',
      notHex: '0xzz',
      goodThenTrailingByte: `0x${good}00`,
      goodThenBadVersion: `0x${good}0002000003aa36a700`,
    };
    for (const [label, rec] of Object.entries(malformed)) {
      expect(decodePaymentPreference(rec), label).toBeNull();
      expect(preferenceFromRecord(rec, SEPOLIA, SEPOLIA_USDC), label).toMatchObject({ token: SEPOLIA_USDC, source: 'default', reason: 'malformed' });
    }
  });

  it('keeps entries for other chain types without using them', () => {
    // A Solana-style entry (chain type 0x0002, 32-byte ref, 32-byte address) is valid but not ours.
    const sol = `0x00010002 20${'11'.repeat(32)}20${'22'.repeat(32)}`.replace(' ', '') as Hex;
    const entries = decodePaymentPreference(sol)!;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.chainId).toBeUndefined();
    expect(preferenceFromRecord(sol, SEPOLIA, SEPOLIA_USDC)).toMatchObject({ source: 'default', reason: 'no-entry-for-chain' });
  });
});

describe('GET /api/uniswap/quote', () => {
  const BASE = 'http://example.com/api/uniswap/quote';

  it('validates its query', async () => {
    for (const q of ['usdc=0&swapper=' + SWAPPER, 'usdc=1.5&swapper=' + SWAPPER, 'usdc=100000001&swapper=' + SWAPPER, 'usdc=1000000&swapper=nope', `usdc=1000000&swapper=${SWAPPER}&tokenIn=DOGE`, `usdc=1000000&swapper=${SWAPPER}&tokenIn=${SEPOLIA_USDC}`]) {
      const res = await exports.default.fetch(`${BASE}?${q}`);
      expect(res.status, q).toBe(400);
    }
  });

  it('is 503 without an API key', async () => {
    const res = await getUniswapQuote(new Request(`${BASE}?usdc=1000000&swapper=${SWAPPER}`), { UNISWAP_API_KEY: '' } as Env);
    expect(res.status).toBe(503);
  });

  it('returns the amount in and the batch calls, labelled as a testnet rate', async () => {
    const m = mockFetch([
      { body: quoteBody },
      { body: { from: SWAPPER, chainId: 11155111, calls: [{ to: ROUTER, data: '0x3593564c00', value: '0x276ecad85e2a' }] } },
    ]);
    const res = await getUniswapQuote(new Request(`${BASE}?usdc=2000000&tokenIn=ETH&swapper=${SWAPPER}`), { UNISWAP_API_KEY: 'k' } as Env, () => api(m.fn));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      chainId: 11155111,
      rateLabel: 'testnet rate',
      tokenIn: NATIVE,
      usdcOut: '2000000',
      amountIn: '42506669669940',
      maxAmountIn: '43356803063338',
      calls: [{ to: ROUTER, data: '0x3593564c00', value: String(0x276ecad85e2an) }],
    });
    expect(String(body.note)).toMatch(/not a price/);
  });

  it('maps no route to 404', async () => {
    const m = mockFetch([{ status: 404, body: { errorCode: 'NoRouteFoundError', detail: 'none' } }]);
    const res = await getUniswapQuote(new Request(`${BASE}?usdc=2000000&swapper=${SWAPPER}`), { UNISWAP_API_KEY: 'k' } as Env, () => api(m.fn));
    expect(res.status).toBe(404);
  });
});
