// The open Hedera book (D89) and scheduled settlement (D90): the money paths. An outside player's take replays into
// a bet the formula settles and scores; a scheduled bet is left to Hedera; the unsigned transactions an outside agent
// signs carry the amounts the contract will move. No network: every read from Hedera is swapped out.
import { decodeFunctionData, erc20Abi, maxUint256, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { oddsBookAbi } from '../core/abi';
import { testUsdAbi } from '../core/hedera-abi';
import { HEDERA, betResult, decodeChainlinkAtTime, levelUsd, replay, standing, type LogEntry, type LogMsg, type Role } from '../core/hedera';
import { betsToArm, MIN_SCHEDULED_POT } from '../worker/hedera/openbook';
import { buildHederaTx, fundingFor, hederaDecisions, hederaOffers, matchedFor, publicBet, snapshot, type BookSnapshot, type HederaStep } from '../worker/hedera/public';
import { BadRequest as ServiceError } from '../worker/live/params';

const T = 1_796_482_800; // a deadline, unix seconds
const OUTSIDE = '0x1111111111111111111111111111111111111111';
let seq = 0;
const entry = (by: Role | 'unknown', msg: LogMsg, at = T - 600): LogEntry => ({ seq: ++seq, at, by, msg });
const quote = (offer: number, deadline = T, expires = T - 150): LogEntry =>
  entry('quoter', { t: 'quote', offer, asset: 'HBAR', kind: 'above', line: 0.0501, deadline, expires, stake: 4_000_000, want: 3_000_000, tx: '0xq' });
const outsideTake = (offer: number, bet: number): LogEntry =>
  entry('quoter', { t: 'taken', offer, bet, stake: 3_000_000, matched: 4_000_000, tx: '0xt', taker: OUTSIDE });

describe('an outside player on the Hedera book', () => {
  it('replays a take the formula recorded as a bet against an outside player', () => {
    const s = replay([quote(1), outsideTake(1, 7)]);
    const b = s.bets.get(7)!;
    expect(b).toMatchObject({ offerer: 'quoter', taker: 'unknown', takerAddress: OUTSIDE, offererStake: 4_000_000, takerStake: 3_000_000 });
    expect(s.offers.get(1)!.left).toBe(0);
    // Its money counts for the formula and never for the AI agent.
    expect(standing(s, 'quoter', T - 100).open).toBe(4_000_000);
    expect(standing(s, 'aiAgent', T - 100).bets).toBe(0);
  });

  it('scores the formula when the outside player wins, and when it loses', () => {
    const lost = replay([quote(1), outsideTake(1, 7), entry('quoter', { t: 'settled', bet: 7, outcome: 'no', price: 0.05, tx: '0xs' })]);
    expect(betResult(lost.bets.get(7)!, 'quoter')).toBe(-4_000_000);
    const won = replay([quote(1), outsideTake(1, 7), entry('quoter', { t: 'settled', bet: 7, outcome: 'yes', price: 0.051, tx: '0xs' })]);
    expect(betResult(won.bets.get(7)!, 'quoter')).toBe(3_000_000 - 70_000); // their $3 less 1% of the $7 pot
  });

  it('counts a take once even when it is written twice', () => {
    const s = replay([quote(1), outsideTake(1, 7), outsideTake(1, 7)]);
    expect(s.bets.size).toBe(1);
    expect(s.offers.get(1)!.left).toBe(0);
  });

  it('ignores a take written by an account that is not ours', () => {
    const s = replay([quote(1), entry('unknown', { t: 'taken', offer: 1, bet: 7, stake: 3_000_000, matched: 4_000_000, tx: '0xt' })]);
    expect(s.bets.size).toBe(0);
  });

  it('describes the bet for an outside agent, with what the winner is paid', () => {
    const s = replay([quote(1), outsideTake(1, 7), entry('quoter', { t: 'settled', bet: 7, outcome: 'no', price: 0.05, tx: '0xs' })]);
    const v = publicBet(s.bets.get(7)!);
    expect(v.taker.who).toBe(`an outside player (${OUTSIDE})`);
    expect(v.taker.says).toBe('HBAR below $0.05010 at 15:00 UTC');
    expect(v).toMatchObject({ state: 'settled', winner: 'the outside player', paid: '$6.93' }); // $7 pot less the 1% fee
  });
});

describe('scheduled settlement (HIP-1215)', () => {
  it('records when Hedera settles a bet, and that it did', () => {
    const s = replay([
      quote(1),
      outsideTake(1, 7),
      entry('quoter', { t: 'scheduled', bet: 7, at: T + 5, schedule: '0x0000000000000000000000000000000000b4c3e1', tx: '0xa' }),
      entry('quoter', { t: 'settled', bet: 7, outcome: 'yes', price: 0.051, tx: '', via: 'schedule' }),
    ]);
    const b = s.bets.get(7)!;
    expect(b).toMatchObject({ settlesAt: T + 5, outcome: 'yes', via: 'schedule' });
    expect(b.settleTx).toBeUndefined();
    expect(publicBet(b).settledBy).toMatch(/scheduled call/);
  });

  it('keeps the first schedule and ignores one from an account that is not ours', () => {
    const s = replay([
      quote(1),
      outsideTake(1, 7),
      entry('unknown', { t: 'scheduled', bet: 7, at: T + 999, schedule: '0x01', tx: '0xz' }),
      entry('quoter', { t: 'scheduled', bet: 7, at: T + 5, schedule: '0x02', tx: '0xa' }),
      entry('quoter', { t: 'scheduled', bet: 7, at: T + 9, schedule: '0x03', tx: '0xb' }),
    ]);
    expect(s.bets.get(7)).toMatchObject({ settlesAt: T + 5, schedule: '0x02' });
  });

  it('arms live bets of $1 or more, once, while there is time', () => {
    const small = (offer: number, bet: number): LogEntry[] => [
      entry('quoter', { t: 'quote', offer, asset: 'BTC', kind: 'below', line: 45_000, deadline: T, expires: T - 150, stake: 600_000, want: 399_999, tx: '0xq' }),
      entry('quoter', { t: 'taken', offer, bet, stake: 399_999, matched: 600_000, tx: '0xt', taker: OUTSIDE }),
    ];
    const s = replay([
      quote(1),
      outsideTake(1, 10), // $7: armed
      quote(2),
      outsideTake(2, 11),
      entry('quoter', { t: 'scheduled', bet: 11, at: T + 5, schedule: '0x02', tx: '0xa' }), // already scheduled
      quote(3),
      outsideTake(3, 12),
      entry('quoter', { t: 'settled', bet: 12, outcome: 'yes', price: 0.051, tx: '0xs' }), // already settled
      ...small(4, 13), // $0.999999: too small
      quote(5),
      outsideTake(5, 14), // tried before
    ]);
    expect(MIN_SCHEDULED_POT).toBe(1_000_000);
    expect(betsToArm(s, [14], T - 600)).toEqual([10]);
    expect(betsToArm(s, [], T - 10)).toEqual([]); // too close to the deadline: the formula settles it
  });
});

describe('what an outside agent signs', () => {
  const s: BookSnapshot = snapshot(replay([quote(1, T, T - 150)]));
  const FROM = '0x2222222222222222222222222222222222222222' as Hex;
  const reads = (left = 3_000_000n, offererLeft = 4_000_000n, funding: HederaStep[] = []) => ({
    gasPrice: async () => 710_000_000_000n,
    offer: async () => ({ open: true, expiresAt: BigInt(T - 150), offerer: HEDERA.agents.quoter.address as Hex, takerRemaining: left, offererRemaining: offererLeft }) as never,
    funding: async () => funding,
  });
  const realNow = Date.now;
  const at = (t: number, fn: () => Promise<void>) => async () => {
    Date.now = () => t * 1000;
    try {
      await fn();
    } finally {
      Date.now = realNow;
    }
  };

  it('lists open offers as money for the taker, with the side the taker backs', () =>
    at(T - 600, async () => {
      const r = hederaOffers(s);
      expect(r.offers).toHaveLength(1);
      expect(r.offers[0]).toMatchObject({ offer: 1, by: 'the formula', claim: 'HBAR above $0.05010 at 15:00 UTC', youBack: 'HBAR below $0.05010 at 15:00 UTC' });
      expect(r.offers[0]!.toTake).toMatchObject({ money: 'Stake $3 to win $4', stakeUnits: 3_000_000, winUnits: 4_000_000 });
      expect(hederaOffers(s, { asset: 'BTC' }).offers).toHaveLength(0);
    })());

  it('builds a $2 take with the amount the contract will match', () =>
    at(T - 600, async () => {
      const r = await buildHederaTx(s, { action: 'take', offer: 1, stake: 2, from: FROM }, reads());
      const take = decodeFunctionData({ abi: oddsBookAbi, data: r.steps.at(-1)!.data });
      expect(take.functionName).toBe('take');
      expect(take.args).toEqual([1n, 2_000_000n]);
      expect(r.steps.at(-1)!.to).toBe(HEDERA.oddsBook);
      // 2 × 4/3 rounded down, as OddsBook.take computes the offerer's slice.
      expect(matchedFor(2_000_000n, 4_000_000n, 3_000_000n)).toBe(2_666_666n);
      expect(r.money).toBe('Stake $2 to win $2.67');
      expect(r.youBack).toBe('HBAR below $0.05010 at 15:00 UTC');
      expect(r).toMatchObject({ chainId: 296, gasPrice: '710000000000' });
    })());

  it('takes all that is left when no stake is given, with nothing stranded', () =>
    at(T - 600, async () => {
      const r = await buildHederaTx(s, { action: 'take', offer: 1 }, reads(1_000_001n, 1_333_335n));
      expect(decodeFunctionData({ abi: oddsBookAbi, data: r.steps[0]!.data }).args).toEqual([1n, 1_000_001n]);
      expect(matchedFor(1_000_001n, 1_333_335n, 1_000_001n)).toBe(1_333_335n);
    })());

  it('puts the mint and approve steps first when the wallet needs them', () =>
    at(T - 600, async () => {
      const mint: HederaStep = { label: 'mint', to: HEDERA.testUsd, data: '0x40c10f19', value: '0', gas: '90000' };
      const approve: HederaStep = { label: 'approve', to: HEDERA.testUsd, data: '0x095ea7b3', value: '0', gas: '70000' };
      const r = await buildHederaTx(s, { action: 'take', offer: 1, stake: 2, from: FROM }, reads(undefined, undefined, [mint, approve]));
      expect(r.steps.map((x) => x.label)).toEqual(['mint', 'approve', 'Take offer 1: Stake $2 to win $2.67']);
    })());

  it('refuses takes the contract would refuse', () =>
    at(T - 600, async () => {
      const refusal = async (input: Parameters<typeof buildHederaTx>[1], r = reads()) => {
        const e = await buildHederaTx(s, input, r).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(ServiceError);
        return (e as ServiceError).message;
      };
      expect(await refusal({ action: 'take', offer: 1, stake: 3.5 })).toMatch(/only \$3 left/);
      expect(await refusal({ action: 'take', offer: 1, stake: 0 })).toMatch(/above 0/);
      expect(await refusal({ action: 'take', offer: 1, from: HEDERA.agents.quoter.address })).toMatch(/your own offer/);
      expect(await refusal({ action: 'take', offer: 1, from: 'not-an-address' })).toMatch(/0x address/);
      expect(await refusal({ action: 'take', offer: 1, stake: 0.000001 }, reads(3_000_000n, 1n))).toMatch(/too small/);
      const closed = { ...reads(), offer: async () => ({ open: false }) as never };
      expect(await refusal({ action: 'take', offer: 1 }, closed)).toMatch(/closed/);
    })());

  it('builds an offer on Chainlink with the deadline on a whole minute, and refuses one over $100', () =>
    at(T - 600, async () => {
      const r = await buildHederaTx(s, { action: 'post', asset: 'hbar', kind: 'below', line: 0.0499, minutes: 20, stake: 3, want: 2 }, reads());
      const call = decodeFunctionData({ abi: oddsBookAbi, data: r.steps[0]!.data });
      expect(call.functionName).toBe('postOffer');
      const input = (call.args as readonly [{ source: Hex; params: Hex; offererStake: bigint; takerStake: bigint; expiresAt: bigint; deadline: bigint }])[0];
      expect(input.source.toLowerCase()).toBe(HEDERA.source);
      expect(input).toMatchObject({ offererStake: 3_000_000n, takerStake: 2_000_000n, deadline: BigInt(T - 600 + 1200), expiresAt: BigInt(T - 600 + 1200 - 120) });
      const q = decodeChainlinkAtTime(input.params)!;
      expect(q.asset).toBe('HBAR');
      expect(q.kind).toBe(1);
      expect(levelUsd(q.a)).toBe(0.0499);
      expect(r.money).toBe('Stake $3 to win $2');

      const e = await buildHederaTx(s, { action: 'post', asset: 'ETH', kind: 'above', line: 1400, minutes: 20, stake: 60, want: 41 }, reads()).catch((x: unknown) => x);
      expect((e as ServiceError).message).toMatch(/at most \$100/);
      const bad = await buildHederaTx(s, { action: 'post', asset: 'DOGE', kind: 'above', line: 1, minutes: 20, stake: 1, want: 1 }, reads()).catch((x: unknown) => x);
      expect((bad as ServiceError).status).toBe(400);
    })());

  it('mints test dollars to the player and approves the book only when needed', () => {
    const steps = fundingFor(FROM, 2_000_000n, 500_000n, 0n);
    expect(steps.map((x) => x.to)).toEqual([HEDERA.testUsd, HEDERA.testUsd]);
    expect(decodeFunctionData({ abi: testUsdAbi, data: steps[0]!.data }).args).toEqual([FROM, 20_000_000n]); // $20: ten $2 bets
    const [spender, amount] = decodeFunctionData({ abi: erc20Abi, data: steps[1]!.data }).args as [Hex, bigint];
    expect([spender.toLowerCase(), amount]).toEqual([HEDERA.oddsBook, maxUint256]);
    expect(fundingFor(FROM, 50_000_000n, 0n, maxUint256)[0]!.label).toMatch(/Mint \$50/); // a big post mints what it needs
    expect(fundingFor(FROM, 2_000_000n, 2_000_000n, 2_000_000n)).toEqual([]);
  });

  it("shows the AI agent's decisions newest first, with money and checks", () => {
    const d = snapshot(
      replay([
        entry('aiAgent', { t: 'decision', id: 'd1', action: 'pass', stake: 0, win: 0, reason: 'nothing good', confidence: 'low', model: 'm', seen: { headlines: 3 }, checks: [], status: 'approved' }),
        entry('aiAgent', { t: 'decision', id: 'd2', action: 'take', offer: 1, stake: 2_000_000, win: 2_666_666, reason: 'cheap', confidence: 'medium', model: 'm', seen: { headlines: 3 }, checks: [{ k: 'balance', ok: true, note: '$900' }], status: 'approved' }),
      ]),
    );
    const r = hederaDecisions(d, { limit: 5 });
    expect(r.decisions.map((x) => x.id)).toEqual(['d2', 'd1']);
    expect(r.decisions[0]).toMatchObject({ money: 'Stake $2 to win $2.67', checks: [{ k: 'balance', ok: true }] });
    expect(r.summary).toMatch(/1 bet or offer, 1 passes/);
  });
});
