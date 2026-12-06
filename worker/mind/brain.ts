// One wake of an agent's mind: a tool-use loop over the agent's own tools, on
// the agent's own brain (its genome's model and effort, D67): Claude through
// the Anthropic API, or GLM through Z.ai's standard OpenAI-format endpoint
// (worker/mind/glm.ts). The model decides; this loop enforces what the model
// may not: every tool input is validated strictly, every step is costed and
// charged to the agent before the next one, the daily budget and its free USDC
// gate each step, and the wake ends after MAX_STEPS or when the agent calls
// sleep_until. A model error or timeout ends the wake with the error logged:
// there is no scripted fallback pretending to think.

import Anthropic from '@anthropic-ai/sdk';
import type { Brain } from '../../core/genome';
import { GlmError } from './glm';
import { DECISION_MODEL, inferenceCost, MAX_STEPS, type ThinkVerdict } from './limits';
import { toolDefinitions, validateTool, type ToolName } from './tools';

export type Beta = Anthropic.Beta.Messages.BetaMessage;
export type BetaParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/** The model, injected (the Anthropic SDK in the Worker, a fake in tests). */
export type ModelCall = (req: BetaParams) => Promise<Beta>;

export interface ToolOutcome {
  content: string;
  isError?: boolean;
  /** The agent ended its wake (sleep_until). */
  ends?: boolean;
}

export interface MindHooks {
  /** Run one validated tool call. Action tools journal before they act. */
  run(name: ToolName, input: Record<string, unknown>): Promise<ToolOutcome>;
  /** Charge one model step (USDC base units) to the agent's ledger. */
  charge(cost: bigint, model: string): Promise<void>;
  /** May it take another step? Checked before every model call. */
  mayThink(): Promise<ThinkVerdict>;
}

export type WakeResult =
  | { kind: 'slept'; steps: number; cost: bigint }
  | { kind: 'ended'; steps: number; cost: bigint; text: string }
  | { kind: 'stopped'; steps: number; cost: bigint; why: string; state: 'broke' | 'over-budget' }
  | { kind: 'error'; steps: number; cost: bigint; error: string }
  | { kind: 'limit'; steps: number; cost: bigint };

// ---- the provider seam: one model step, whichever API runs it ------------------------------------

export interface ToolUse {
  id: string;
  name: string;
  /** Parsed JSON input; a raw string when the model sent arguments that were not JSON (validation refuses it). */
  input: unknown;
}

export interface StepResult {
  /** The model that answered (the ledger's `model`). */
  model: string;
  cost: bigint;
  stop: 'tool_use' | 'end' | 'max_tokens' | 'refusal';
  /** The refusal's category, if any. */
  refusal?: string;
  text: string;
  uses: ToolUse[];
}

export interface ToolResult {
  id: string;
  content: string;
  isError?: boolean;
}

/** One conversation with one model: the provider keeps the messages in its own API's format. */
export interface Provider {
  /** One model call over the conversation so far; appends the assistant turn. Throws on a transport or API error. */
  step(): Promise<StepResult>;
  /** Append the results of the last step's tool calls (one message for all of them). */
  results(rs: ToolResult[]): void;
}

const TOOLS = toolDefinitions();

/** The Anthropic client for the Worker. Retries once on transient errors; 60 s per call. */
export function anthropicCall(apiKey: string): ModelCall {
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 60_000 });
  return (req) => client.beta.messages.create(req);
}

/** The Claude brain the starting agents had before D67. */
export const DEFAULT_BRAIN: Brain = { model: DECISION_MODEL as Brain['model'], effort: 'medium' };

export function decisionRequest(system: Anthropic.TextBlockParam[], messages: Anthropic.Beta.Messages.BetaMessageParam[], brain: Brain = DEFAULT_BRAIN): BetaParams {
  const req: BetaParams = {
    model: brain.model,
    max_tokens: 6000,
    system,
    tools: TOOLS,
    messages,
    thinking: { type: 'adaptive' },
    output_config: { effort: brain.effort },
    // Caches the growing conversation between the steps of one wake.
    cache_control: { type: 'ephemeral' },
  };
  // On a safety-classifier decline, the API re-runs the step on its default fallback model (Sonnet only: Haiku 5.5 has no server-side fallback).
  if (brain.model === 'claude-sonnet-5-5') return { ...req, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
  return req;
}

/** Claude, through the Anthropic Messages API. */
export function claudeProvider(call: ModelCall, system: Anthropic.TextBlockParam[], situation: string, brain: Brain = DEFAULT_BRAIN): Provider {
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: 'user', content: situation }];
  return {
    async step() {
      const res = await call(decisionRequest(system, messages, brain));
      const cost = inferenceCost(res.model, res.usage);
      if (res.stop_reason === 'refusal') return { model: res.model, cost, stop: 'refusal', refusal: res.stop_details?.category ?? 'no category', text: '', uses: [] };
      messages.push({ role: 'assistant', content: res.content });
      const uses = res.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === 'tool_use').map((u) => ({ id: u.id, name: u.name, input: u.input }));
      const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ').trim();
      const stop = uses.length > 0 ? 'tool_use' : res.stop_reason === 'max_tokens' ? 'max_tokens' : 'end';
      return { model: res.model, cost, stop, text, uses };
    },
    results(rs) {
      messages.push({
        role: 'user',
        content: rs.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) })),
      });
    },
  };
}

/** Run one wake on Claude (the shape the tests and older callers use). `situation` is the wake message. */
export async function think(call: ModelCall, system: Anthropic.TextBlockParam[], situation: string, hooks: MindHooks, brain: Brain = DEFAULT_BRAIN): Promise<WakeResult> {
  return thinkWith(claudeProvider(call, system, situation, brain), hooks);
}

/** Run one wake on any provider. */
export async function thinkWith(p: Provider, hooks: MindHooks): Promise<WakeResult> {
  let cost = 0n;
  for (let step = 0; step < MAX_STEPS; step++) {
    const may = await hooks.mayThink();
    if (!may.ok) return { kind: 'stopped', steps: step, cost, why: may.why, state: may.state };
    let res: StepResult;
    try {
      res = await p.step();
    } catch (err) {
      return { kind: 'error', steps: step, cost, error: modelError(err) };
    }
    cost += res.cost;
    await hooks.charge(res.cost, res.model);
    if (res.stop === 'refusal') return { kind: 'error', steps: step + 1, cost, error: `the model declined this step (${res.refusal ?? 'no category'})` };
    if (res.uses.length === 0) {
      if (res.stop === 'max_tokens') return { kind: 'error', steps: step + 1, cost, error: 'the model ran out of room mid-thought' };
      return { kind: 'ended', steps: step + 1, cost, text: res.text };
    }
    // Run the calls in order (they may spend the same USDC); one result message carries all of them.
    const results: ToolResult[] = [];
    let ends = false;
    for (const u of res.uses) {
      const v = validateTool(u.name, u.input);
      if (!v.ok) {
        results.push({ id: u.id, content: v.error, isError: true });
        continue;
      }
      if (ends) {
        results.push({ id: u.id, content: 'not run: you already ended this wake with sleep_until', isError: true });
        continue;
      }
      let out: ToolOutcome;
      try {
        out = await hooks.run(v.name, v.value);
      } catch (err) {
        out = { content: `failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 600), isError: true };
      }
      results.push({ id: u.id, content: out.content.slice(0, 8_000), ...(out.isError ? { isError: true } : {}) });
      if (out.ends) ends = true;
    }
    if (ends) return { kind: 'slept', steps: step + 1, cost };
    p.results(results);
  }
  return { kind: 'limit', steps: MAX_STEPS, cost };
}

/** A short, safe description of a model error (never the key or request body). */
export function modelError(err: unknown): string {
  if (err instanceof GlmError) return err.describe();
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'model call timed out';
  if (err instanceof Anthropic.RateLimitError) return 'model rate limited (429)';
  if (err instanceof Anthropic.AuthenticationError) return 'model key refused (401)';
  if (err instanceof Anthropic.APIError) return `model API error ${err.status ?? ''}: ${String(err.message).slice(0, 160)}`;
  if (err instanceof Anthropic.APIConnectionError) return 'could not reach the model';
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) return 'model call timed out';
  return `model call failed: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`;
}
