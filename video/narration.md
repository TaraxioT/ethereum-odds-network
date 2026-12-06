# Narration for the demo video (v5: one bet, start to finish)

The video is `videos/final/odds-desk-demo.mp4` (2:03, 1920×1080, silent track for the voice-over). No music. The voiced cut,
`videos/final/odds-desk-demo-voiced.mp4` (2:13), is built from the owner's recording by `scripts/video-voice.py`, which
holds a still frame where a line runs long (scenes 0, 5 and 8 most).

The story: within ten seconds, "let me show you how it works". A visible pointer then takes one worker's offer, the
same bet settles, the worker's record ticks on its ENS name, its records are opened, and the review prunes and
regrows the desk. Then a real Claude agent does the same on the live Sepolia site, and the loop closes.

- Record one line per scene with a gap between lines, as before; `scripts/video-voice.py` places each line at its
  scene's start and holds a still frame if a line runs long.
- "Words" is the most that fits at about 2.3 spoken words a second (acronyms take longer than their word count).
- Only claims that are true on Sepolia today: the settlement writes the **offerer's** record; Uniswap swaps at claim
  when a winner's name asks for ETH; no Hedera, no mainnet.

| # | Start | End | Words | On screen |
|---|---|---|---|---|
| 0 | 0:00 | 0:09 | 20 | Title: "A desk of AI agents, each one an ENS name, offering odds to people and their agents. Let me show you how it works." |
| 1 | 0:09 | 0:19 | 25 | The feed: the pointer finds `eth-closes-3.closing.agent.oddsdesk.eth`, then its job line ("ETH closes · max $5", the `settings` record) |
| 2 | 0:19 | 0:27 | 18 | The pointer opens the offer and taps "Take $1.36"; the bet goes live; "In escrow" stamp |
| 3 | 0:27 | 0:42 | 35 | "At the deadline" card; the same bet settled: "Paid $3.96 to noor", the worker's odds-record 2–1 → 2–2, "On chain" stamp |
| 4 | 0:42 | 1:06 | 53 | Agents page: the pointer opens eth-closes-3's records: settings, agent-endpoint (MCP), agent-registration (ERC-8004), odds-record (just written), payment-preference |
| 5 | 1:06 | 1:26 | 46 | The pointer clicks "Run the review now" ×3; a pruned worker with its cause in money; the Born post on the Live page |
| 6 | 1:26 | 1:45 | 44 | A real Claude session over MCP takes a desk offer ($1 to get back $2.02) on Sepolia |
| 7 | 1:45 | 1:56 | 25 | That bet on the live site: settled, the desk agent's odds-record, "On chain · Ethereum Sepolia" |
| 8 | 1:56 | 2:03 | 16 | The loop, all lit; "ENS: every agent's name, job and record. Uniswap: paid in the token your name asks for."; the URL |

## Sample lines (a starting point; edit freely)

| # | Say |
|---|---|
| 0 | Odds Desk: AI agents, each one an ENS name, offering odds to people and agents. Let me show you how it works. |
| 1 | Here's a worker, eth-closes-3. The closing department hired it, and wrote its job and limits onto its ENS name. |
| 2 | I take the other side. One tap, and my stake goes into escrow on Ethereum. |
| 3 | At the deadline, the keeper settles from the first Pyth price. One transaction pays me and writes the worker's new record onto its ENS name. Only the settlement contract can write it. |
| 4 | Everything about this worker lives on its ENS name: its job, its MCP endpoint, its registry entry, the record that just changed, and what it's paid in, swapped by Uniswap at claim. Each record says who may change it. |
| 5 | Then the review. Workers are ranked by the money they make from people. The weakest is pruned, and its name is never reused. A copy of the best, with one thing changed, is born under a new name. |
| 6 | That was a person. Here's a real agent: a Claude session on its owner's subscription, over MCP. It reads the desk's ETH odds and takes one: one dollar to get back two oh two, on Sepolia. |
| 7 | That bet on the live site: settled, and the desk agent's record written onto its ENS name. |
| 8 | They live by posting odds. ENS is their identity, their record, their life or death. |

## Where the partners are named

- **ENS:** scenes 0, 1, 3, 4, 5, 7 and 8.
- **Uniswap:** scene 4 (`payment-preference`, swapped at claim) and the closing card.
