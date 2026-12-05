import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeAbiParameters, parseTransaction, type Hex } from 'viem';
import { AtTimeKind, SEPOLIA, TouchKind, encodeAtTime, encodeHeadToHead, encodeTouch, price18 } from '../core/chain';
import { feedByLabel } from '../core/feeds';
import { Relayer } from '../worker/keeper/chain';
import { HermesClient, HermesError, NotPublishedError, verifyUpdate, type HermesResponse, type VerifiedUpdate } from '../worker/keeper/hermes';
import { crosses, planFor, proofTimes } from '../worker/keeper/plan';
import { deadlineProof, touchProof } from '../worker/keeper/proof';
import { deadlineDecision, fallbackAt, retryDelayMs, settleAt, touchDecision } from '../worker/keeper/schedule';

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
  const state = (over: Partial<{ nextAttemptAt: number; touchSeenAt: number | null }> = {}) => ({ ...bet, nextAttemptAt: 0, ...over });

  it('backs off 2, 4, 8, 16, then 30 s; honours a 429 retry-after', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map((n) => retryDelayMs(n))).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(retryDelayMs(1, { retryAfterS: 45 })).toBe(45_000);
  });

  it('waits until deadline + 2 s, then settles with a proof', () => {
    expect(deadlineDecision(plans.above, state(), ms(DEADLINE))).toEqual({ kind: 'wait', until: settleAt(DEADLINE) });
    expect(settleAt(DEADLINE)).toBe(ms(DEADLINE + 2));
    expect(deadlineDecision(plans.above, state(), ms(DEADLINE + 2))).toEqual({ kind: 'proof' });
  });

  it('after a failure waits for nextAttemptAt, never past the fallback', () => {
    const now = ms(DEADLINE + 5);
    expect(deadlineDecision(plans.above, state({ nextAttemptAt: now + 4_000 }), now)).toEqual({ kind: 'wait', until: now + 4_000 });
    expect(deadlineDecision(plans.above, state({ nextAttemptAt: ms(DEADLINE + 9999) }), now)).toEqual({ kind: 'wait', until: fallbackAt(DEADLINE) });
  });

  it('falls back to an empty proof at deadline + GRACE + 30 s', () => {
    expect(fallbackAt(DEADLINE)).toBe(ms(DEADLINE + 630));
    expect(deadlineDecision(plans.above, state(), ms(DEADLINE + 629)).kind).toBe('proof');
    const d = deadlineDecision(plans.above, state({ nextAttemptAt: ms(DEADLINE + 700) }), ms(DEADLINE + 630));
    expect(d.kind).toBe('empty');
  });

  it('a closed market (TSLA on Saturday) skips Hermes and refunds after the grace period', () => {
    const sat = Date.parse('2026-12-05T15:00:00Z') / 1000;
    const closed = { startAt: sat - 300, deadline: sat, nextAttemptAt: 0 };
    expect(plans.tsla.feeds[0]!.toLowerCase()).toBe(TSLA);
    expect(deadlineDecision(plans.tsla, closed, ms(sat + 2))).toEqual({ kind: 'wait', until: fallbackAt(sat) });
    const d = deadlineDecision(plans.tsla, closed, fallbackAt(sat));
    expect(d).toMatchObject({ kind: 'empty', reason: expect.stringMatching(/market closed/) });
  });

  it('touch: watches until a crossing; a seen crossing settles with a proof; none by the fallback settles No', () => {
    expect(touchDecision(state(), ms(START - 10))).toEqual({ kind: 'wait', until: ms(START) });
    expect(touchDecision(state(), ms(START + 10))).toEqual({ kind: 'wait', until: ms(START + 13) });
    expect(touchDecision(state({ touchSeenAt: START + 42 }), ms(START + 43))).toEqual({ kind: 'proof' });
    expect(touchDecision(state({ touchSeenAt: START + 42, nextAttemptAt: ms(START + 60) }), ms(START + 43))).toEqual({ kind: 'wait', until: ms(START + 60) });
    // A crossing seen keeps being proven even after the fallback time (an empty proof would settle No).
    expect(touchDecision(state({ touchSeenAt: START + 42 }), fallbackAt(DEADLINE) + 1)).toEqual({ kind: 'proof' });
    expect(touchDecision(state(), fallbackAt(DEADLINE)).kind).toBe('empty');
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
    const res = await relayer.send({ functionName: 'settle', args: [SEPOLIA.firstId + 7n, '0x'] });
    expect(res).toEqual({ txHash, gasUsed: 400_000n, ok: true });
    expect(methods.indexOf('eth_call')).toBeLessThan(methods.indexOf('eth_estimateGas'));
    expect(methods.indexOf('eth_estimateGas')).toBeLessThan(methods.indexOf('eth_sendRawTransaction'));
    const tx = parseTransaction(raw!);
    expect(tx.gas).toBe(600_000n);
    expect(tx.to?.toLowerCase()).toBe(SEPOLIA.oddsBook.toLowerCase());
  });
});
