import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { BetResponse, BoardResponse, FeedResponse, MeResponse, OfferResponse, TakeResponse } from '../core/api';
import { isMarketOpen } from '../core/feeds';

const BASE = 'http://example.com';
const fetchApi = (path: string, init?: RequestInit) => exports.default.fetch(`${BASE}${path}`, init);

async function login(n: number): Promise<string> {
  const res = await fetchApi(`/dev/login?as=${n}&next=/bet/b-2001`, { redirect: 'manual' });
  expect(res.status).toBe(302);
  expect(res.headers.get('location')).toBe('/bet/b-2001');
  const cookie = res.headers.get('set-cookie')!;
  expect(cookie).toMatch(/HttpOnly/);
  return cookie.split(';')[0]!;
}

const post = (path: string, cookie: string | null, body: unknown) =>
  fetchApi(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

describe('fixtures actions', () => {
  let maya = '';
  let leo = '';
  beforeAll(async () => {
    expect((await fetchApi('/dev/reset', { method: 'POST' })).status).toBe(200);
    maya = await login(1);
    leo = await login(2);
  });

  it('signs in fixture users with /dev/login', async () => {
    const me = (await (await fetchApi('/api/me', { headers: { cookie: maya } })).json()) as MeResponse;
    expect(me.user?.ensName).toBe('maya.odds-zzcvgh.eth');
    expect(me.testLogin).toBe(true);
    const anon = (await (await fetchApi('/api/me')).json()) as MeResponse;
    expect(anon.user).toBeNull();
    expect((await fetchApi('/dev/login?as=99', { redirect: 'manual' })).status).toBe(400);
    const evil = await fetchApi('/dev/login?as=1&next=//evil.example', { redirect: 'manual' });
    expect(evil.headers.get('location')).toBe('/');
  });

  it('refuses writes without a session', async () => {
    expect((await post('/api/offers/o-1001/take', null, { amount: '2000000', pay: 'usdc' })).status).toBe(401);
  });

  it('takes an offer in part, then in full, and logs offer.taken', async () => {
    const half = await post('/api/offers/o-1001/take', leo, { amount: '1000000', pay: 'eth' });
    expect(half.status).toBe(201);
    const t1 = (await half.json()) as TakeResponse;
    expect(t1.bet.taker.ensName).toBe('leo.odds-zzcvgh.eth');
    expect(t1.bet.offer.takerStake).toBe('1000000');
    expect(t1.bet.offer.offererStake).toBe('1500000');
    expect(Number(t1.swap!.ethIn)).toBeGreaterThan(0);

    const mid = (await (await fetchApi('/api/offers/o-1001')).json()) as OfferResponse;
    expect(mid.offer.status).toBe('open');
    expect(mid.offer.takenStake).toBe('1000000');
    expect(mid.takeOptions[0]).toBe('1000000');

    const rest = await post('/api/offers/o-1001/take', maya, { amount: '1000000', pay: 'usdc' });
    expect(rest.status).toBe(201);
    const after = (await (await fetchApi('/api/offers/o-1001')).json()) as OfferResponse;
    expect(after.offer.status).toBe('taken');
    expect(after.takeOptions).toEqual([]);
    expect((await post('/api/offers/o-1001/take', leo, { amount: '1000000', pay: 'usdc' })).status).toBe(409);

    const feed = (await (await fetchApi('/api/feed?limit=10')).json()) as FeedResponse;
    expect(feed.events.some((e) => e.type === 'offer.taken' && e.data.bet.id === t1.bet.id)).toBe(true);
  });

  it('refuses takes that would leave dust (OddsBook v2 min take 0.50 USDC)', async () => {
    // o-1003 wants $20 from takers: $19.60 would leave $0.40 behind.
    const res = await post('/api/offers/o-1003/take', leo, { amount: '19600000', pay: 'usdc' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/at least 0\.50 USDC/);
    const o = (await (await fetchApi('/api/offers/o-1003')).json()) as OfferResponse;
    for (const a of o.takeOptions) {
      const left = 20_000_000n - BigInt(a);
      expect(left === 0n || left >= 500_000n).toBe(true);
    }
  });

  it("won't let the offerer take their own offer or a stranger take a challenge", async () => {
    expect((await post('/api/offers/o-1004/take', maya, { amount: '10000000', pay: 'usdc' })).status).toBe(409);
    const stranger = await login(3);
    expect((await post('/api/offers/o-1004/take', stranger, { amount: '10000000', pay: 'usdc' })).status).toBe(403);
  });

  it('places a side bet and the pool grows', async () => {
    const before = (await (await fetchApi('/api/bets/b-2002')).json()) as BetResponse;
    const res = await post('/api/bets/b-2002/side', maya, { side: 'yes', amount: '1000000' });
    expect(res.status).toBe(201);
    const after = (await (await fetchApi('/api/bets/b-2002')).json()) as BetResponse;
    expect(BigInt(after.sidePool!.yesTotal) - BigInt(before.sidePool!.yesTotal)).toBe(1_000_000n);
    // a party to the bet can't side-bet on it
    expect((await post('/api/bets/b-2002/side', leo, { side: 'no', amount: '1000000' })).status).toBe(409);
  });

  it('posts an offer, shows it on the board, and cancels it', async () => {
    const now = Date.now();
    const res = await post('/api/offers', maya, {
      params: { template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' },
      offererStake: '8000000',
      takerStake: '2000000',
      deadline: now + 60 * 60_000,
      expiresAt: now + 30 * 60_000,
      challengeTo: 'leo.odds-zzcvgh.eth',
    });
    expect(res.status).toBe(201);
    const { offer } = (await res.json()) as { offer: { id: string } };
    const board = (await (await fetchApi('/api/offers')).json()) as BoardResponse;
    expect(board.offers.some((o) => o.id === offer.id)).toBe(true);
    expect((await post(`/api/offers/${offer.id}/cancel`, leo, {})).status).toBe(403);
    expect((await post(`/api/offers/${offer.id}/cancel`, maya, {})).status).toBe(200);
    const board2 = (await (await fetchApi('/api/offers')).json()) as BoardResponse;
    expect(board2.offers.some((o) => o.id === offer.id)).toBe(false);
  });

  it('refuses real-world assets while their market is closed', async () => {
    const now = Date.now();
    const res = await post('/api/offers', maya, {
      params: { template: 'above-below', feed: 'TSLA', lineCents: 41_000, side: 'above' },
      offererStake: '2000000',
      takerStake: '2000000',
      deadline: now + 60 * 60_000,
      expiresAt: now + 30 * 60_000,
    });
    const open = isMarketOpen('us-equity-24/5', now + 15_000) && isMarketOpen('us-equity-24/5', now + 60 * 60_000);
    expect(res.status).toBe(open ? 201 : 409);
  });

  it('validates stakes and lines', async () => {
    const now = Date.now();
    const base = { offererStake: '2000000', takerStake: '2000000', deadline: now + 3_600_000, expiresAt: now + 600_000 };
    const over = { ...base, offererStake: '500000000', params: { template: 'big-move', feed: 'ETH/USD', moveBps: 200 } };
    expect((await post('/api/offers', maya, over)).status).toBe(400);
    const dogeLine = { ...base, params: { template: 'touch', feed: 'DOGE/USD', lineCents: 5, direction: 'up' } };
    expect((await post('/api/offers', maya, dogeLine)).status).toBe(400);
    const dogeMoon = { ...base, params: { template: 'moonshot', feed: 'DOGE/USD', lineCents: 0, moveBps: 1000 } };
    expect((await post('/api/offers', maya, dogeMoon)).status).toBe(201);
  });
});
