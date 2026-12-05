import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeAbiParameters, parseTransaction, type Hex } from 'viem';
import { AtTimeKind, SEPOLIA, TouchKind, encodeAtTime, encodeHeadToHead, encodeTouch, price18 } from '../core/chain';
import { feedByLabel } from '../core/feeds';
import { Relayer } from '../worker/keeper/chain';
import { HermesClient, HermesError, NotPublishedError, verifyUpdate, type HermesResponse, type VerifiedUpdate } from '../worker/keeper/hermes';
import { crosses, planFor, proofTimes } from '../worker/keeper/plan';
import { deadlineProof, touchProof } from '../worker/keeper/proof';
import { deadlineDecision, fallbackAt, FALLBACK_AFTER_S, NO_DATA_DELAY_S, nextScan, retryDelayMs, scanComplete, settleAt, touchDecision } from '../worker/keeper/schedule';
import { firstCrossing, RangeCache } from '../worker/keeper/history';

const ETH = feedByLabel('ETH')!.id;
const BTC = feedByLabel('BTC')!.id;
const TSLA = feedByLabel('TSLA')!.id;
const START = 1_796_500_000; // unix seconds
const DEADLINE = START + 300;
const bet = { startAt: START, deadline: DEADLINE };

const plans = {
  headToHead: planFor(SEPOLIA.headToHeadSource, encodeHeadToHead('BTC', 'ETH')),
  above: planFor(SEPOLIA.atTimeSource, encodeAtTime('ETH', AtTimeKind.Above, price18(1400))),
  below: planFor(SEPOLIA.atTimeSource, encodeAtTime('ETH', AtTimeKind.Below, price18(1400))),
  range: planFor(SEPOLIA.atTimeSource, encodeAtTime('ETH', AtTimeKind.Between, price18(1300), price18(1500))),
  moonUp: planFor(SEPOLIA.atTimeSource, encodeAtTime('ETH', AtTimeKind.UpPct, 1000n)),
  moonDown: planFor(SEPOLIA.atTimeSource, encodeAtTime('ETH', AtTimeKind.DownPct, 1000n)),
  touchUp: planFor(SEPOLIA.touchSource, encodeTouch('ETH', TouchKind.TouchAbove, price18(1500))),
  touchDown: planFor(SEPOLIA.touchSource, encodeTouch('ETH', TouchKind.TouchBelow, price18(1300))),
  bigMove: planFor(SEPOLIA.touchSource, encodeTouch('ETH', TouchKind.MoveEitherPct, 200n)),
  tsla: planFor(SEPOLIA.atTimeSource, encodeAtTime('TSLA', AtTimeKind.Above, price18(400))),
};

/** An UpdateSource that records each (ids, t) and returns a blob naming them. */
function recorder() {
  const calls: Array<{ ids: readonly Hex[]; t: number }> = [];
  return {
    calls,
    async updateAt(ids: readonly Hex[], t: number): Promise<VerifiedUpdate> {
      calls.push({ ids, t });
      return { data: [`0x${t.toString(16).padStart(8, '0')}`], points: ids.map((id) => ({ id, wad: 0n, publishTime: t })) };
    },
  };
}

const decodeProof = (p: Hex) => decodeAbiParameters([{ type: 'bytes[]' }, { type: 'bytes[]' }], p);

describe('keeper: proof selection per template', () => {
  it('maps every source and kind to its template', () => {
    expect(plans.headToHead.template).toBe('head-to-head');
    expect(plans.above.template).toBe('above-below');
    expect(plans.below.template).toBe('above-below');
    expect(plans.range.template).toBe('range');
    expect(plans.moonUp.template).toBe('moonshot');
    expect(plans.moonDown.template).toBe('moonshot');
    expect(plans.touchUp.template).toBe('touch');
    expect(plans.bigMove.template).toBe('big-move');
    expect(() => planFor('0x0000000000000000000000000000000000000001', '0x')).toThrow(/unknown settlement source/);
  });

  it('head-to-head, moonshot need start + deadline; above/below and range only the deadline', () => {
    expect(proofTimes(plans.headToHead, bet)).toEqual({ start: START, end: DEADLINE });
    expect(proofTimes(plans.moonUp, bet)).toEqual({ start: START, end: DEADLINE });
    expect(proofTimes(plans.moonDown, bet)).toEqual({ start: START, end: DEADLINE });
    expect(proofTimes(plans.above, bet)).toEqual({ end: DEADLINE });
    expect(proofTimes(plans.range, bet)).toEqual({ end: DEADLINE });
    expect(plans.headToHead.feeds.map((f) => f.toLowerCase())).toEqual([BTC, ETH]);
  });

  it('deadlineProof asks Hermes for exactly startAt and deadline, both feeds in one request', async () => {
    const h = recorder();
    const proof = await deadlineProof(plans.headToHead, bet, h);
    expect(h.calls).toEqual([
      { ids: plans.headToHead.feeds, t: START },
      { ids: plans.headToHead.feeds, t: DEADLINE },
    ]);
    const [start, end] = decodeProof(proof);
    expect(start).toEqual([`0x${START.toString(16)}`]);
    expect(end).toEqual([`0x${DEADLINE.toString(16)}`]);
  });

  it('above/below proof has an empty startUpdate', async () => {
    const h = recorder();
    const [start, end] = decodeProof(await deadlineProof(plans.above, bet, h));
    expect(h.calls.map((c) => c.t)).toEqual([DEADLINE]);
    expect(start).toEqual([]);
    expect(end).toHaveLength(1);
  });

  it('touch proof uses the crossing second; big move adds the start update', async () => {
    const h = recorder();
    const [s1, e1] = decodeProof(await touchProof(plans.touchUp, { ...bet, touchAt: START + 42 }, h));
    expect(h.calls.map((c) => c.t)).toEqual([START + 42]);
    expect(s1).toEqual([]);
    expect(e1).toHaveLength(1);

    const h2 = recorder();
    await touchProof(plans.bigMove, { ...bet, touchAt: START + 42 }, h2);
    expect(h2.calls.map((c) => c.t)).toEqual([START, START + 42]);

    // A start update already fetched while watching is reused.
    const h3 = recorder();
    const [s3] = decodeProof(await touchProof(plans.bigMove, { ...bet, touchAt: START + 42, startData: ['0xabcd'] }, h3));
    expect(h3.calls.map((c) => c.t)).toEqual([START + 42]);
    expect(s3).toEqual(['0xabcd']);

    await expect(touchProof(plans.touchUp, { ...bet, touchAt: START - 1 }, recorder())).rejects.toThrow(/outside/);
    await expect(touchProof(plans.touchUp, { ...bet, touchAt: DEADLINE + 1 }, recorder())).rejects.toThrow(/outside/);
  });

  it('crossings: touch above/below at the line, big move from the start price', () => {
    expect(crosses(plans.touchUp, price18(1500))).toBe(true);
    expect(crosses(plans.touchUp, price18('1499.99'))).toBe(false);
    expect(crosses(plans.touchDown, price18(1300))).toBe(true);
    expect(crosses(plans.touchDown, price18('1300.01'))).toBe(false);
    expect(crosses(plans.bigMove, price18(1020), price18(1000))).toBe(true); // +2%
    expect(crosses(plans.bigMove, price18(980), price18(1000))).toBe(true); // -2%
    expect(crosses(plans.bigMove, price18('1019.99'), price18(1000))).toBe(false);
    expect(crosses(plans.bigMove, price18(2000))).toBe(false); // no start price yet
    expect(crosses(plans.above, price18(5000))).toBe(false); // not touch-style
  });
});

function hermesBody(publishTime: number, ids: Hex[] = [ETH]): HermesResponse {
  return {
    binary: { encoding: 'hex', data: ['504e4155deadbeef'] },
    parsed: ids.map((id) => ({
      id: id.slice(2),
      price: { price: '137856000000', conf: '1', expo: -8, publish_time: publishTime },
      metadata: { prev_publish_time: publishTime - 1 },
    })),
  };
}

describe('keeper: Hermes publish_time must equal T', () => {
  it('accepts an update at exactly T and converts the price to 18 dp', () => {
    const u = verifyUpdate(hermesBody(DEADLINE), [ETH], DEADLINE);
    expect(u.data).toEqual(['0x504e4155deadbeef']);
    expect(u.points[0]!.wad).toBe(price18('1378.56'));
  });

  it('rejects an earlier or later update, and a missing feed', () => {
    expect(() => verifyUpdate(hermesBody(DEADLINE - 3), [ETH], DEADLINE)).toThrow(NotPublishedError);
    expect(() => verifyUpdate(hermesBody(DEADLINE + 1), [ETH], DEADLINE)).toThrow(/publish_time .* != requested/);
    expect(() => verifyUpdate(hermesBody(DEADLINE, [ETH]), [ETH, BTC], DEADLINE)).toThrow(/missing/);
    // Two feeds: both must be at T.
    const mixed = hermesBody(DEADLINE, [BTC, ETH]);
    mixed.parsed![1]!.price.publish_time = DEADLINE - 1;
    expect(() => verifyUpdate(mixed, [BTC, ETH], DEADLINE)).toThrow(NotPublishedError);
  });

  it('HermesClient.updateAt requests /v2/updates/price/{T} with the key and rejects a stale answer', async () => {
    const urls: string[] = [];
    const auth: Array<string | null> = [];
    const client = new HermesClient({
      apiKey: 'k',
      minGapMs: 0,
      fetcher: async (url, init) => {
        urls.push(url);
        auth.push(new Headers(init?.headers).get('authorization'));
        return Response.json(hermesBody(DEADLINE - 5)); // T is newer than Hermes' data
      },
    });
    await expect(client.updateAt([ETH], DEADLINE)).rejects.toThrow(NotPublishedError);
    expect(urls[0]).toBe(`https://hermes.pyth.network/v2/updates/price/${DEADLINE}?ids[]=${ETH}&encoding=hex&parsed=true`);
    expect(auth[0]).toBe('Bearer k');
  });

  it('a 429 blocks further requests until retry-after passes', async () => {
    let now = 1_000_000;
    let calls = 0;
    const client = new HermesClient({
      minGapMs: 0,
      now: () => now,
      fetcher: async () => {
        calls++;
        return new Response('slow down', { status: 429, headers: { 'retry-after': '45' } });
      },
    });
    const err = await client.updateAt([ETH], DEADLINE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HermesError);
    expect((err as HermesError).rateLimited).toBe(true);
    expect((err as HermesError).retryAfterS).toBe(45);
    await expect(client.latest([ETH])).rejects.toThrow(/rate-limited/);
    expect(calls).toBe(1); // the second call never reached Hermes
    now += 45_001;
    await client.latest([ETH]).catch(() => undefined);
    expect(calls).toBe(2);
  });

  it('spaces requests at least minGapMs apart', async () => {
    let now = 0;
    const slept: number[] = [];
    const client = new HermesClient({
      minGapMs: 1_100,
      now: () => now,
      sleep: async (ms) => {
        slept.push(ms);
        now += ms;
      },
      fetcher: async () => Response.json(hermesBody(5)),
    });
    now = 5_000;
    await client.latest([ETH]);
    now += 300;
    await client.latest([ETH]);
    expect(slept).toEqual([800]);
  });
});

describe('keeper: retry and fallback schedule', () => {
  const ms = (s: number) => s * 1000;
  const state = (over: Partial<{ nextAttemptAt: number; touchSeenAt: number | null; noData: boolean; scannedTo: number | null }> = {}) => ({ ...bet, nextAttemptAt: 0, ...over });

  it('backs off 2, 4, 8, 16, then 30 s; honours a 429 retry-after', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map((n) => retryDelayMs(n))).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(retryDelayMs(1, { retryAfterS: 45 })).toBe(45_000);
  });

  it('waits until deadline + 2 s, then settles with a proof', () => {
    expect(deadlineDecision(plans.above, state(), ms(DEADLINE))).toEqual({ kind: 'wait', until: settleAt(DEADLINE) });
    expect(settleAt(DEADLINE)).toBe(ms(DEADLINE + 2));
    expect(deadlineDecision(plans.above, state(), ms(DEADLINE + 2))).toEqual({ kind: 'proof' });
  });

  it('after a failure waits for nextAttemptAt (and keeps trying the proof past any fallback time)', () => {
    const now = ms(DEADLINE + 5);
    expect(deadlineDecision(plans.above, state({ nextAttemptAt: now + 4_000 }), now)).toEqual({ kind: 'wait', until: now + 4_000 });
    expect(deadlineDecision(plans.above, state({ nextAttemptAt: ms(DEADLINE + 9999) }), now)).toEqual({ kind: 'wait', until: ms(DEADLINE + 9999) });
  });

  it('proof first: never an empty proof before deadline + NO_DATA_DELAY, and after it only when Hermes has no data', () => {
    expect(NO_DATA_DELAY_S).toBe(6 * 3600);
    expect(fallbackAt(DEADLINE)).toBe(ms(DEADLINE + NO_DATA_DELAY_S + 30));
    expect(FALLBACK_AFTER_S).toBe(NO_DATA_DELAY_S + 30);
    // The review's finding 1: at deadline + 630 s (the old fallback) the keeper still proves.
    expect(deadlineDecision(plans.above, state(), ms(DEADLINE + 630)).kind).toBe('proof');
    expect(deadlineDecision(plans.above, state({ noData: true }), ms(DEADLINE + 630)).kind).toBe('proof');
    // Hours late, Hermes still serves the update: keep proving, never refund.
    expect(deadlineDecision(plans.above, state(), fallbackAt(DEADLINE) + 3_600_000).kind).toBe('proof');
    // Only when Hermes said "no update in [T, T + GRACE]" and the no-data path is open.
    const d = deadlineDecision(plans.above, state({ noData: true }), fallbackAt(DEADLINE));
    expect(d).toMatchObject({ kind: 'empty', reason: expect.stringMatching(/no update/) });
  });

  it('a closed market (TSLA on Saturday) skips Hermes and refunds after the grace period', () => {
    const sat = Date.parse('2026-12-05T15:00:00Z') / 1000;
    const closed = { startAt: sat - 300, deadline: sat, nextAttemptAt: 0 };
    expect(plans.tsla.feeds[0]!.toLowerCase()).toBe(TSLA);
    expect(deadlineDecision(plans.tsla, closed, ms(sat + 2))).toEqual({ kind: 'wait', until: fallbackAt(sat) });
    const d = deadlineDecision(plans.tsla, closed, fallbackAt(sat));
    expect(d).toMatchObject({ kind: 'empty', reason: expect.stringMatching(/market closed/) });
  });

  it('touch: watches until a crossing; a seen crossing settles with a proof; No only after NO_DATA_DELAY and a full scan', () => {
    expect(touchDecision(state(), ms(START - 10))).toEqual({ kind: 'wait', until: ms(START) });
    expect(touchDecision(state(), ms(START + 10))).toEqual({ kind: 'wait', until: ms(START + 70) });
    expect(touchDecision(state({ touchSeenAt: START + 42 }), ms(START + 43))).toEqual({ kind: 'proof' });
    expect(touchDecision(state({ touchSeenAt: START + 42, nextAttemptAt: ms(START + 60) }), ms(START + 43))).toEqual({ kind: 'wait', until: ms(START + 60) });
    // A crossing seen keeps being proven even after the fallback time (an empty proof would settle No).
    expect(touchDecision(state({ touchSeenAt: START + 42 }), fallbackAt(DEADLINE) + 1)).toEqual({ kind: 'proof' });
    // No scan yet: never No, even hours after the fallback time.
    expect(touchDecision(state(), fallbackAt(DEADLINE) + 3_600_000).kind).toBe('wait');
    expect(touchDecision(state({ scannedTo: DEADLINE - 1 }), fallbackAt(DEADLINE)).kind).toBe('wait');
    // Every second scanned, no crossing, past the no-data delay: No.
    expect(scanComplete(state({ scannedTo: DEADLINE }))).toBe(true);
    expect(touchDecision(state({ scannedTo: DEADLINE }), fallbackAt(DEADLINE) - 1).kind).toBe('wait');
    expect(touchDecision(state({ scannedTo: DEADLINE }), fallbackAt(DEADLINE))).toMatchObject({ kind: 'empty', reason: expect.stringMatching(/every second scanned/) });
  });
});

describe('keeper: touch history scan', () => {
  const ms = (s: number) => s * 1000;
  const upd = (t: number, usd: number, id: Hex = ETH): VerifiedUpdate => ({ data: [`0x${t.toString(16)}`], points: [{ id, wad: price18(usd), publishTime: t }] });

  it('scans minute-aligned 60 s chunks, staying 15 s behind now and inside [startAt, deadline]', () => {
    const b = { startAt: START + 7, deadline: START + 200, nextAttemptAt: 0 };
    const chunk0 = Math.floor((START + 7) / 60) * 60;
    expect(nextScan(b, ms(START + 21))).toBeNull(); // nothing 15 s old yet
    expect(nextScan(b, ms(START + 24))).toEqual({ start: chunk0, n: START + 9 - chunk0 });
    expect(nextScan(b, ms(START + 500))).toEqual({ start: chunk0, n: 60 });
    expect(nextScan({ ...b, scannedTo: chunk0 + 60 }, ms(START + 500))).toEqual({ start: chunk0 + 60, n: 60 });
    expect(nextScan({ ...b, scannedTo: START + 200 }, ms(START + 500))).toBeNull();
  });

  it('finds the first second that crossed (a one-second wick the 3 s poll missed), inside the window only', () => {
    const plan = plans.touchUp; // touch $1,500
    const updates = [upd(START + 1, 1490), upd(START + 2, 1499.99), upd(START + 3, 1500.01), upd(START + 4, 1495), upd(START + 9, 1600)];
    expect(firstCrossing(plan, updates, { startAt: START, deadline: START + 10 })).toMatchObject({ t: START + 3, data: [`0x${(START + 3).toString(16)}`] });
    // Before the start or after the deadline doesn't count.
    expect(firstCrossing(plan, updates, { startAt: START + 4, deadline: START + 8 })).toBeNull();
    expect(firstCrossing(plans.touchDown, updates, { startAt: START, deadline: START + 10 })).toBeNull();
    // Another feed's update is ignored.
    expect(firstCrossing(plan, [upd(START + 3, 99_999, BTC)], { startAt: START, deadline: START + 10 })).toBeNull();
    // Big move from the start price.
    expect(firstCrossing(plans.bigMove, [upd(START + 5, 1029), upd(START + 6, 1020.1)], { startAt: START, deadline: START + 10 }, price18(1000))).toMatchObject({ t: START + 5 });
  });

  it('HermesClient.range reads /v2/updates/price/{start}/{n} into one update per second; 404 is no data', async () => {
    const urls: string[] = [];
    const body = [START, START + 1].map((t) => ({
      binary: { encoding: 'hex', data: [`aa${t}`] },
      parsed: [{ id: ETH.slice(2), price: { price: '150000000000', conf: '1', expo: -8, publish_time: t } }],
    }));
    const h = new HermesClient({
      minGapMs: 0,
      fetcher: async (u) => {
        urls.push(u);
        return u.includes(`/${START + 999}/`) ? new Response('nope', { status: 404 }) : Response.json(body);
      },
    });
    const r = await h.range([ETH], START, 60);
    expect(urls[0]).toContain(`/v2/updates/price/${START}/60?ids[]=${ETH}`);
    expect(r.map((u) => u.points[0]!.publishTime)).toEqual([START, START + 1]);
    expect(r[0]!.points[0]!.wad).toBe(price18(1500));
    expect(r[1]!.data).toEqual([`0xaa${START + 1}`]);
    expect(await h.range([ETH], START + 999, 10)).toEqual([]);
  });

  it('caches complete chunks per feed', () => {
    const c = new RangeCache(2);
    c.set(ETH, 60, 60, [upd(61, 1)]);
    expect(c.get(ETH, 60, 60)?.length).toBe(1);
    expect(c.get(BTC, 60, 60)).toBeUndefined();
    c.set(ETH, 120, 60, []);
    c.set(ETH, 180, 60, []);
    expect(c.get(ETH, 60, 60)).toBeUndefined(); // evicted
  });
});

describe('keeper: Hermes data window', () => {
  const resp = (t: number): HermesResponse => ({ binary: { encoding: 'hex', data: ['ab'] }, parsed: [{ id: ETH.slice(2), price: { price: '1', conf: '1', expo: -8, publish_time: t } }] });
  it('accepts the first update up to GRACE after T; tells "not yet" (early) from "no data" (late, 404)', () => {
    expect(verifyUpdate(resp(DEADLINE + 3), [ETH], DEADLINE, 600).points[0]!.publishTime).toBe(DEADLINE + 3);
    const early = (() => { try { verifyUpdate(resp(DEADLINE - 1), [ETH], DEADLINE, 600); } catch (e) { return e; } })() as NotPublishedError;
    expect(early.kind).toBe('early');
    expect(early.noData).toBe(false);
    const late = (() => { try { verifyUpdate(resp(DEADLINE + 601), [ETH], DEADLINE, 600); } catch (e) { return e; } })() as NotPublishedError;
    expect(late.kind).toBe('late');
    expect(late.noData).toBe(true);
    expect(new NotPublishedError('404').noData).toBe(true);
  });
});

describe('keeper: relayer sends with estimateGas + 20%', () => {
  afterEach(() => vi.restoreAllMocks());

  it('simulates, estimates, and signs a settle tx with gas = estimate * 1.2', async () => {
    const methods: string[] = [];
    let raw: Hex | null = null;
    const txHash = `0x${'ab'.repeat(32)}` as Hex;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] } | Array<{ id: number; method: string; params: unknown[] }>;
      const one = (r: { id: number; method: string; params: unknown[] }) => {
        methods.push(r.method);
        const result = (() => {
          switch (r.method) {
            case 'eth_chainId': return '0xaa36a7';
            case 'eth_call': return '0x';
            case 'eth_estimateGas': return '0x7a120'; // 500,000
            case 'eth_getTransactionCount': return '0x5';
            case 'eth_gasPrice': return '0x3b9aca00';
            case 'eth_maxPriorityFeePerGas': return '0x1';
            case 'eth_blockNumber': return '0x100';
            case 'eth_getBlockByNumber': return { baseFeePerGas: '0x1', number: '0x100', timestamp: '0x1', transactions: [], hash: `0x${'11'.repeat(32)}` };
            case 'eth_sendRawTransaction': raw = (r.params[0] as Hex); return txHash;
            case 'eth_getTransactionReceipt': return { status: '0x1', gasUsed: '0x61a80', blockNumber: '0x100', transactionHash: txHash, logs: [], blockHash: `0x${'11'.repeat(32)}`, transactionIndex: '0x0', cumulativeGasUsed: '0x61a80', effectiveGasPrice: '0x1', from: '0x0', to: SEPOLIA.oddsBook, contractAddress: null, logsBloom: '0x', type: '0x2' };
            default: return null;
          }
        })();
        return { jsonrpc: '2.0', id: r.id, result };
      };
      return Response.json(Array.isArray(body) ? body.map(one) : one(body));
    });
    const relayer = new Relayer({ SEPOLIA_RPC_URL: 'https://rpc.test', RELAYER_PRIVATE_KEY: `0x${'01'.repeat(32)}` });
    const res = await relayer.send({ functionName: 'settle', args: [7n, '0x'] });
    expect(res).toEqual({ txHash, gasUsed: 400_000n, ok: true });
    expect(methods.indexOf('eth_call')).toBeLessThan(methods.indexOf('eth_estimateGas'));
    expect(methods.indexOf('eth_estimateGas')).toBeLessThan(methods.indexOf('eth_sendRawTransaction'));
    const tx = parseTransaction(raw!);
    expect(tx.gas).toBe(600_000n);
    expect(tx.to?.toLowerCase()).toBe(SEPOLIA.oddsBook.toLowerCase());
  });
});
