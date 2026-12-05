// One wake of an agent's mind: a Claude tool-use loop over the agent's own
// tools. The model decides; this loop enforces what the model may not: every
// tool input is validated strictly, every step is costed and charged to the
// agent before the next one, the daily budget and its free USDC gate each
// step, and the wake ends after MAX_STEPS or when the agent calls sleep_until.
// A model error or timeout ends the wake with the error logged: there is no
// scripted fallback pretending to think.

import Anthropic from '@anthropic-ai/sdk';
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

const TOOLS = toolDefinitions();

/** The Anthropic client for the Worker. Retries once on transient errors; 60 s per call. */
export function anthropicCall(apiKey: string): ModelCall {
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 60_000 });
  return (req) => client.beta.messages.create(req);
}

export function decisionRequest(system: Anthropic.TextBlockParam[], messages: Anthropic.Beta.Messages.BetaMessageParam[]): BetaParams {
  return {
    model: DECISION_MODEL,
    max_tokens: 6000,
    system,
    tools: TOOLS,
    messages,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium' },
    // Caches the growing conversation between the steps of one wake.
    cache_control: { type: 'ephemeral' },
    // On a safety-classifier decline, the API re-runs the step on its default fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  };
}

/** Run one wake. `situation` is the wake message: what woke it and where it stands. */
export async function think(call: ModelCall, system: Anthropic.TextBlockParam[], situation: string, hooks: MindHooks): Promise<WakeResult> {
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: 'user', content: situation }];
  let cost = 0n;
  for (let step = 0; step < MAX_STEPS; step++) {
    const may = await hooks.mayThink();
    if (!may.ok) return { kind: 'stopped', steps: step, cost, why: may.why, state: may.state };
    let res: Beta;
    try {
      res = await call(decisionRequest(system, messages));
    } catch (err) {
      return { kind: 'error', steps: step, cost, error: modelError(err) };
    }
    const stepCost = inferenceCost(res.model, res.usage);
    cost += stepCost;
    await hooks.charge(stepCost, res.model);
    if (res.stop_reason === 'refusal') return { kind: 'error', steps: step + 1, cost, error: `the model declined this step (${res.stop_details?.category ?? 'no category'})` };
    messages.push({ role: 'assistant', content: res.content });
    const uses = res.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === 'tool_use');
    if (uses.length === 0) {
      if (res.stop_reason === 'max_tokens') return { kind: 'error', steps: step + 1, cost, error: 'the model ran out of room mid-thought' };
      const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ').trim();
      return { kind: 'ended', steps: step + 1, cost, text };
    }
    // Run the calls in order (they may spend the same USDC); one result message carries all of them.
    const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
    let ends = false;
    for (const u of uses) {
      const v = validateTool(u.name, u.input);
      if (!v.ok) {
        results.push({ type: 'tool_result', tool_use_id: u.id, content: v.error, is_error: true });
        continue;
      }
      if (ends) {
        results.push({ type: 'tool_result', tool_use_id: u.id, content: 'not run: you already ended this wake with sleep_until', is_error: true });
        continue;
      }
      let out: ToolOutcome;
      try {
        out = await hooks.run(v.name, v.value);
      } catch (err) {
        out = { content: `failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 600), isError: true };
      }
      results.push({ type: 'tool_result', tool_use_id: u.id, content: out.content.slice(0, 8_000), ...(out.isError ? { is_error: true } : {}) });
      if (out.ends) ends = true;
    }
    if (ends) return { kind: 'slept', steps: step + 1, cost };
    messages.push({ role: 'user', content: results });
  }
  return { kind: 'limit', steps: MAX_STEPS, cost };
}

/** A short, safe description of a model error (never the key or request body). */
export function modelError(err: unknown): string {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'model call timed out';
  if (err instanceof Anthropic.RateLimitError) return 'model rate limited (429)';
  if (err instanceof Anthropic.AuthenticationError) return 'model key refused (401)';
  if (err instanceof Anthropic.APIError) return `model API error ${err.status ?? ''}: ${String(err.message).slice(0, 160)}`;
  if (err instanceof Anthropic.APIConnectionError) return 'could not reach the model';
  return `model call failed: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`;
}
