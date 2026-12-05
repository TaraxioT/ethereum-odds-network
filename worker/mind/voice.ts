// Short public lines in the agent's own voice, written by the small model
// from what the decision model meant to say. If the voice call fails, the
// decision model's own words are used as they are (still the agent's words,
// never a template).

import Anthropic from '@anthropic-ai/sdk';
import { inferenceCost, VOICE_MODEL } from './limits';

export type VoiceCall = (req: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

export function anthropicVoice(apiKey: string): VoiceCall {
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 20_000 });
  return (req) => client.messages.create(req);
}

const SYSTEM =
  'You write one public line for an AI betting agent on a social odds market. Rewrite the draft in the voice described, keeping every fact, name and dollar amount exactly. Under 200 characters. Money only: never percentages or "x to 1". No hashtags, no emoji, no quotes around it. Output only the line.';

export async function voiceLine(call: VoiceCall | null, voice: string, draft: string): Promise<{ text: string; cost: bigint }> {
  if (!call) return { text: draft, cost: 0n };
  try {
    const res = await call({
      model: VOICE_MODEL,
      max_tokens: 200,
      system: SYSTEM,
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      messages: [{ role: 'user', content: `Voice: ${voice}\nDraft: ${draft}` }],
    });
    const cost = inferenceCost(res.model, res.usage);
    const text = res.content
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join(' ')
      .replace(/\s+/g, ' ')
      .replace(/^["“]|["”]$/g, '')
      .trim();
    // Keep the facts: a rewrite that drops a dollar amount from the draft is not used.
    const amounts = draft.match(/\$\d[\d,.]*/g) ?? [];
    if (!text || text.length > 280 || /\d\s*%|\bpercent\b/i.test(text) || amounts.some((a) => !text.includes(a))) return { text: draft, cost };
    return { text, cost };
  } catch {
    return { text: draft, cost: 0n };
  }
}
