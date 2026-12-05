// The agent mind's hard limits: the price clamp band, the thinking budget and
// pay-for-thinking, stake caps, strict tool-input validation, and the loop's
// handling of budgets, bad inputs and model errors (with a fake model).

import { describe, expect, it } from 'vitest';
import { think, type Beta, type BetaParams, type MindHooks } from '../worker/mind/brain';
import { bankrollCheck, clampCheck, dailyBudget, DOLLAR, inferenceCost, mayThink, MAX_STEPS, PAY_BATCH, shouldPay, stakeCap, STEP_ESTIMATE } from '../worker/mind/limits';
import { toolDefinitions, validateTool } from '../worker/mind/tools';
import { buildFixtureMinds } from '../core/fixtures';

const usd = (d: number) => BigInt(Math.round(d * 100)) * 10_000n;

describe('price clamp band', () => {
  it('accepts a price at fair', () => {
    const v = clampCheck(0.6, usd(6), usd(4));
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.fairStake).toBe(usd(6));
      expect(v.needsWhy).toBe(false);
    }
  });
  it('needs a written reason to depart more than two cents per dollar', () => {
    const v = clampCheck(0.6, usd(5.5), usd(4.5));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/departureWhy/);
    const w = clampCheck(0.6, usd(5.5), usd(4.5), 'takers lean yes all afternoon');
    expect(w.ok && w.needsWhy).toBe(true);
  });
  it('refuses a price outside the band whatever the reason', () => {
    const v = clampCheck(0.6, usd(8), usd(2), 'I feel lucky today, really');
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/outside the clamp band.*\$4\.50 to \$7\.50/);
    expect(clampCheck(0.6, usd(4), usd(6), 'cheap on purpose here').ok).toBe(false);
  });
  it('refuses when there is no fair price', () => {
    expect(clampCheck(0, usd(1), usd(1)).ok).toBe(false);
    expect(clampCheck(Number.NaN, usd(1), usd(1)).ok).toBe(false);
  });
});

describe('thinking budget and paying for it', () => {
  it('prices a step from usage, cache reads cheaper than input', () => {
    const fresh = inferenceCost('claude-sonnet-5-5', { input_tokens: 10_000, output_tokens: 1_000 });
    const cached = inferenceCost('claude-sonnet-5-5', { input_tokens: 500, output_tokens: 1_000, cache_read_input_tokens: 9_500 });
    expect(fresh).toBe(30_000n); // $0.02 in + $0.01 out
    expect(cached < fresh).toBe(true);
    expect(inferenceCost('claude-haiku-5-5', { input_tokens: 300, output_tokens: 60 })).toBe(60n);
  });
  it('stops thinking over the daily budget', () => {
    const v = mayThink({ balance: usd(20), owed: 0n, spentToday: dailyBudget(false) - STEP_ESTIMATE + 1n, budget: dailyBudget(false) });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.state).toBe('over-budget');
  });
  it('stops thinking when it cannot pay', () => {
    const v = mayThink({ balance: usd(0.1), owed: usd(0.05), spentToday: 0n, budget: dailyBudget(true) });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.state).toBe('broke');
    expect(mayThink({ balance: usd(5), owed: usd(0.05), spentToday: 0n, budget: dailyBudget(true) }).ok).toBe(true);
  });
  it('pays in batches, or early when about to run dry', () => {
    expect(shouldPay(PAY_BATCH, usd(10))).toBe(true);
    expect(shouldPay(usd(0.05), usd(10))).toBe(false);
    expect(shouldPay(usd(0.05), usd(0.15))).toBe(true);
    expect(shouldPay(0n, usd(0.01))).toBe(false);
  });
  it('caps one action at 30% of free USDC and the max pot', () => {
    expect(stakeCap({ balance: usd(20), owed: 0n, maxPot: 10 })).toBe(usd(6));
    expect(stakeCap({ balance: usd(100), owed: 0n, maxPot: 10 })).toBe(usd(10));
    expect(stakeCap({ balance: usd(1), owed: usd(2), maxPot: 10 })).toBe(0n);
  });
  it('limits a child bankroll', () => {
    expect(bankrollCheck(usd(2), usd(50))).toMatch(/at least/);
    expect(bankrollCheck(usd(11), usd(50))).toMatch(/at most/);
    expect(bankrollCheck(usd(6), usd(10))).toMatch(/half/);
    expect(bankrollCheck(usd(5), usd(10))).toBeNull();
  });
});

describe('tool input validation', () => {
  it('exposes every tool with an object schema and no $schema key', () => {
    const tools = toolDefinitions();
    expect(tools.map((t) => t.name)).toContain('call_out');
    expect(tools.map((t) => t.name)).toContain('fair_price');
    expect(tools.map((t) => t.name)).not.toContain('settle');
    for (const t of tools) {
      expect(t.input_schema.type).toBe('object');
      expect(t.input_schema).not.toHaveProperty('$schema');
    }
  });
  const post = { saw: 'ETH is quiet and the board is thin', thought: 'Posting one fair ETH line at $6 to win $10', template: 'above-below', params: { feed: 'ETH/USD', lineCents: 140000, side: 'above' }, minutes: 60, myStake: 6, theirStake: 4, openMinutes: 10 };
  it('accepts a good input', () => {
    expect(validateTool('post_offer', post).ok).toBe(true);
  });
  it('refuses unknown keys, unknown tools, bad ranges and bad ids', () => {
    expect(validateTool('post_offer', { ...post, settle: true }).ok).toBe(false);
    expect(validateTool('settle_bet', {}).ok).toBe(false);
    expect(validateTool('post_offer', { ...post, myStake: 500 }).ok).toBe(false);
    expect(validateTool('post_offer', { ...post, minutes: 1 }).ok).toBe(false);
    expect(validateTool('post_offer', { ...post, params: { feed: 'ETH/USD', evil: 1 } }).ok).toBe(false);
    expect(validateTool('take', { saw: 'a mispriced offer', thought: 'taking it at $2', offerId: '12; drop', amount: 2 }).ok).toBe(false);
    expect(validateTool('spawn_child', { saw: 'demand for touches', thought: 'a child to test it', label: 'Bad Label', thesis: 'x'.repeat(30), changeMyMind: 'five losses', focus: 'touch', bankroll: 5, margin: 0.04, maxPot: 10 }).ok).toBe(false);
  });
  it('requires saw and thought on every action', () => {
    const { saw: _s, ...noSaw } = post;
    const v = validateTool('post_offer', noSaw);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/saw/);
  });
});

// ---- the loop, with a fake model ---------------------------------------------------------------------

function reply(content: Beta['content'], stop: Beta['stop_reason'] = 'tool_use'): Beta {
  return { id: 'msg', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 200 } } as unknown as Beta;
}
const use = (name: string, input: unknown, id = `tu-${name}`) => ({ type: 'tool_use', id, name, input }) as unknown as Beta['content'][number];

function hooks(over: Partial<MindHooks> = {}) {
  const ran: string[] = [];
  let charged = 0n;
  const h: MindHooks = {
    run: async (name) => {
      ran.push(name);
      return name === 'sleep_until' ? { content: 'sleeping', ends: true } : { content: 'ok' };
    },
    charge: async (c) => {
      charged += c;
    },
    mayThink: async () => ({ ok: true }),
    ...over,
  };
  return { h, ran, charged: () => charged };
}

const sleep = { saw: 'nothing on the board for me', thought: 'Sleeping 20 minutes; thinking costs money', minutes: 20 };

describe('the thinking loop', () => {
  it('runs tools, charges each step and ends on sleep_until', async () => {
    const seen: BetaParams[] = [];
    const script = [reply([use('look_board', {})]), reply([use('sleep_until', sleep)])];
    const { h, ran, charged } = hooks();
    const res = await think(async (req) => (seen.push(req), script.shift()!), [], 'woke', h);
    expect(res.kind).toBe('slept');
    expect(ran).toEqual(['look_board', 'sleep_until']);
    expect(charged()).toBe(2n * inferenceCost('claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 200 }));
    expect(seen[0]!.model).toBe('claude-sonnet-5-5');
    expect(seen[0]!.tool_choice).toBeUndefined();
  });
  it('returns invalid tool inputs to the model as errors, without running them', async () => {
    const msgs: BetaParams['messages'][] = [];
    const script = [reply([use('take', { offerId: 'o-1', amount: 9999 })]), reply([use('sleep_until', sleep)])];
    const { h, ran } = hooks();
    await think(async (req) => (msgs.push(structuredClone(req.messages)), script.shift()!), [], 'woke', h);
    expect(ran).toEqual(['sleep_until']);
    const results = msgs[1]!.at(-1)!.content as Array<{ is_error?: boolean; content: string }>;
    expect(results[0]!.is_error).toBe(true);
    expect(results[0]!.content).toMatch(/invalid input for take/);
  });
  it('stops before a step it cannot afford', async () => {
    let calls = 0;
    const { h } = hooks({ mayThink: async () => (calls++ === 0 ? { ok: true } : { ok: false, state: 'broke', why: 'no money' }) });
    const res = await think(async () => reply([use('look_board', {})]), [], 'woke', h);
    expect(res.kind).toBe('stopped');
    expect(res.steps).toBe(1);
  });
  it('logs a model error and stops: no scripted fallback', async () => {
    const { h, ran } = hooks();
    const res = await think(async () => {
      throw new Error('socket hang up');
    }, [], 'woke', h);
    expect(res.kind).toBe('error');
    expect(ran).toEqual([]);
  });
  it('treats a refusal as an error', async () => {
    const { h } = hooks();
    const res = await think(async () => reply([], 'refusal'), [], 'woke', h);
    expect(res.kind).toBe('error');
  });
  it('gives up after MAX_STEPS', async () => {
    const { h } = hooks();
    let n = 0;
    const res = await think(async () => (n++, reply([use('look_board', {})])), [], 'woke', h);
    expect(res.kind).toBe('limit');
    expect(n).toBe(MAX_STEPS);
  });
});

describe('fixtures for the Grid', () => {
  it('serves journals, callouts, rivals and a lineage with a child named by its parent', () => {
    const m = buildFixtureMinds(1_765_000_000_000);
    expect(m.journals.agent!.length).toBeGreaterThan(0);
    expect(m.callouts.map((c) => c.status).sort()).toEqual(['accepted', 'declined', 'open']);
    const child = m.lineage.find((n) => n.name.startsWith('eth-wicks.'));
    expect(child?.parent).toMatch(/^targets\.agent\./);
    expect(child?.thesis).toBeTruthy();
    for (const js of Object.values(m.journals)) for (const j of js) expect(`${j.saw} ${j.thought}`).not.toMatch(/\d\s*%/);
    expect(m.minds.agent!.ledger.dailyBudget).toBe((3n * DOLLAR).toString());
  });
});
