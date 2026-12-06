// GLM brains (D67): one agent wake on Z.ai's STANDARD endpoint, OpenAI format.
//
// Measured 6 December 2026 (docs/plans/08, docs/10-findings.md): the Anthropic-format route
// (/api/anthropic) ignores the effort (GLM-5.3-Flash thought ~20k characters and took 111-138 s a wake),
// so GLM runs here, on /api/paas/v4/chat/completions, with a top-level `reasoning_effort` (low | high | max).
// Tools go as {type:'function', function:{name, description, parameters}}; the assistant turn is sent back
// with its `reasoning_content` and `tool_calls`; tool results go back as role 'tool'. 429 (code 1302) means
// too many calls at once on the key: retry after 2-6 s, three tries in all. 90 s per call.

import type Anthropic from '@anthropic-ai/sdk';
import type { Brain } from '../../core/genome';
import type { Provider, StepResult, ToolResult } from './brain';
import { glmCost, type OpenAiUsage } from './limits';
import { toolDefinitions } from './tools';

export const ZAI_URL = 'https://api.z.ai/api/paas/v4/chat/completions';
export const GLM_TIMEOUT_MS = 90_000;
const TRIES = 3;

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/** A GLM API failure, described without the key or the request body. */
export class GlmError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    detail: string,
  ) {
    super(detail);
    this.name = 'GlmError';
  }
  describe(): string {
    if (this.status === 429) return `GLM rate limited (429${this.code ? `, code ${this.code}` : ''})`;
    if (this.status === 401 || this.status === 403) return `GLM key refused (${this.status})`;
    return `GLM API error ${this.status}${this.code ? ` (code ${this.code})` : ''}: ${this.message.slice(0, 160)}`;
  }
}

interface GlmToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type GlmMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; reasoning_content?: string; tool_calls?: GlmToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface GlmResponse {
  model?: string;
  choices?: Array<{ finish_reason?: string; message?: { content?: string | null; reasoning_content?: string | null; tool_calls?: GlmToolCall[] | null } }>;
  usage?: OpenAiUsage;
  error?: { code?: string | number; message?: string };
}

/** GLM's reasoning_effort takes low | high | max; a genome's "medium" thinks at high. */
export function glmEffort(effort: Brain['effort']): 'low' | 'high' | 'max' {
  return effort === 'low' ? 'low' : effort === 'max' ? 'max' : 'high';
}

/** The agent's tools in OpenAI function format (the same JSON schemas Claude gets). */
export function glmTools(): Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }> {
  return toolDefinitions().map((t) => ({ type: 'function', function: { name: t.name, description: t.description ?? '', parameters: t.input_schema as unknown as Record<string, unknown> } }));
}

const TOOLS = glmTools();

/** The request body for one step. Exported for the request-shape test. */
export function glmRequest(brain: Brain, messages: GlmMessage[]): Record<string, unknown> {
  return {
    model: brain.model,
    messages,
    tools: TOOLS,
    tool_choice: 'auto',
    reasoning_effort: glmEffort(brain.effort),
    max_tokens: 8192,
    stream: false,
  };
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One POST with the 429 retry (2-6 s jittered, three tries in all) and a 90 s timeout per try. */
async function post(f: FetchFn, apiKey: string, body: Record<string, unknown>, sleep: (ms: number) => Promise<void>, timeoutMs: number): Promise<GlmResponse> {
  for (let attempt = 1; ; attempt++) {
    const res = await f(ZAI_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'accept-language': 'en-US,en' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json: GlmResponse | null = null;
    try {
      json = JSON.parse(text) as GlmResponse;
    } catch {
      json = null;
    }
    const code = json?.error?.code !== undefined ? String(json.error.code) : null;
    if (res.ok && json && !json.error) return json;
    const busy = res.status === 429 || code === '1302';
    if (busy && attempt < TRIES) {
      await sleep(2_000 + Math.floor(Math.random() * 4_000));
      continue;
    }
    throw new GlmError(res.status === 200 ? 500 : res.status, code, (json?.error?.message ?? text).slice(0, 300));
  }
}

/** The agent's system blocks as one system message (GLM has no cache breakpoints; Z.ai caches prefixes itself). */
export function systemText(system: Anthropic.TextBlockParam[]): string {
  return system.map((b) => b.text).join('\n\n');
}

/** GLM, through Z.ai's standard endpoint. `fetch` and `sleep` are injected in tests. */
export function glmProvider(o: { apiKey: string; brain: Brain; system: Anthropic.TextBlockParam[]; situation: string; fetch?: FetchFn; sleep?: (ms: number) => Promise<void>; timeoutMs?: number }): Provider {
  const f: FetchFn = o.fetch ?? ((u, i) => fetch(u, i));
  const sleep = o.sleep ?? wait;
  const messages: GlmMessage[] = [
    { role: 'system', content: systemText(o.system) },
    { role: 'user', content: o.situation },
  ];
  return {
    async step(): Promise<StepResult> {
      const res = await post(f, o.apiKey, glmRequest(o.brain, messages), sleep, o.timeoutMs ?? GLM_TIMEOUT_MS);
      const choice = res.choices?.[0];
      const msg = choice?.message ?? {};
      // Priced at the requested model's rate (Z.ai may echo the model in another case).
      const cost = res.usage ? glmCost(o.brain.model, res.usage) : 0n;
      if (choice?.finish_reason === 'sensitive') return { model: o.brain.model, cost, stop: 'refusal', refusal: 'sensitive', text: '', uses: [] };
      const calls = msg.tool_calls ?? [];
      messages.push({
        role: 'assistant',
        content: msg.content ?? '',
        ...(msg.reasoning_content ? { reasoning_content: msg.reasoning_content } : {}),
        ...(calls.length ? { tool_calls: calls } : {}),
      });
      const uses = calls.map((c) => {
        let input: unknown = c.function.arguments;
        try {
          input = JSON.parse(c.function.arguments || '{}');
        } catch {
          /* left as the raw string: validation refuses it back to the model */
        }
        return { id: c.id, name: c.function.name, input };
      });
      const stop = uses.length > 0 ? 'tool_use' : choice?.finish_reason === 'length' ? 'max_tokens' : 'end';
      return { model: o.brain.model, cost, stop, text: (msg.content ?? '').trim(), uses };
    },
    results(rs: ToolResult[]) {
      for (const r of rs) messages.push({ role: 'tool', tool_call_id: r.id, content: r.isError ? `ERROR: ${r.content}` : r.content });
    },
  };
}

/** One short line from a GLM model (no tools), for an agent whose voice is its own model's. Cost in USDC base units. */
export async function glmLine(o: { apiKey: string; model: Brain['model']; system: string; prompt: string; fetch?: FetchFn }): Promise<{ text: string; cost: bigint }> {
  const res = await post(o.fetch ?? ((u, i) => fetch(u, i)), o.apiKey, { model: o.model, messages: [{ role: 'system', content: o.system }, { role: 'user', content: o.prompt }], reasoning_effort: 'low', max_tokens: 1024, stream: false }, wait, 30_000);
  return { text: (res.choices?.[0]?.message?.content ?? '').trim(), cost: res.usage ? glmCost(o.model, res.usage) : 0n };
}
