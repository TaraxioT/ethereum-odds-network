// D67: a GLM wake through Z.ai's standard (OpenAI-format) endpoint: the request shape, the round trip of a tool
// call, the cost from its usage, and the 429 retry. Fake fetch; no network.

import { describe, expect, it } from 'vitest';
import { thinkWith } from '../worker/mind/brain';
import { GlmError, glmProvider, glmRequest, ZAI_URL } from '../worker/mind/glm';
import { glmCost, PRICES } from '../worker/mind/limits';

type Call = { url: string; init: RequestInit; body: Record<string, unknown> };

function fakeFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  let i = 0;
  const f = async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const r = responses[Math.min(i++, responses.length - 1)]!;
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  };
  return { f, calls };
}

const usage = { prompt_tokens: 10_000, completion_tokens: 1_000, prompt_tokens_details: { cached_tokens: 4_000 } };
const toolTurn = {
  model: 'glm-5.3',
  choices: [
    {
      finish_reason: 'tool_calls',
      message: {
        content: '',
        reasoning_content: 'ETH is quiet; check the fair price first.',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'fair_price', arguments: '{"template":"touch","params":{"feed":"ETH/USD","lineCents":140000,"direction":"up"},"minutes":10,"pot":10}' } }],
      },
    },
  ],
  usage,
};
const sleepTurn = {
  choices: [
    {
      finish_reason: 'tool_calls',
      message: { content: '', tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'sleep_until', arguments: '{"saw":"ETH quiet at $1,378","thought":"Nothing worth a stake now; looking again soon.","minutes":3}' } }] },
    },
  ],
  usage: { prompt_tokens: 12_000, completion_tokens: 200 },
};

const system = [{ type: 'text' as const, text: 'RULES' }, { type: 'text' as const, text: 'WHO YOU ARE' }];

describe('GLM brains', () => {
  it('sends an OpenAI-format request with a top-level reasoning_effort and function tools', () => {
    const body = glmRequest({ model: 'glm-5.3-flash', effort: 'low' }, []);
    expect(body).toMatchObject({ model: 'glm-5.3-flash', reasoning_effort: 'low', tool_choice: 'auto', stream: false });
    const tools = body.tools as Array<{ type: string; function: { name: string; description: string; parameters: { type: string } } }>;
    expect(tools.length).toBeGreaterThan(10);
    expect(tools[0]).toMatchObject({ type: 'function', function: { name: expect.any(String), description: expect.any(String), parameters: { type: 'object' } } });
    expect(glmRequest({ model: 'glm-5.3', effort: 'medium' }, []).reasoning_effort).toBe('high');
    expect(body).not.toHaveProperty('thinking');
  });

  it('runs a wake: tool call, tool result back as role tool, reasoning kept, cost from usage', async () => {
    const { f, calls } = fakeFetch([
      { status: 200, body: toolTurn },
      { status: 200, body: sleepTurn },
    ]);
    const charged: Array<{ cost: bigint; model: string }> = [];
    const ran: string[] = [];
    const p = glmProvider({ apiKey: 'k-test', brain: { model: 'glm-5.3', effort: 'low' }, system, situation: 'WHAT WOKE YOU: heartbeat', fetch: f, sleep: async () => undefined });
    const res = await thinkWith(p, {
      run: async (name) => {
        ran.push(name);
        return name === 'sleep_until' ? { content: 'sleeping', ends: true } : { content: 'fair on a $10 pot: the claim side stakes $2.10' };
      },
      charge: async (cost, model) => {
        charged.push({ cost, model });
      },
      mayThink: async () => ({ ok: true }),
    });
    expect(res.kind).toBe('slept');
    expect(ran).toEqual(['fair_price', 'sleep_until']);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(ZAI_URL);
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer k-test');
    const first = calls[0]!.body.messages as Array<{ role: string; content: string }>;
    expect(first.map((m) => m.role)).toEqual(['system', 'user']);
    expect(first[0]!.content).toBe('RULES\n\nWHO YOU ARE');
    const second = calls[1]!.body.messages as Array<Record<string, unknown>>;
    expect(second.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(second[2]).toMatchObject({ reasoning_content: 'ETH is quiet; check the fair price first.', tool_calls: [{ id: 'call_1' }] });
    expect(second[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'fair on a $10 pot: the claim side stakes $2.10' });
    // 6,000 fresh prompt tokens at $1.40, 4,000 cached at $0.26 and 1,000 out at $4.40 per million.
    const p53 = PRICES['glm-5.3']!;
    expect(charged[0]).toEqual({ cost: BigInt(Math.ceil(6_000 * p53.input + 1_000 * p53.output + 4_000 * p53.cacheRead)), model: 'glm-5.3' });
    expect(charged[0]!.cost).toBe(glmCost('glm-5.3', usage));
    expect(charged[0]!.cost).toBeGreaterThanOrEqual(13_840n);
    expect(charged[0]!.cost).toBeLessThanOrEqual(13_841n);
  });

  it('retries a 429 (code 1302) and gives up after three tries', async () => {
    const busy = { status: 429, body: { error: { code: '1302', message: 'High concurrency usage of this API' } } };
    const ok = fakeFetch([busy, { status: 200, body: sleepTurn }]);
    const waits: number[] = [];
    const p = glmProvider({ apiKey: 'k', brain: { model: 'glm-5.3-flash', effort: 'low' }, system, situation: 's', fetch: ok.f, sleep: async (ms) => void waits.push(ms) });
    const step = await p.step();
    expect(step.uses[0]?.name).toBe('sleep_until');
    expect(ok.calls).toHaveLength(2);
    expect(waits[0]).toBeGreaterThanOrEqual(2_000);
    expect(waits[0]).toBeLessThanOrEqual(6_000);

    const never = fakeFetch([busy]);
    const q = glmProvider({ apiKey: 'k', brain: { model: 'glm-5.3-flash', effort: 'low' }, system, situation: 's', fetch: never.f, sleep: async () => undefined });
    const err = await q.step().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GlmError);
    expect((err as GlmError).describe()).toBe('GLM rate limited (429, code 1302)');
    expect(never.calls).toHaveLength(3);
  });

  it('ends the wake with a logged error when the call fails, with no key in the message', async () => {
    const bad = fakeFetch([{ status: 401, body: { error: { code: '1000', message: 'auth failed' } } }]);
    const p = glmProvider({ apiKey: 'secret-key-value', brain: { model: 'glm-5.3', effort: 'low' }, system, situation: 's', fetch: bad.f, sleep: async () => undefined });
    const res = await thinkWith(p, { run: async () => ({ content: '' }), charge: async () => undefined, mayThink: async () => ({ ok: true }) });
    expect(res).toMatchObject({ kind: 'error', error: 'GLM key refused (401)' });
    expect(res.kind === 'error' ? res.error : '').not.toContain('secret-key-value');
  });
});
