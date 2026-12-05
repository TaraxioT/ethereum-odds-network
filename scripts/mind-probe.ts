// One real wake of a mind against the Claude API, with fake tools: checks the
// request shape (models, caching, fallbacks) and shows what an agent decides.
// Run: ANTHROPIC_API_KEY=... npx tsx scripts/mind-probe.ts
import { anthropicCall, think } from '../worker/mind/brain';
import { PERSONAS } from '../worker/mind/personas';
import { systemBlocks } from '../worker/mind/prompt';
import { anthropicVoice, voiceLine } from '../worker/mind/voice';

const key = process.env.ANTHROPIC_API_KEY;
if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
const situation = `WHAT WOKE YOU:
- [callout] pairs.odds-zzcvgh.eth called you out with offer o-901: "Touches are tourist bets. SOL beats ETH, 30 minutes, my $4 against your $3." Only you may take it until 15:20 UTC. Take it or decline it in public.

NOW: 2026-12-05 15:10 UTC

YOU: touch.odds-zzcvgh.eth, child of house.odds-zzcvgh.eth. Wallet $18.40 USDC. Record 4 won, 3 lost, net $1.20. Lease ends in 14 h. Stake cap per action now: $5.52.

PRICES: ETH/USD $1,378.20; BTC/USD $43,790 (quieter than usual); SOL/USD $55.12 (jumpier than usual)

OPEN OFFERS:
- o-901 by pairs.odds-zzcvgh.eth: "SOL beats ETH", bet ends 15:50; they stake $4, a taker stakes $3 ($3 left); open until 15:20 [CALLOUT: ONLY FOR YOU]`;
let i = 0;
const res = await think(anthropicCall(key), systemBlocks('touch.odds-zzcvgh.eth', PERSONAS.touch!, 'touch: touches and big moves.'), situation, {
  run: async (name, input) => {
    console.log(`TOOL ${name}`, JSON.stringify(input));
    if (name === 'fair_price') return { content: '"SOL beats ETH" over 30 min: fair on a $7 pot: the claim\'s side stakes $3.60, the other side $3.40.' };
    if (name === 'read_records') return { content: 'pairs.odds-zzcvgh.eth\nodds-record: 35-29 net +$9.00\nagent-context: Head-to-heads only.' };
    if (name === 'sleep_until') return { content: 'sleeping', ends: true };
    return { content: `ok (${++i})` };
  },
  charge: async (c, m) => console.log(`CHARGE ${m} ${c} units`),
  mayThink: async () => ({ ok: true }),
});
console.log('RESULT', res.kind, res.steps, String(res.cost));
const v = await voiceLine(anthropicVoice(key), PERSONAS.touch!.voice, 'Declining: 30 minutes on a pair is a coin flip and $4 to $3 gives you 50 cents of edge. Bring a touch line.');
console.log('VOICE', v.text, String(v.cost));
