// S3 part C: sessions, Privy token checks, labels, live params and request checks.
import { exports } from 'cloudflare:workers';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { decodeAbiParameters, toFunctionSelector, toHex } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ConfigResponse, MeResponse } from '../core/api';
import { AtTimeKind, SEPOLIA, TouchKind, encodeAtTime, encodeHeadToHead, encodeTouch, price18 } from '../core/chain';
import type { OfferParams } from '../core/types';
import { SESSION_COOKIE, sessionKey, signSession, verifySession } from '../worker/auth/cookie';
import { readPrivyUser, verifyPrivyToken } from '../worker/auth/privy';
import { RESOLVER_ROOT_ROLES, resolverInitData } from '../worker/names/issue';
import { pickLabel, randomLabel, sanitizeLabel } from '../worker/names/label';
import { BadRequest, buildOfferInput, centsToUsd, chainId, checkClaim, checkOfferParams, checkPay, checkSide, checkTake, encodeOfferParams } from '../worker/live/params';

const BASE = 'http://example.com';
const fetchApi = (path: string, init?: RequestInit) => exports.default.fetch(`${BASE}${path}`, init);
const env = { ADMIN_TOKEN: 'test-admin-token', ENABLE_TEST_LOGIN: 'true' } as Env;
const KEY = sessionKey(env)!;
const future = () => Math.floor(Date.now() / 1000) + 3600;

describe('session cookies', () => {
  it('round-trips a signed payload', () => {
    const v = signSession(KEY, { v: 1, k: 'privy', sub: 'did:privy:abc', a: '0x1111111111111111111111111111111111111111', name: 'otter.odds-zzcvgh.eth', exp: future() });
    const p = verifySession(KEY, v);
    expect(p).toMatchObject({ k: 'privy', sub: 'did:privy:abc', name: 'otter.odds-zzcvgh.eth' });
  });

  it('rejects tampering, another key and expiry', () => {
    const v = signSession(KEY, { v: 1, k: 'test', n: 1, exp: future() });
    const [body, mac] = v.split('.');
    const forged = btoa(JSON.stringify({ v: 1, k: 'test', n: 2, exp: future() })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    expect(verifySession(KEY, `${forged}.${mac}`)).toBeNull();
    expect(verifySession(KEY, `${body}.${mac}x`)).toBeNull();
    expect(verifySession(sessionKey({ ADMIN_TOKEN: 'other', ENABLE_TEST_LOGIN: 'false' } as Env)!, v)).toBeNull();
    expect(verifySession(KEY, signSession(KEY, { v: 1, k: 'test', n: 1, exp: Math.floor(Date.now() / 1000) - 1 }))).toBeNull();
    expect(verifySession(KEY, 'test:1')).toBeNull();
  });

  it('has no key without ADMIN_TOKEN unless test login is on', () => {
    expect(sessionKey({ ADMIN_TOKEN: '', ENABLE_TEST_LOGIN: 'false' } as Env)).toBeNull();
    expect(sessionKey({ ADMIN_TOKEN: '', ENABLE_TEST_LOGIN: 'true' } as Env)).not.toBeNull();
  });

  it('ignores the old unsigned test cookie and a forged one on /api/me', async () => {
    for (const value of ['test:1', 'eyJ2IjoxfQ.AAAA']) {
      const me = (await (await fetchApi('/api/me', { headers: { cookie: `${SESSION_COOKIE}=${value}` } })).json()) as MeResponse;
      expect(me.user).toBeNull();
    }
  });

  it('a Privy session cookie signs in that person', async () => {
    const v = signSession(KEY, { v: 1, k: 'privy', sub: 'did:privy:abc', a: '0x1111111111111111111111111111111111111111', name: 'otter.odds-zzcvgh.eth', exp: future() });
    const me = (await (await fetchApi('/api/me', { headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(v)}` } })).json()) as MeResponse;
    expect(me.user).toEqual({ ensName: 'otter.odds-zzcvgh.eth', address: '0x1111111111111111111111111111111111111111', kind: 'person' });
    expect(me.session).toBe('privy');
    expect(me.nameReady).toBe(false); // never issued in this test
  });

  it('test login sets a signed HttpOnly cookie', async () => {
    const res = await fetchApi('/dev/login?as=1', { redirect: 'manual' });
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly/);
    const value = decodeURIComponent(/eon_session=([^;]+)/.exec(cookie)![1]!);
    expect(verifySession(KEY, value)).toMatchObject({ k: 'test', n: 1 });
    const me = (await (await fetchApi('/api/me', { headers: { cookie: cookie.split(';')[0]! } })).json()) as MeResponse;
    expect(me.session).toBe('test');
    expect(me.nameReady).toBe(true);
  });
});

describe('Privy access tokens', () => {
  const APP = 'test-app-id';
  async function setup() {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256' };
    const keys = createLocalJWKSet({ keys: [jwk] });
    const sign = (claims: { iss?: string; aud?: string; sub?: string; exp?: number }) =>
      new SignJWT({ sid: 'session-1' })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(claims.iss ?? 'privy.io')
        .setAudience(claims.aud ?? APP)
        .setSubject(claims.sub ?? 'did:privy:user1')
        .setIssuedAt()
        .setExpirationTime(claims.exp ?? Math.floor(Date.now() / 1000) + 3600)
        .sign(privateKey);
    return { keys, sign };
  }

  it('accepts a token signed by the app key', async () => {
    const { keys, sign } = await setup();
    const claims = await verifyPrivyToken(await sign({}), APP, keys);
    expect(claims.userId).toBe('did:privy:user1');
    expect(claims.sessionId).toBe('session-1');
  });

  it('rejects wrong issuer, audience, expiry, subject or key', async () => {
    const { keys, sign } = await setup();
    await expect(verifyPrivyToken(await sign({ iss: 'evil.io' }), APP, keys)).rejects.toThrow();
    await expect(verifyPrivyToken(await sign({ aud: 'other-app' }), APP, keys)).rejects.toThrow();
    await expect(verifyPrivyToken(await sign({ exp: Math.floor(Date.now() / 1000) - 120 }), APP, keys)).rejects.toThrow();
    await expect(verifyPrivyToken(await sign({ sub: 'user1' }), APP, keys)).rejects.toThrow();
    const other = await setup();
    await expect(verifyPrivyToken(await other.sign({}), APP, keys)).rejects.toThrow();
  });

  it('reads the embedded wallet and the X handle from a Privy user', () => {
    const u = readPrivyUser({
      id: 'did:privy:u',
      linked_accounts: [
        { type: 'email', address: 'someone@example.com' },
        { type: 'wallet', address: '0x2222222222222222222222222222222222222222', wallet_client_type: 'metamask', chain_type: 'ethereum' },
        { type: 'wallet', address: '0x3333333333333333333333333333333333333333', wallet_client_type: 'privy', connector_type: 'embedded', chain_type: 'ethereum' },
        { type: 'twitter_oauth', username: 'Maya_Trades' },
      ],
    });
    expect(u).toEqual({ id: 'did:privy:u', embeddedWallet: '0x3333333333333333333333333333333333333333', twitter: 'Maya_Trades' });
    expect(readPrivyUser({ id: 'x', linked_accounts: [] }).embeddedWallet).toBeNull();
  });

  it('POST /api/session needs a token', async () => {
    const res = await fetchApi('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(400);
  });
});

describe('labels', () => {
  it('sanitizes X handles', () => {
    expect(sanitizeLabel('@Maya_Trades')).toBe('maya-trades');
    expect(sanitizeLabel('  Eth.Wizard__ ')).toBe('eth-wizard');
    expect(sanitizeLabel('ab')).toBeNull();
    expect(sanitizeLabel('😀😀😀')).toBeNull();
    expect(sanitizeLabel('someone@example.com')).toBeNull();
    expect(sanitizeLabel('a'.repeat(40))).toHaveLength(24);
  });

  it('random labels are two lower-case words', () => {
    for (let i = 0; i < 20; i++) expect(randomLabel()).toMatch(/^[a-z]+-[a-z]+$/);
  });

  it('picks a free label: handle, then numbered, never reserved', async () => {
    expect(await pickLabel('Otter', () => false)).toBe('otter');
    const taken = new Set(['otter', 'otter-2']);
    expect(await pickLabel('otter', (l) => taken.has(l))).toBe('otter-3');
    expect(await pickLabel('house', () => false)).toMatch(/^[a-z]+-[a-z]+$/); // reserved -> random
    expect(await pickLabel(null, () => false)).toMatch(/^[a-z]+-[a-z]+$/);
    let calls = 0;
    expect(await pickLabel(null, () => ++calls < 25)).toMatch(/^[a-z]+-[a-z]+-\d{3}$/);
  });
});

describe('name issuance calldata', () => {
  it('grants the relayer every setter role and writes addr and class at deploy', () => {
    expect(RESOLVER_ROOT_ROLES.toString(16)).toBe('1111111100000000000000000000000011111111');
    const data = resolverInitData('0x4444444444444444444444444444444444444444', 'otter.odds-zzcvgh.eth', '0x5555555555555555555555555555555555555555');
    expect(data.slice(0, 10)).toBe(toFunctionSelector('initialize((address,uint256)[],bytes[])'));
    const [grants, calls] = decodeAbiParameters(
      [{ type: 'tuple[]', components: [{ type: 'address' }, { type: 'uint256' }] }, { type: 'bytes[]' }],
      `0x${data.slice(10)}`,
    );
    expect(grants).toEqual([['0x4444444444444444444444444444444444444444', RESOLVER_ROOT_ROLES]]);
    expect(calls.map((c) => c.slice(0, 10))).toEqual([toFunctionSelector('setAddress(bytes,uint256,bytes)'), toFunctionSelector('setText(bytes,string,string)')]);
    expect(calls[1]).toContain(toHex('Person').slice(2));
  });
});

const ab = (p: OfferParams) => encodeOfferParams(p);

describe('OfferParams -> source params', () => {
  it('encodes all six templates like core/chain', () => {
    expect(ab({ template: 'head-to-head', a: 'ETH/USD', b: 'BTC/USD' })).toEqual({ source: SEPOLIA.headToHeadSource, params: encodeHeadToHead('ETH/USD', 'BTC/USD') });
    expect(ab({ template: 'touch', feed: 'ETH/USD', lineCents: 350025, direction: 'up' })).toEqual({
      source: SEPOLIA.touchSource,
      params: encodeTouch('ETH/USD', TouchKind.TouchAbove, price18('3500.25')),
    });
    expect(ab({ template: 'touch', feed: 'BTC/USD', lineCents: 9000000, direction: 'down' }).params).toBe(encodeTouch('BTC/USD', TouchKind.TouchBelow, price18('90000')));
    expect(ab({ template: 'big-move', feed: 'SOL/USD', moveBps: 300 })).toEqual({ source: SEPOLIA.touchSource, params: encodeTouch('SOL/USD', TouchKind.MoveEitherPct, 300n) });
    expect(ab({ template: 'above-below', feed: 'ETH/USD', lineCents: 300000, side: 'above' })).toEqual({
      source: SEPOLIA.atTimeSource,
      params: encodeAtTime('ETH/USD', AtTimeKind.Above, price18('3000')),
    });
    expect(ab({ template: 'above-below', feed: 'XAU/USD', lineCents: 260005, side: 'below' }).params).toBe(encodeAtTime('XAU/USD', AtTimeKind.Below, price18('2600.05')));
    expect(ab({ template: 'range', feed: 'ETH/USD', lowCents: 290000, highCents: 310050 })).toEqual({
      source: SEPOLIA.atTimeSource,
      params: encodeAtTime('ETH/USD', AtTimeKind.Between, price18('2900'), price18('3100.5')),
    });
    expect(ab({ template: 'moonshot', feed: 'BTC/USD', lineCents: 15000000 }).params).toBe(encodeAtTime('BTC/USD', AtTimeKind.Above, price18('150000')));
    expect(ab({ template: 'moonshot', feed: 'DOGE/USD', lineCents: 0, moveBps: 1000 })).toEqual({
      source: SEPOLIA.atTimeSource,
      params: encodeAtTime('DOGE/USD', AtTimeKind.UpPct, 1000n),
    });
  });

  it('cents to USD strings', () => {
    expect(centsToUsd(5)).toBe('0.05');
    expect(centsToUsd(350025)).toBe('3500.25');
    expect(price18(centsToUsd(1))).toBe(10n ** 16n);
  });

  it('validates params', () => {
    expect(() => checkOfferParams({ template: 'nope' })).toThrow(BadRequest);
    expect(() => checkOfferParams({ template: 'head-to-head', a: 'ETH/USD', b: 'ETH' })).toThrow('different');
    expect(() => checkOfferParams({ template: 'touch', feed: 'PEPE/USD', lineCents: 1 })).toThrow('known feed');
    expect(() => checkOfferParams({ template: 'range', feed: 'ETH/USD', lowCents: 5, highCents: 5 })).toThrow('lowCents');
    expect(() => checkOfferParams({ template: 'big-move', feed: 'ETH/USD', moveBps: 10 })).toThrow('moveBps');
    expect(checkOfferParams({ template: 'touch', feed: 'ETH/USD', lineCents: 400000, direction: 'down', extra: 1 })).toEqual({ template: 'touch', feed: 'ETH/USD', lineCents: 400000, direction: 'down' });
  });

  it('builds the postOffer input in seconds, refusing closed markets', () => {
    const now = Date.UTC(2026, 11, 2, 15, 0, 0); // a Wednesday, 10:00 New York
    const body = { params: { template: 'above-below', feed: 'ETH/USD', lineCents: 300000, side: 'above' }, offererStake: '1000000', takerStake: '2500000', deadline: now + 600_000, expiresAt: now + 300_000 };
    const { input } = buildOfferInput(body, now);
    expect(input).toMatchObject({ source: SEPOLIA.atTimeSource, offererStake: 1_000_000n, takerStake: 2_500_000n, deadline: BigInt((now + 600_000) / 1000), expiresAt: BigInt((now + 300_000) / 1000), duration: 0n });
    expect(input.challengeTo).toBe('0x0000000000000000000000000000000000000000');
    expect(() => buildOfferInput({ ...body, expiresAt: body.deadline - 5_000 }, now)).toThrow('16 seconds');
    expect(() => buildOfferInput({ ...body, deadline: now + 30_000 }, now)).toThrow('deadline');
    expect(() => buildOfferInput({ ...body, offererStake: '1000001' }, now)).toThrow('whole cents');
    const saturday = Date.UTC(2026, 11, 5, 15, 0, 0);
    const tsla = { ...body, params: { template: 'above-below', feed: 'TSLA', lineCents: 40000, side: 'above' }, deadline: saturday + 600_000, expiresAt: saturday + 300_000 };
    expect(() => buildOfferInput(tsla, saturday)).toThrow(/market is closed/);
    try {
      buildOfferInput(tsla, saturday);
    } catch (e) {
      expect((e as BadRequest).status).toBe(409);
    }
  });
});

describe('take, side and claim requests', () => {
  it('parses chain ids', () => {
    expect(chainId('o-12', 'o')).toBe(12n);
    expect(chainId('12', 'b')).toBe(12n);
    expect(chainId('b-12', 'o')).toBeNull();
    expect(chainId('o-0', 'o')).toBeNull();
    expect(chainId('o-1x', 'o')).toBeNull();
  });

  it('checks take bodies', () => {
    expect(checkTake({ amount: '2500000', pay: 'usdc' })).toEqual({ amount: 2_500_000n, pay: 'usdc' });
    expect(checkTake({ amount: '2500000' })).toEqual({ amount: 2_500_000n, pay: 'usdc' });
    expect(() => checkTake({ amount: 2500000 })).toThrow('base units');
    expect(() => checkTake({ amount: '0' })).toThrow('between');
    // Paying in ETH through Uniswap is live: the Worker swaps to exactly the stake first.
    expect(checkTake({ amount: '1000000', pay: 'eth' })).toEqual({ amount: 1_000_000n, pay: 'eth' });
    expect(() => checkTake({ amount: '1000000', pay: 'doge' })).toThrow('usdc or eth');
    expect(checkPay({ pay: 'eth' })).toBe('eth');
    expect(checkPay({})).toBe('usdc');
    expect(() => checkPay({ pay: 1 })).toThrow('usdc or eth');
  });

  it('checks side bets', () => {
    expect(checkSide({ side: 'yes', amount: '2000000' })).toEqual({ onYes: true, amount: 2_000_000n });
    expect(checkSide({ side: 'no', amount: '1000000' })).toEqual({ onYes: false, amount: 1_000_000n });
    expect(() => checkSide({ side: 'maybe', amount: '1000000' })).toThrow('yes or no');
    expect(() => checkSide({ side: 'yes', amount: '500000' })).toThrow('between');
    expect(() => checkSide({ side: 'yes', amount: '25000000' })).toThrow('between');
  });

  it('checks claims', () => {
    expect(checkClaim({})).toEqual({ betId: null });
    expect(checkClaim({ betId: 'b-7' })).toEqual({ betId: 7n });
    expect(() => checkClaim({ betId: 'o-7' })).toThrow('betId');
  });
});

describe('config and dev routes', () => {
  it('GET /api/config tells the app what it needs', async () => {
    const c = (await (await fetchApi('/api/config')).json()) as ConfigResponse;
    expect(c.chainId).toBe(11155111);
    expect(c.contracts.oddsBook).toBe(SEPOLIA.oddsBook);
    expect(c.ensParent).toBe('odds-zzcvgh.eth');
    expect(c.testLogin).toBe(true);
  });

  it('POST /dev/issue-name needs the admin token', async () => {
    const res = await fetchApi('/dev/issue-name', { method: 'POST', body: JSON.stringify({ keyIndex: 1009 }) });
    expect(res.status).toBe(401);
  });

  it('POST /api/tx needs a session', async () => {
    const res = await fetchApi('/api/tx', { method: 'POST', body: JSON.stringify({ hash: `0x${'1'.repeat(64)}`, action: 'take' }) });
    expect(res.status).toBe(401);
  });
});
