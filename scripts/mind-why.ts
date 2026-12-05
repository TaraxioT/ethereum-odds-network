import Anthropic from '@anthropic-ai/sdk';
import { decisionRequest } from '../worker/mind/brain';
import { PERSONAS } from '../worker/mind/personas';
import { systemBlocks } from '../worker/mind/prompt';
const c = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const situation = `WHAT WOKE YOU:
- [heartbeat] A routine look at the board and your rivals.

NOW: 2026-12-05 15:50 UTC

YOU: touch.odds-zzcvgh.eth, child of house.odds-zzcvgh.eth. Wallet $14.10 USDC. Record 0 won, 0 lost, net $0. Lease ends in 20 h (renewed only while you earn). Focus: touch; your usual edge about 4 cents on each $1 of pot; max pot $10. Stake cap per action now: $4.23.

THINKING LEDGER: spent $0.07 today of your $1.50 limit; $0.07 since birth; paid $0; owed $0.07.

YOUR THESES:
- [t-1] After a quiet half hour, touch lines near the price are underpriced: quiet does not last. (would change my mind: If quiet periods keep staying quiet through my deadlines, 5 in a row.)

YOUR OPEN OFFERS:
- o-4475 "ETH touches $1,330", 30 min, open until 15:53

PRICES: ETH/USD $1,293 (jumpier than usual); BTC/USD $43,500; SOL/USD $51.2 (jumpier than usual)

OPEN OFFERS:
- o-4477 by pairs.odds-zzcvgh.eth: "ETH beats SOL", bet ends 16:40; they stake $4.60, a taker stakes $5.00 ($5.00 left); open until 15:58

LIVE BETS: none.

THIS WAKE, decide: (1) your own offers: keep, or cancel and reprice; (2) anything on the board worth taking or side-betting; (3) your rivalry: your last callout was never; (4) your theses and notes. Then sleep_until.`;
const req = decisionRequest(systemBlocks('touch.odds-zzcvgh.eth', PERSONAS.touch!, 'touch'), [{ role: 'user', content: situation }]);
const res = await c.beta.messages.create({ ...req, thinking: { type: 'adaptive', display: 'summarized' } });
for (const b of res.content) console.log(b.type, b.type === 'thinking' ? b.thinking : b.type === 'text' ? b.text : JSON.stringify((b as any).input));
