// Hedera, D86 and D88: the x402 payment for the formula's number (what the seller asks, what it accepts,
// the payment the buyer builds, the buyer's round trip), the guardrail that decides when the AI agent may
// buy at all, the longer approval window, and the scorecard and lessons rebuilt from the topic.
import { describe, expect, it } from 'vitest';
import { SELF } from 'cloudflare:test';
import { HEDERA, LIMITS, approvalUntil, replay, type DecisionMsg, type LogEntry, type LogMsg, type Role } from '../core/hedera';
import {
  X402,
  betsNeedingLessons,
  books,
  claimHeld,
  decisionUntil,
  formatHbar,
  mirrorTxId,
  offersWorthBuying,
  scorecard,
  scorecardText,
  type FairOdds,
  type OfferCandidate,
} from '../core/hedera-judgment';
import { buildPayment, buy, decodeHeader, matchesOurPrice, paymentRequired, requirements, type PaymentPayload, type PaymentRequirements } from '../worker/hedera/x402';

const T = 1_796_482_800; // a deadline, unix seconds
const KEY = `0x${'11'.repeat(32)}` as const; // a throwaway secp256k1 key, never funded
/** A stand-in signed transaction, so the round-trip tests never load @hashgraph/sdk in the workerd pool. */
const stubBuild = async () => btoa('A'.repeat(150));

// ---- x402: what the seller asks and accepts -----------------------------------------------------

describe('x402: the price of the formula’s number', () => {
  it('asks 0.01 HBAR, paid to the formula, with the x402.org facilitator paying the fee', () => {
    expect(requirements()).toEqual({
      scheme: 'exact',
      network: 'hedera:testnet',
      amount: '1000000',
      asset: '0.0.0',
      payTo: HEDERA.agents.quoter.accountId,
      maxTimeoutSeconds: X402.maxTimeoutSeconds,
      extra: { feePayer: '0.0.9185802' },
    });
    expect(formatHbar(X402.priceTinybars)).toBe('0.01 HBAR');
  });

  it('answers 402 with the price in the PAYMENT-REQUIRED header', async () => {
    const r = paymentRequired({ url: 'https://x/fair', description: 'd', mimeType: 'application/json' }, 'PAYMENT-SIGNATURE header is required');
    expect(r.status).toBe(402);
    const asked = decodeHeader<{ x402Version: number; accepts: PaymentRequirements[] }>(r.headers.get('PAYMENT-REQUIRED'));
    expect(asked?.x402Version).toBe(2);
    expect(asked?.accepts).toEqual([requirements()]);
    expect(((await r.json()) as { accepts: unknown[] }).accepts).toHaveLength(1);
  });

  const good = (): PaymentPayload => ({ x402Version: 2, accepted: requirements(), payload: { transaction: 'A'.repeat(200) } });
  it('turns away a payment for another price, seller, fee payer, network or version before the facilitator sees it', () => {
    expect(matchesOurPrice(good())).toBeNull();
    const off = (f: (p: PaymentPayload) => void) => {
      const p = good();
      f(p);
      return matchesOurPrice(p);
    };
    expect(off((p) => (p.accepted.amount = '1'))).toMatch(/amount/);
    expect(off((p) => (p.accepted.payTo = '0.0.666'))).toMatch(/payTo/);
    expect(off((p) => (p.accepted.extra.feePayer = '0.0.666'))).toMatch(/fee payer/);
    expect(off((p) => (p.accepted.network = 'hedera:mainnet'))).toMatch(/network/);
    expect(off((p) => (p.accepted.asset = '0.0.429274'))).toMatch(/asset/);
    expect(off((p) => ((p as { x402Version: number }).x402Version = 1))).toMatch(/version 2/);
    expect(off((p) => (p.payload.transaction = ''))).toMatch(/no transaction/);
    expect(matchesOurPrice(null)).toMatch(/base64 JSON/);
  });

  it('names a facilitator transaction the way HashScan does', () => {
    expect(mirrorTxId('0.0.9185802@1796571304.645932773')).toBe('0.0.9185802-1796571304-645932773');
  });
});

// ---- x402: the payment the buyer builds ---------------------------------------------------------

describe('x402: the payment the AI agent signs', () => {
  // Skipped in CI: it loads the Node build of @hashgraph/sdk, which crashes the workerd test pool (WebSocket 1009,
  // message too large). The live POST /admin/hedera/x402-check signs and settles a real payment instead.
  it.skip('is a transfer of exactly the price from the buyer to the seller, with the facilitator as fee payer, signed by the buyer only', async () => {
    const { PrivateKey, Transaction, TransferTransaction } = await import('@hashgraph/sdk');
    const b64 = await buildPayment({ accountId: '0.0.11747066', key: KEY }, requirements());
    const tx = Transaction.fromBytes(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    expect(tx).toBeInstanceOf(TransferTransaction);
    expect(tx.transactionId?.accountId?.toString()).toBe('0.0.9185802');
    const moves = Object.fromEntries([...(tx as InstanceType<typeof TransferTransaction>).hbarTransfers].map(([acct, h]) => [acct.toString(), h.toTinybars().toNumber()]));
    expect(moves).toEqual({ '0.0.11747066': -1_000_000, [HEDERA.agents.quoter.accountId]: 1_000_000 });
    // Signed by the buyer; the facilitator adds its own signature as fee payer when it settles.
    expect(PrivateKey.fromBytesECDSA(Uint8Array.from({ length: 32 }, () => 0x11)).publicKey.verifyTransaction(tx)).toBe(true);
    expect(PrivateKey.generateECDSA().publicKey.verifyTransaction(tx)).toBe(false);
  });

  it('refuses to build anything but an HBAR payment', async () => {
    await expect(buildPayment({ accountId: '0.0.11747066', key: KEY }, { ...requirements(), asset: '0.0.429274' })).rejects.toThrow(/only HBAR/);
  });
});

// ---- x402: the buyer's round trip ---------------------------------------------------------------

const fair: FairOdds = { offer: 7, claim: 'ETH above $1,300.0 at 18:00 UTC', asset: 'ETH', kind: 'above', line: 1300, deadline: T, chance: 41.5, price: 1295, priceAge: 60, swing: 0.001, saucerHbar: 0.05, at: T - 600 };

describe('x402: buying the formula’s number', () => {
  it('asks, pays from its own account, asks again, and returns the number with the settlement', async () => {
    const seen: (PaymentPayload | null)[] = [];
    const seller = async (req: Request) => {
      const sig = req.headers.get('PAYMENT-SIGNATURE');
      if (!sig) return paymentRequired({ url: req.url, description: 'd', mimeType: 'application/json' }, 'pay first');
      const p = decodeHeader<PaymentPayload>(sig);
      seen.push(p);
      if (matchesOurPrice(p)) return new Response('{}', { status: 402 });
      const s = { success: true, transaction: '0.0.9185802@1796571304.1', payer: '0.0.11747066', network: 'hedera:testnet' };
      return new Response(JSON.stringify(fair), { headers: { 'PAYMENT-RESPONSE': btoa(JSON.stringify(s)) } });
    };
    const got = await buy<FairOdds>('https://x/api/hedera/x402/fair-odds?offer=7', { accountId: '0.0.11747066', key: KEY }, seller, stubBuild);
    expect(got.data.chance).toBe(41.5);
    expect(got.settlement.transaction).toBe('0.0.9185802@1796571304.1');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.accepted).toEqual(requirements());
  });

  it('will not pay a seller who asks more than 0.01 HBAR, and reports a refused payment', async () => {
    const greedy = async () => {
      const body = { x402Version: 2, accepts: [{ ...requirements(), amount: '5000000' }] };
      return new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': btoa(JSON.stringify(body)) } });
    };
    await expect(buy('https://x/f', { accountId: '0.0.11747066', key: KEY }, greedy, stubBuild)).rejects.toThrow(/more than/);

    let n = 0;
    const refusing = async (req: Request) => {
      if (n++ === 0) return paymentRequired({ url: req.url, description: 'd', mimeType: 'application/json' }, 'pay first');
      return new Response('{}', { status: 402, headers: { 'PAYMENT-RESPONSE': btoa(JSON.stringify({ success: false, errorReason: 'insufficient_funds' })) } });
    };
    await expect(buy('https://x/f', { accountId: '0.0.11747066', key: KEY }, refusing, stubBuild)).rejects.toThrow(/insufficient_funds/);
  });

  it('the public route asks which offer before anything else', async () => {
    const r = await SELF.fetch('https://example.com/api/hedera/x402/fair-odds');
    expect(r.status).toBe(400);
  });
});

// ---- guardrails: when it buys, how long a big bet waits -----------------------------------------

describe('guardrails for buying data', () => {
  const c = (offer: number, over: Partial<OfferCandidate> = {}): OfferCandidate => ({ offer, deadline: T, expires: T - 150, takerLeft: 2_000_000n, priceAge: 60, ...over });
  const g = { balance: 100_000_000, open: 0, result24h: 0, halted: false };
  const now = T - 600;

  it('buys only for an offer it could take inside its limits, soonest closing first', () => {
    expect(offersWorthBuying([c(1, { expires: T - 100 }), c(2, { expires: T - 200 })], g, now).map((x) => x.offer)).toEqual([2, 1]);
  });
  it('buys nothing when the kill switch is on, the day’s losses hit the stop, or no money can go at risk', () => {
    expect(offersWorthBuying([c(1)], { ...g, halted: true }, now)).toEqual([]);
    expect(offersWorthBuying([c(1)], { ...g, result24h: -LIMITS.dailyLossStop }, now)).toEqual([]);
    expect(offersWorthBuying([c(1)], { ...g, open: LIMITS.maxOpen }, now)).toEqual([]);
    expect(offersWorthBuying([c(1)], { ...g, balance: 0 }, now)).toEqual([]);
  });
  it('buys nothing for an offer too close to its deadline, closing in seconds, or priced from a stale update', () => {
    expect(offersWorthBuying([c(1, { deadline: now + LIMITS.minSecondsToDeadline - 1, expires: now + 30 })], g, now)).toEqual([]);
    expect(offersWorthBuying([c(1, { expires: now + 10 })], g, now)).toEqual([]);
    expect(offersWorthBuying([c(1, { priceAge: LIMITS.maxPriceAge + 1 })], g, now)).toEqual([]);
  });

  it('lets a big bet wait for a person until 90 s before its offer closes, at most 10 minutes', () => {
    expect(approvalUntil(1000, 1400)).toBe(1310);
    expect(approvalUntil(1000, 5000)).toBe(1600);
    expect(approvalUntil(1000, 1050)).toBe(1000);
    expect(decisionUntil({ at: 1000, until: 1310 })).toBe(1310);
    expect(decisionUntil({ at: 1000 })).toBe(1120); // written before D88
  });
});

// ---- the log: payments, lessons, the scorecard --------------------------------------------------

let seq = 0;
const entry = (by: Role | 'unknown', msg: LogMsg, at = T - 600): LogEntry => ({ seq: ++seq, at, by, msg });
const quote = (offer: number, over: Partial<{ line: number; deadline: number; stake: number; want: number }> = {}) =>
  entry('quoter', { t: 'quote', offer, asset: 'ETH', kind: 'above', line: 1300, deadline: T, expires: T - 150, stake: 3_000_000, want: 2_000_000, tx: '0xq', ...over });
const decision = (id: string, over: Partial<DecisionMsg> = {}) =>
  entry('aiAgent', {
    t: 'decision',
    id,
    action: 'take',
    offer: 1,
    asset: 'ETH',
    kind: 'above',
    line: 1300,
    deadline: T,
    stake: 2_000_000,
    win: 3_000_000,
    reason: 'ETH is $12 under the line with four minutes left.',
    confidence: 'medium',
    chance: 30,
    model: 'test',
    seen: { headlines: 0 },
    checks: [],
    status: 'approved',
    ...over,
  });
const paid = (id: string, by: Role | 'unknown' = 'aiAgent'): LogEntry =>
  entry(by, { t: 'paid', id, to: HEDERA.agents.quoter.accountId, amount: 1_000_000, what: 'fair number for offer 1', offer: 1 });
const earned = (id: string, by: Role | 'unknown' = 'quoter'): LogEntry =>
  entry(by, { t: 'earned', id, from: HEDERA.agents.aiAgent.accountId, amount: 1_000_000, what: 'fair number for offer 1', offer: 1 });

describe('the books', () => {
  it('counts each payment once per side, from the account that paid for the message', () => {
    const s = replay([paid('p1'), paid('p1'), earned('p1'), paid('p2'), earned('p2'), paid('p3', 'unknown'), earned('p4', 'owner')]);
    expect(books(s, 'aiAgent')).toEqual({ earned: 0, spent: 2_000_000, sales: 0, purchases: 2 });
    expect(books(s, 'quoter')).toEqual({ earned: 2_000_000, spent: 0, sales: 2, purchases: 0 });
  });
});

describe('the scorecard', () => {
  // ETH settled at $1,288 for deadline T: "ETH above $1,300" failed, "ETH below $1,300" came true.
  const settle = (bet: number, price = 1288) => entry('quoter', { t: 'settled', bet, outcome: price > 1300 ? 'yes' : 'no', price, tx: '0xs' }, T + 10);
  const base = () => [
    quote(1),
    decision('d1', { chance: 30, seen: { headlines: 0, fair: 45, paid: '0.0.9185802@1.1' } }),
    entry('aiAgent', { t: 'executed', id: 'd1', tx: '0xt', bet: 7, matched: 3_000_000 }),
    settle(7),
  ];

  it('checks each stated chance against the price the bets settled on', () => {
    const s = replay([
      ...base(),
      decision('d2', { action: 'pass', chance: 90, kind: 'below', offer: undefined }),
      decision('d3', { action: 'pass', chance: 50, deadline: T + 600, offer: undefined }), // no answer yet
    ]);
    expect(claimHeld(s, { asset: 'ETH', kind: 'above', line: 1300, deadline: T })).toBe(false);
    expect(claimHeld(s, { asset: 'ETH', kind: 'below', line: 1300, deadline: T })).toBe(true);
    expect(claimHeld(s, { asset: 'ETH', kind: 'below', line: 1288, deadline: T })).toBeNull(); // exactly on the line
    const c = scorecard(s, T + 20);
    expect(c).toMatchObject({ stated: 3, resolved: 2, bets: 1, won: 1, lost: 0, result: 2_950_000, compared: 1 });
    expect(c.buckets.find((b) => b.from === 20)).toMatchObject({ n: 1, said: 30, held: 0 });
    expect(c.buckets.find((b) => b.from === 80)).toMatchObject({ n: 1, said: 90, held: 1 });
    // (0.3 − 0)² and (0.9 − 1)², averaged; the formula's 45 on the one claim it priced: 0.45².
    expect(c.brier).toBe(0.05);
    expect(c.formulaBrier).toBeCloseTo(0.2025, 2);
    expect(scorecardText(c).join(' ')).not.toMatch(/%|percent/);
  });

  it('counts what its passes saved or gave up, once per offer, and leaves out offers it took later', () => {
    const s = replay([
      quote(2, { line: 1280 }), // "above $1,280": came true at $1,288, so taking it would have lost the $2 put in
      decision('d4', { action: 'pass', offer: 2, line: 1280, chance: 70 }),
      decision('d5', { action: 'pass', offer: 2, line: 1280, chance: 75 }),
      quote(3, { line: 1290 }), // "above $1,290": failed, so taking it would have won $3 less the 5¢ fee
      decision('d6', { action: 'pass', offer: 3, line: 1290, chance: 60 }),
      ...base(),
    ]);
    const c = scorecard(s, T + 20);
    expect(c).toMatchObject({ passes: 2, saved: 2_000_000, missed: 2_950_000 });
  });

  it('asks for a lesson only for its own settled bets that stated a chance and have none yet', () => {
    const s = replay([...base(), quote(5), decision('d9', { offer: 5, chance: undefined }), entry('aiAgent', { t: 'executed', id: 'd9', tx: '0xt9', bet: 8, matched: 3_000_000 }), settle(8)]);
    expect(betsNeedingLessons(s).map((x) => x.bet.bet)).toEqual([7]);
    expect(betsNeedingLessons(s, new Set([7]))).toEqual([]);
    replay([entry('aiAgent', { t: 'lesson', bet: 7, decision: 'd1', chance: 30, held: false, text: 'I said 30 in 100 and it failed; keep fading lines $12 away.' })], s);
    replay([entry('aiAgent', { t: 'lesson', bet: 7, text: 'a second lesson for the same bet is ignored' }), entry('quoter', { t: 'lesson', bet: 8, text: 'not the AI agent' })], s);
    expect(s.lessons.map((l) => l.bet)).toEqual([7]);
    expect(betsNeedingLessons(s)).toEqual([]);
    expect(scorecard(s, T + 20).lessons).toBe(1);
  });
});
