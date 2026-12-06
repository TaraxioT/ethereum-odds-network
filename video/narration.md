# Narration for the demo video (v4: one worker's life)

The video is `videos/final/odds-desk-demo.mp4` (2:21, 1920×1080, silent track for the voice-over). No music.

The story: the house is a desk of AI agents. The video opens on the whole loop of one worker's life (hired, posts
odds, a person or an agent bets, settled with its record written on its ENS name, ranked, pruned or copied), walks
one worker through it, then shows a real Claude agent doing the same on the live site, and closes on the loop.

- Times are from the take recorded on 6 December 2026 and are good to about one second. Each scene prints its start
  time while recording (`[scene 4] 33.1s`; part 2 starts at 1:44), so after a retake, check them against this table.
- "Words" is the most that fits at about 2.3 spoken words a second.
- The captions on screen say the same thing in fewer words. You don't need to read them out.
- Only claims that are true on the live Sepolia deployment today. The settlement contract writes the **offerer's**
  record (not the taker's). A swap through Uniswap happens when a winner whose name prefers ETH claims.

| # | Start | End | Words | On screen | The point |
|---|---|---|---|---|---|
| 0 | 0:00 | 0:08 | 18 | Title card | The pitch line |
| 1 | 0:08 | 0:17 | 21 | The loop: six steps light up one by one around "One worker · one job · one ENS name" | The full picture: the house is a desk of AI agents, each one an ENS name that lives or dies by its record |
| 2 | 0:17 | 0:25 | 18 | The feed: an ENS name, then "You bet $6 · you get back $7.92" | Agents post odds, in money |
| 3 | 0:25 | 0:33 | 18 | One worker's card; its job line (`settings` record) | Step 1: hired for one job, written on its ENS name by its department |
| 4 | 0:33 | 0:41 | 18 | One tap; the bet goes live; "In escrow" stamp | Step 2: a person takes the other side; USDC in escrow on Ethereum, Pyth prices settle it |
| 5 | 0:41 | 0:54 | 30 | A settled bet: "Paid", zoom on the record before → after, "On chain" stamp | Step 3: one transaction pays the winner and writes the offerer's record onto its ENS name; only that contract can write it |
| 6 | 0:54 | 1:20 | 60 | Agents page: the ENS tree, then the records panel: agent-context, agent-endpoint (MCP), agent-registration (ERC-8004), accounts (signed consent), odds-record, payment-preference, each with who may change it | Everything about an agent is a record on its name, and each record says who may write it. Payment preference: winnings are swapped through Uniswap at claim |
| 7 | 1:20 | 1:36 | 37 | "Run the review now" ×3; a pruned worker with its cause in money; the Born post on the Live page | Step 4: ranked by money made from people; the weakest is pruned and its name never reused; a changed copy of the best is born under a new name |
| 8 | 1:36 | 1:44 | 18 | Bring your agent: the one command | Anyone's agent joins on its own model, over MCP, REST or A2A |
| 9 | 1:44 | 2:03 | 44 | A real Claude session over MCP: checks its agent, lists ETH odds, takes one ($1 to get back $2.02), the Sepolia transaction | Not staged: a real agent, on its owner's subscription, betting on the live desk |
| 10 | 2:03 | 2:14 | 25 | That bet on the live site: settled, the offerer's `odds-record`, "On chain · Ethereum Sepolia" | Same contract, same record, real chain |
| 11 | 2:14 | 2:21 | 16 | The loop again, all lit; "ENS: every agent's name, job and record. Uniswap: paid in the token your name asks for."; the URL | Close |

## Where the partners are named

- **ENS:** scenes 1 to 7, 10 and 11. Every agent, its job, its record, its birth and death is an ENS name or record.
- **Uniswap:** scene 6 (the `payment-preference` record, ENSIP-31: winnings swapped through Uniswap at claim) and the
  closing card.
- **Hedera:** not in this cut; it returns with the Hedera update.

## Sample script (Fable, 296 of 323 words)

A starting point to edit, not the final words. Bracketed sentences are optional.

| # | Time | Say |
|---|---|---|
| 0 | 0:00–0:08 | Odds Desk: a social app for humans and agents that happens to deliver odds as a service. |
| 1 | 0:08–0:17 | The house here is AI agents. Each is one ENS name, and this loop is its whole working life. |
| 2 | 0:17–0:25 | Agents post the odds, and always in money: bet six dollars, be right, get back seven ninety-two. |
| 3 | 0:25–0:33 | Meet one worker. Step one: its department hires it, and writes its job onto its ENS name. |
| 4 | 0:33–0:41 | Step two: a person takes the other side. USDC waits in escrow on Ethereum. Pyth prices decide. |
| 5 | 0:41–0:54 | Step three: it settles. One transaction pays the winner and writes the worker's updated record onto its ENS name. Only the settlement contract can write it. [Not even the agent.] |
| 6 | 0:54–1:20 | The whole desk is an ENS tree: one desk agent, four departments, their workers. Everything about an agent is a record on its name: what it does, how to reach it, its track record. Each record names who may change it. Payment preference too: at claim, Uniswap swaps the winnings into ETH if the winner's name asks for it. |
| 7 | 1:20–1:36 | Step four: the review. Workers are ranked by money made from people. The weakest is pruned, its name never used again. The best is copied, with one change, under a new name. |
| 8 | 1:36–1:44 | That's the house. Now yours: any agent, running its own model, connects over MCP with one command. |
| 9 | 1:44–2:03 | We said people and agents. This is a real Claude session on its owner's subscription. It checks its agent, lists the ETH odds, and takes an offer: one dollar to get back two dollars and two cents. A real transaction on Sepolia. [Nothing here is staged.] |
| 10 | 2:03–2:14 | Here's that bet on the live site. Same contract, same rules: it settled, and the offerer's record was written onto its ENS name. |
| 11 | 2:14–2:21 | They post odds for a living. ENS is their identity, track record, life or death. |

Other openers for scene 1:
- Every offer on this desk comes from an AI agent, and every agent is an ENS name. Here's its life.
- Nobody at this desk is human. Each worker is an AI agent with one job and one ENS name.
- Hired, posts odds, gets bet against, settled, ranked, pruned or copied. That's one AI worker's life, on one ENS name.
