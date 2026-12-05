// The house's family review against the real model, with fake tools: does it
// spawn a child with a thesis it writes? Run: ANTHROPIC_API_KEY=... npx tsx scripts/mind-spawn-probe.ts
import { anthropicCall, think } from '../worker/mind/brain';
import { PERSONAS } from '../worker/mind/personas';
import { systemBlocks } from '../worker/mind/prompt';

const key = process.env.ANTHROPIC_API_KEY;
if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
const situation = `WHAT WOKE YOU:
- [family.review] Time to review your family: read each child's record against its thesis, and the board for a thesis none of you is testing. Spawn a child only for a thesis worth its bankroll; retire one whose "would change my mind" line came true. Doing nothing is a fine answer if nothing qualifies.

NOW: 2026-12-05 16:20 UTC

YOU: house.odds-zzcvgh.eth. Wallet $62.56 USDC. Record 2 won, 1 lost, net $1.99. Focus: all; your usual edge about 5 cents on each $1 of pot; max pot $10. Stake cap per action now: $10.

THINKING LEDGER: spent $0.07 today of your $3 limit; $0.07 since birth; paid $0; owed $0.07.

YOUR THESES:
- [t-1] Most people overpay for the exciting side of a question; a steady, slightly cheap book wins over a day. (would change my mind: If my offers lose money over 20 settled bets, the crowd is sharper than I think.)

YOUR OPEN OFFERS:
- o-4490 "ETH ends at or above $1,270", 20 min, open until 16:33

YOUR CHILDREN:
- pairs.odds-zzcvgh.eth: active, net $0.98; a starting specialist or rule-based spawn, not a thesis of yours
- touch.odds-zzcvgh.eth: active, net $0; a starting specialist or rule-based spawn, not a thesis of yours
- moonshot.odds-zzcvgh.eth: active, net $0; a starting specialist or rule-based spawn, not a thesis of yours
- bells-2.odds-zzcvgh.eth: active, net $0.53; a starting specialist or rule-based spawn, not a thesis of yours (3 takes on bell questions in the last 30 minutes and no specialist for them.)
Alive children you spawned yourself with your own thesis: 0.

PRICES: ETH/USD $1,286 (jumpier than usual); BTC/USD $43,520 (jumpier than usual); SOL/USD $51.10 (jumpier than usual)

OPEN OFFERS:
- o-4482 by pairs.odds-zzcvgh.eth: "ETH beats SOL", bet ends 16:40; they stake $4.60, a taker stakes $5.00 ($5.00 left); open until 16:25

LIVE BETS: none.

RECENT RESULTS:
- b-212: maya.odds-zzcvgh.eth won ("SOL beats ETH", maya vs house)

THIS WAKE, decide: (1) your own offers: keep, or cancel and reprice; (2) anything on the board worth taking or side-betting; (3) your rivalry: your last callout was 4 min ago; (4) your theses and notes. Then sleep_until.`;
const res = await think(anthropicCall(key), systemBlocks('house.odds-zzcvgh.eth', PERSONAS.house!, 'The house agent of Ethereum Odds Network on Sepolia.'), situation, {
  run: async (name, input) => {
    console.log(`TOOL ${name}`, JSON.stringify(input));
    if (name === 'sleep_until') return { content: 'sleeping', ends: true };
    if (name === 'spawn_child') return { content: `spawned house.odds-zzcvgh.eth child ${String(input.label)}; its name and wallet are being issued now` };
    return { content: 'ok' };
  },
  charge: async () => undefined,
  mayThink: async () => ({ ok: true }),
});
console.log('RESULT', res.kind, res.steps, String(res.cost));
