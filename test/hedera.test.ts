// Hedera side (D46): the money paths. The guardrails that decide whether the AI agent may send a
// transaction, the replay that turns the public log back into bets and results, and the decoder for
// what the mirror node returns.
import { describe, expect, it } from 'vitest';
import {
  HEDERA,
  Kind,
  LIMITS,
  betResult,
  checkGuardrails,
  claimText,
  decodeChainlinkAtTime,
  decodeTopicMessages,
  encodeChainlinkAtTime,
  level18,
  moneyLine,
  replay,
  standing,
  topicMessagesUrl,
  type DecisionMsg,
  type GuardInput,
  type LogEntry,
  type LogMsg,
  type MirrorMessage,
  type Role,
} from '../core/hedera';
import { verdict, type Waiting } from '../worker/hedera/ai';
import { parseRss } from '../worker/hedera/headlines';
import { ownerList } from '../worker/hedera/routes';

const T = 1_796_482_800; // a deadline, unix seconds

const ok: GuardInput = {
  action: 'take',
  stake: 2_000_000,
  secondsToDeadline: 300,
  priceAge: 120,
  formulaEdge: -0.02,
  balance: 1_000_000_000,
  open: 0,
  result24h: 0,
  halted: false,
};
const failed = (g: Partial<GuardInput>) =>
  checkGuardrails({ ...ok, ...g })
    .checks.filter((c) => !c.ok)
    .map((c) => c.k);

describe('guardrails', () => {
  it('lets a small, well-timed bet through and lists every check', () => {
    const r = checkGuardrails(ok);
    expect(r.status).toBe('approved');
    expect(r.checks.map((c) => c.k)).toEqual([
      'kill switch',
      'one-bet limit',
      'money at risk',
      'daily loss stop',
      'balance',
      'time left',
      'fresh price',
      'price sanity',
      'person approves',
    ]);
    expect(r.checks.every((c) => c.ok)).toBe(true);
  });

  it('sends a bet above the approval line to a person, and only then', () => {
    expect(checkGuardrails({ ...ok, stake: LIMITS.approvalAbove }).status).toBe('approved');
    expect(checkGuardrails({ ...ok, stake: LIMITS.approvalAbove + 1 }).status).toBe('needs_approval');
    expect(checkGuardrails({ ...ok, stake: LIMITS.maxStake }).status).toBe('needs_approval');
  });

  it('blocks each broken limit by name', () => {
    expect(failed({ stake: LIMITS.maxStake + 1 })).toEqual(['one-bet limit']);
    expect(failed({ stake: 0 })).toEqual(['one-bet limit']);
    expect(failed({ open: LIMITS.maxOpen - 1_000_000 })).toEqual(['money at risk']);
    expect(failed({ result24h: -LIMITS.dailyLossStop })).toEqual(['daily loss stop']);
    expect(failed({ balance: 1_000_000 })).toEqual(['balance']);
    expect(failed({ secondsToDeadline: LIMITS.minSecondsToDeadline - 1 })).toEqual(['time left']);
    expect(failed({ priceAge: LIMITS.maxPriceAge + 1 })).toEqual(['fresh price']);
    expect(failed({ formulaEdge: LIMITS.worstFormulaEdge - 0.01 })).toEqual(['price sanity']);
    expect(failed({ halted: true })).toEqual(['kill switch']);
  });

  it('never asks a person about a bet that is already blocked', () => {
    const r = checkGuardrails({ ...ok, stake: 4_000_000, halted: true });
    expect(r.status).toBe('blocked');
    expect(r.checks.some((c) => c.k === 'person approves')).toBe(false);
  });

  it('has nothing to check on a pass', () => {
    expect(checkGuardrails({ ...ok, action: 'pass', stake: 0, halted: true })).toEqual({ checks: [], status: 'approved' });
  });
});

describe('questions', () => {
  it('encodes a claim the way ChainlinkAtTimeSource reads it, and back', () => {
    const params = encodeChainlinkAtTime('HBAR', Kind.Below, level18('HBAR', 0.044321));
    expect(decodeChainlinkAtTime(params)).toEqual({ asset: 'HBAR', kind: Kind.Below, a: 44_320_000_000_000_000n });
  });

  it('words a claim and its price in money', () => {
    expect(claimText({ asset: 'BTC', kind: 'above', line: 43128, deadline: T })).toMatch(/^BTC above \$43,128 at \d\d:\d\d UTC$/);
    expect(moneyLine(2_000_000, 3_100_000)).toBe('Stake $2 to win $3.10');
  });
});

// ---- the log ----------------------------------------------------------------------------------

let seq = 0;
const entry = (by: Role | 'unknown', msg: LogMsg, at = T - 600): LogEntry => ({ seq: ++seq, at, by, msg });
const quote = (offer: number, by: Role = 'quoter') =>
  entry(by, { t: 'quote', offer, asset: 'ETH', kind: 'above', line: 1300, deadline: T, expires: T - 150, stake: 3_000_000, want: 2_000_000, tx: '0xq' });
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
    model: 'test',
    seen: { headlines: 0 },
    checks: [],
    status: 'approved',
    ...over,
  });

describe('replay', () => {
  it('turns quote, decision, executed and settled into a bet with a result for each side', () => {
    const s = replay([
      quote(1),
      decision('d1'),
      entry('aiAgent', { t: 'executed', id: 'd1', tx: '0xt', bet: 7, matched: 3_000_000 }),
      entry('quoter', { t: 'settled', bet: 7, outcome: 'no', price: 1288, tx: '0xs' }, T + 10),
    ]);
    const bet = s.bets.get(7)!;
    expect(bet).toMatchObject({ offerer: 'quoter', taker: 'aiAgent', offererStake: 3_000_000, takerStake: 2_000_000, outcome: 'no', decision: 'd1' });
    expect(s.offers.get(1)!.left).toBe(0);
    // The claim failed, so the taker wins the offerer's $3 less the fee: 1% of the $5 pot.
    expect(betResult(bet, 'aiAgent')).toBe(2_950_000);
    expect(betResult(bet, 'quoter')).toBe(-3_000_000);
    expect(standing(s, 'aiAgent', T + 20)).toEqual({ open: 0, result: 2_950_000, bets: 1, won: 1, lost: 0 });
    expect(standing(s, 'quoter', T + 20)).toMatchObject({ result: -3_000_000, lost: 1 });
    expect(s.decisions[0]).toMatchObject({ tx: '0xt', bet: 7 });
  });

  it('counts live bets and open offers as money at risk, and returns nothing on a refund', () => {
    const live = replay([quote(1), quote(2), entry('aiAgent', { t: 'taken', offer: 1, bet: 3, stake: 1_000_000, matched: 1_500_000, tx: '0xt' })]);
    // Offer 1: $1.50 matched in the bet plus $1.50 still on offer; offer 2: $3 on offer.
    expect(standing(live, 'quoter', T - 300).open).toBe(6_000_000);
    expect(standing(live, 'aiAgent', T - 300).open).toBe(1_000_000);
    // Once the offers have run out, only the live bet is at risk.
    expect(standing(live, 'quoter', T - 100).open).toBe(1_500_000);
    const refunded = replay([entry('quoter', { t: 'settled', bet: 3, outcome: 'refund', price: 1300, tx: '0xs' })], live);
    expect(betResult(refunded.bets.get(3)!, 'aiAgent')).toBe(0);
  });

  it("adds the AI agent's own offer when its post goes through, and closes offers that ran out", () => {
    const s = replay([
      decision('d2', { action: 'post', offer: undefined, expires: T - 150, stake: 2_000_000, win: 2_000_000 }),
      entry('aiAgent', { t: 'executed', id: 'd2', tx: '0xp', offer: 9 }),
      entry('quoter', { t: 'taken', offer: 9, bet: 4, stake: 2_000_000, matched: 2_000_000, tx: '0xt' }),
      quote(10),
      entry('quoter', { t: 'closed', offer: 10, tx: '0xc' }),
    ]);
    expect(s.offers.get(9)).toMatchObject({ by: 'aiAgent', left: 0 });
    expect(s.bets.get(4)).toMatchObject({ offerer: 'aiAgent', taker: 'quoter' });
    expect(s.offers.get(10)!.closed).toBe(true);
  });

  it('believes the account that paid, not the message', () => {
    const s = replay([
      quote(1),
      decision('d3', { status: 'needs_approval', stake: 4_000_000 }),
      entry('quoter', { t: 'approval', id: 'd3', ok: true }),
      entry('aiAgent', { t: 'approval', id: 'd3', ok: true }),
      entry('unknown', { t: 'approval', id: 'd3', ok: true }),
      entry('aiAgent', { t: 'halt', on: true }),
      entry('unknown', quote(50).msg),
      entry('quoter', decision('d4').msg),
    ]);
    expect(s.decisions.map((d) => d.id)).toEqual(['d3']);
    expect(s.decisions[0]!.approval).toBeUndefined();
    expect(s.halted).toBe(false);
    expect(s.offers.has(50)).toBe(false);

    replay([entry('owner', { t: 'approval', id: 'd3', ok: true }), entry('owner', { t: 'halt', on: true })], s);
    expect(s.decisions[0]!.approval).toBe(true);
    expect(s.halted).toBe(true);
    // A second answer does not overwrite the first.
    replay([entry('owner', { t: 'approval', id: 'd3', ok: false })], s);
    expect(s.decisions[0]!.approval).toBe(true);
  });
});

// ---- the mirror node --------------------------------------------------------------------------

const b64 = (s: string) => btoa(s);
const mirror = (n: number, payer: string, message: string, chunk?: MirrorMessage['chunk_info']): MirrorMessage => ({
  sequence_number: n,
  consensus_timestamp: `${T + n}.000000001`,
  payer_account_id: payer,
  message,
  chunk_info: chunk ?? null,
});

describe('mirror node messages', () => {
  it('joins a long message from its pieces and names the author by the paying account', () => {
    const json = JSON.stringify(decision('d5', { reason: 'x'.repeat(900) }).msg);
    const cut = 700;
    const id = { account_id: HEDERA.agents.aiAgent.accountId, transaction_valid_start: '1.2' };
    const out = decodeTopicMessages([
      mirror(1, HEDERA.agents.quoter.accountId, b64(JSON.stringify(quote(1).msg))),
      mirror(2, HEDERA.agents.aiAgent.accountId, b64(json.slice(0, cut)), { number: 1, total: 2, initial_transaction_id: id }),
      mirror(3, '0.0.5', b64('hello, not ours')),
      mirror(4, HEDERA.agents.aiAgent.accountId, b64(json.slice(cut)), { number: 2, total: 2, initial_transaction_id: id }),
      mirror(5, '0.0.5', b64(JSON.stringify({ t: 'halt', on: true }))),
    ]);
    expect(out.map((e) => [e.seq, e.by, e.msg.t])).toEqual([
      [1, 'quoter', 'quote'],
      [4, 'aiAgent', 'decision'],
      [5, 'unknown', 'halt'],
    ]);
    expect((out[1]!.msg as DecisionMsg).reason).toHaveLength(900);
    expect(out[1]!.ts).toBe(`${T + 4}.000000001`);
  });

  it('leaves out a message whose last piece has not arrived', () => {
    const id = { account_id: HEDERA.agents.aiAgent.accountId, transaction_valid_start: '1.3' };
    expect(decodeTopicMessages([mirror(1, HEDERA.agents.aiAgent.accountId, b64('{"t":"deci'), { number: 1, total: 2, initial_transaction_id: id })])).toEqual([]);
  });

  it('asks for messages from the next sequence number (the mirror node rejects "gt:0")', () => {
    expect(topicMessagesUrl()).toContain('sequencenumber=gte:1');
    expect(topicMessagesUrl(41, 25)).toMatch(/limit=25&sequencenumber=gte:42$/);
  });
});

describe('headlines', () => {
  it('reads titles and times from RSS and drops items without a date', () => {
    const xml = `<rss><channel><title>Feed</title>
      <item><title><![CDATA[Bitcoin &amp; ether slip]]></title><pubDate>Sat, 05 Dec 2026 14:00:00 GMT</pubDate></item>
      <item><title>No date here</title></item>
      <item><title>Hedera&#39;s council adds a member</title><pubDate>Sat, 05 Dec 2026 13:30:00 GMT</pubDate></item>
    </channel></rss>`;
    expect(parseRss(xml)).toEqual([
      { title: 'Bitcoin & ether slip', at: Date.parse('2026-12-05T14:00:00Z') / 1000 },
      { title: "Hedera's council adds a member", at: Date.parse('2026-12-05T13:30:00Z') / 1000 },
    ]);
  });
});

// ---- the server desk (plan 07, D58) -------------------------------------------------------------

describe('a bet waiting for a person', () => {
  const at = 1_000;
  const w = (over: Partial<Waiting> = {}): Waiting => ({
    id: 'd00001',
    plan: { action: 'take', offer: 1, stake: 4_000_000 },
    at,
    needsApproval: true,
    stage: 'waiting',
    ...over,
  });

  it('goes straight out when it needs nobody', () => {
    expect(verdict(w({ needsApproval: false }), undefined, at + 1)).toBe('send');
  });
  it('goes out once the owner approves, and is dropped when the owner says no', () => {
    expect(verdict(w(), true, at + 5)).toBe('send');
    expect(verdict(w(), false, at + 5)).toBe('no');
  });
  it('keeps waiting, then gives up after the approval window', () => {
    // D88: it waits until its own `until` (90 s before the offer closes); older ones waited 120 s.
    expect(verdict(w({ until: at + 400 }), undefined, at + 400)).toBe('wait');
    expect(verdict(w({ until: at + 400 }), undefined, at + 401)).toBe('timeout');
    expect(verdict(w(), undefined, at + 120)).toBe('wait');
    expect(verdict(w(), undefined, at + 121)).toBe('timeout');
  });
  it('counts a button press before the mirror node shows it, and it wins over the topic', () => {
    expect(verdict(w({ answer: true }), undefined, at + 5)).toBe('send');
    expect(verdict(w({ answer: false }), true, at + 5)).toBe('no');
    // An answer that arrived in time still counts after the window.
    expect(verdict(w({ answer: true }), undefined, at + LIMITS.approvalWait + 30)).toBe('send');
  });
});

describe("the owner's buttons", () => {
  it("count as the owner when the server's desk account paid for them", () => {
    const desk = HEDERA.desk!.accountId;
    const out = decodeTopicMessages([
      mirror(1, HEDERA.agents.aiAgent.accountId, b64(JSON.stringify(decision('d9', { status: 'needs_approval' }).msg))),
      mirror(2, desk, b64(JSON.stringify({ t: 'approval', id: 'd9', ok: true }))),
      mirror(3, desk, b64(JSON.stringify({ t: 'halt', on: true }))),
    ]);
    expect(out.map((e) => e.by)).toEqual(['aiAgent', 'owner', 'owner']);
    const s = replay(out);
    expect(s.decisions[0]!.approval).toBe(true);
    expect(s.halted).toBe(true);
  });

  it('read the owner list from commas, spaces or new lines, ignoring case', () => {
    expect([...ownerList(' Alice.oddsdesk.eth, 0xAbC\nbob.eth ')]).toEqual(['alice.oddsdesk.eth', '0xabc', 'bob.eth']);
    expect(ownerList(undefined).size).toBe(0);
  });
});
