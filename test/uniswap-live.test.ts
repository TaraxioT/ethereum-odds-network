// S4g: Uniswap in the live product. pay=eth params, the public feed filter,
// get_odds matching the asked bet length, and the call builders the live
// paths send (swap before take/post; claim, approve and swap for payouts).
import { exports } from 'cloudflare:workers';
import { decodeFunctionData, erc20Abi, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import type { FeedResponse } from '../core/api';
import { formatEth } from '../core/money';
import { isPublicEvent } from '../core/public-events';
import type { Offer } from '../core/types';
import { DEADLINE_SLACK_MS, deadlineFits, rankOffers } from '../worker/mcp/odds';
import { checkPay, checkTake } from '../worker/live/params';
import { NATIVE, SEPOLIA_USDC, createTradingApi, ethToUsdcCall, payoutCalls, type PaymentPreference } from '../worker/uniswap';

const BASE = 'https://odds.test';
const MIN = 60_000;
const SWAPPER = '0x2B0e1A93B3a9a0D0da8f2f9d39c1b2bD4fc5D8E1';
const ROUTER = '0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b';
const LEGACY_PROXY = '0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9';
const BOOK = '0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363';

function mockApi(responses: unknown[]) {
  const urls: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    return new Response(JSON.stringify(next), { status: 200 });
  }) as typeof fetch;
  return { api: createTradingApi({ apiKey: 'k', fetch: fetchFn, minIntervalMs: 0, sleep: async () => {} }), urls };
}

const ethQuote = {
  routing: 'CLASSIC',
  permitData: null,
  quote: {
    chainId: 11155111,
    swapper: SWAPPER,
    tradeType: 'EXACT_OUTPUT',
    input: { amount: '42506669669940', token: NATIVE, maximumAmount: '43356803063338' },
    output: { amount: '2000000', token: SEPOLIA_USDC, minimumAmount: '2000000' },
    slippage: 1,
  },
};
const usdcQuote = {
  routing: 'CLASSIC',
  permitData: null,
  quote: {
    chainId: 11155111,
    swapper: SWAPPER,
    tradeType: 'EXACT_INPUT',
    input: { amount: '1980000', token: SEPOLIA_USDC },
    output: { amount: '42000000000000', token: NATIVE, minimumAmount: '41580000000000' },
    slippage: 1,
  },
};
const approval = (amount: bigint) => ({
  approval: { to: SEPOLIA_USDC, data: `0x095ea7b3${LEGACY_PROXY.slice(2).toLowerCase().padStart(64, '0')}${amount.toString(16).padStart(64, '0')}`, value: '0' },
});

describe('pay=eth params', () => {
  it('accepts pay usdc (default) and eth, and refuses anything else', () => {
    expect(checkTake({ amount: '2000000', pay: 'eth' })).toEqual({ amount: 2_000_000n, pay: 'eth' });
    expect(checkTake({ amount: '2000000' }).pay).toBe('usdc');
    expect(checkPay({ pay: null })).toBe('usdc');
    expect(() => checkPay({ pay: 'ETH' })).toThrow('usdc or eth');
    expect(() => checkTake({ amount: '2000000', pay: 'weth' })).toThrow('usdc or eth');
  });
});

describe('call builders for the live paths', () => {
  it('ethToUsdcCall: an exact-output swap to the router, value at most the quoted maximum', async () => {
    const m = mockApi([ethQuote, { swap: { to: ROUTER, data: '0x3593564c00', value: '0x276ecad85e2a', chainId: 11155111 } }]);
    const { call, quote } = await ethToUsdcCall(m.api, SWAPPER, 2_000_000n);
    expect(m.urls.map((u) => u.split('/v1')[1])).toEqual(['/quote', '/swap']);
    expect(call).toMatchObject({ to: ROUTER, label: 'swap' });
    expect(call.value).toBe(0x276ecad85e2an);
    expect(call.value <= quote.maxAmountIn).toBe(true);
    expect(formatEth(quote.amountIn)).toBe('0.000043');
  });

  it('payoutCalls: claim, exact approve to the proxy the API names, then the swap', async () => {
    const m = mockApi([approval(2n ** 256n - 1n), usdcQuote, { swap: { to: LEGACY_PROXY, data: '0xabcdef00', value: '0', chainId: 11155111 } }]);
    const reads = { readContract: async () => 0n } as never;
    const eth: PaymentPreference = { token: NATIVE, source: 'record', raw: '0x0001000003aa36a700' };
    const { calls, quote } = await payoutCalls(reads, m.api, SWAPPER, { preference: eth, amount: 1_980_000n, claimable: 5n, oddsBook: BOOK });
    expect(calls.map((c) => c.label)).toEqual(['claim', 'approve', 'swap']);
    expect(calls[0]!.to).toBe(BOOK);
    const approve = decodeFunctionData({ abi: erc20Abi, data: calls[1]!.data as Hex });
    // Exactly the payout, not the unlimited amount /check_approval suggests.
    expect(approve.args).toEqual([LEGACY_PROXY, 1_980_000n]);
    expect(calls[2]!.to).toBe(LEGACY_PROXY);
    expect(formatEth(quote!.amountOut)).toBe('0.000042');
  });

  it('payoutCalls: nothing to send when the name prefers USDC and nothing is held', async () => {
    const m = mockApi([]);
    const usdc: PaymentPreference = { token: SEPOLIA_USDC, source: 'default', reason: 'unset', raw: '0x' };
    const { calls, quote } = await payoutCalls({ readContract: async () => 0n } as never, m.api, SWAPPER, { preference: usdc, amount: 1_980_000n, claimable: 0n });
    expect(calls).toEqual([]);
    expect(quote).toBeNull();
    expect(m.urls).toEqual([]);
  });

  it('payoutCalls: no approve when the allowance already covers it', async () => {
    const m = mockApi([approval(1_980_000n), usdcQuote, { swap: { to: LEGACY_PROXY, data: '0xabcdef00', value: '0', chainId: 11155111 } }]);
    const eth: PaymentPreference = { token: NATIVE, source: 'record', raw: '0x0001000003aa36a700' };
    const { calls } = await payoutCalls({ readContract: async () => 10_000_000n } as never, m.api, SWAPPER, { preference: eth, amount: 1_980_000n });
    expect(calls.map((c) => c.label)).toEqual(['swap']);
  });
});

describe('formatEth', () => {
  it('keeps two significant digits', () => {
    expect(formatEth(42_506_669_669_940n)).toBe('0.000043');
    expect(formatEth('500000000000000000')).toBe('0.5');
    expect(formatEth(0n)).toBe('0');
    expect(formatEth(2_500_000_000_000_000_000n)).toBe('2.5');
  });
});

describe('the public feed', () => {
  it('hides keeper attempts and agents’ internal errors', () => {
    expect(isPublicEvent({ type: 'keeper.attempt', data: { betId: 'b-1', action: 'settle', ok: true } })).toBe(false);
    expect(isPublicEvent({ type: 'agent.action', data: { agent: 'pairs.odds-zzcvgh.eth', action: 'error', reason: 'replace o-3 failed: OfferClosed' } })).toBe(false);
    expect(isPublicEvent({ type: 'agent.action', data: { agent: 'pairs.odds-zzcvgh.eth', action: 'post', reason: 'Posted SOL beats ETH (o-4).' } })).toBe(true);
    expect(isPublicEvent({ type: 'follow', data: { from: 'a', to: 'b' } })).toBe(true);
  });

  it('GET /api/feed leaves them out; ?all=1 keeps them', async () => {
    await exports.default.fetch(`${BASE}/dev/reset`, { method: 'POST' });
    const pub = (await (await exports.default.fetch(`${BASE}/api/feed?limit=200`)).json()) as FeedResponse;
    expect(pub.events.length).toBeGreaterThan(0);
    expect(pub.events.some((e) => e.type === 'keeper.attempt')).toBe(false);
    const all = (await (await exports.default.fetch(`${BASE}/api/feed?limit=200&all=1`)).json()) as FeedResponse;
    expect(all.events.some((e) => e.type === 'keeper.attempt')).toBe(true);
    // The limit still holds after filtering.
    const few = (await (await exports.default.fetch(`${BASE}/api/feed?limit=3`)).json()) as FeedResponse;
    expect(few.events).toHaveLength(3);
  });
});

describe('get_odds matches the asked bet length', () => {
  const now = 1_800_000_000_000;
  const h2h = { template: 'head-to-head' as const, a: 'ETH/USD', b: 'SOL/USD' };
  const mk = (id: string, minutes: number): Offer => ({
    id,
    template: 'head-to-head',
    params: h2h,
    offerer: { ensName: 'pairs.odds-zzcvgh.eth', address: '0x00000000000000000000000000000000000000aa', kind: 'agent' },
    offererStake: '2000000',
    takerStake: '2000000',
    deadline: now + minutes * MIN,
    expiresAt: now + 2 * MIN,
    status: 'open',
    createdAt: now,
  });

  it('keeps offers within 5 minutes of the asked length', () => {
    expect(DEADLINE_SLACK_MS).toBe(5 * MIN);
    expect(deadlineFits(now + 30 * MIN, now, 60)).toBe(false);
    expect(deadlineFits(now + 56 * MIN, now, 60)).toBe(true);
    expect(deadlineFits(now + 66 * MIN, now, 60)).toBe(false);
    expect(rankOffers([mk('o-30', 30), mk('o-60', 60.25)], h2h, now, { minutes: 60 }).map((o) => o.id)).toEqual(['o-60']);
    expect(rankOffers([mk('o-30', 30)], h2h, now, { minutes: 60 })).toEqual([]);
  });

  it('asks the house for the asked length when the book has none (fixtures)', async () => {
    await exports.default.fetch(`${BASE}/dev/reset`, { method: 'POST' });
    // Ask for a length nothing on the fixture book has.
    const res = await exports.default.fetch(`${BASE}/api/v1/odds?template=head-to-head&a=SOL/USD&b=ETH/USD&minutes=47`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { best: { source: string; deadline: string; offerId: string } | null };
    expect(body.best?.source).toBe('quote');
    const offer = (await (await exports.default.fetch(`${BASE}/api/offers/${body.best!.offerId}`)).json()) as { offer: Offer; now: number };
    expect(Math.abs(offer.offer.deadline - (offer.now + 47 * MIN))).toBeLessThanOrEqual(5 * MIN);
  });
});
