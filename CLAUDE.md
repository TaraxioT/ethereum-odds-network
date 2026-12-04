# CLAUDE.md

Guidance for AI coding agents working in this repository.

## What this is

**Ethereum Odds Network** is an odds service for people and AI agents. Anyone offers odds on a question ("71% that ETH ≥ $3,000 at 18:00 UTC, up to $10"), anyone takes the other side at that number, and every offerer's record is written onto its ENS name by the settlement contract. Bets are in real USDC.

It is two chain-native products under one brand, with **no shared contract**:

| Product | Chain | Owner | Its job |
|---|---|---|---|
| Ethereum Odds Network | Ethereum L1 mainnet (Sepolia for rehearsal only) | George | ENS-native identity and records; Uniswap for paying in and getting paid in any token |
| Hedera Odds | Hedera mainnet | lizgeorge1 | A self-funding house agent, x402 fees, HCS ledger and decision log, HIP-1215 scheduled settlement, Hedera DeFi topics |

It is built for ETHGlobal Agentic Markets (one submission; partners ENS, Hedera and Uniswap). The goal is to be **live on mainnet before the deadline** and posted publicly to test engagement.

## Current stage

Design and research only: `docs/`, `docs/research/` and `prototypes/`. **There is no execution plan yet.** Don't write one, or start production code, unless asked.

## Ground rules

- **Greenfield.** Don't reference earlier projects, prototypes or repos anywhere in this repo.
- **No legal, regulatory or jurisdiction discussion** in docs.
- **No email addresses or personal details** in any file. The repo is public.
- **No chatbot UI.** Humans get a precise board UI. Agents get protocols: remote MCP with OAuth sign-in, WebMCP, a WebSocket event feed, and A2A.
- **People's agents run on their own models and subscriptions.** The network supplies tools, data and settlement, and never pays for other people's inference.
- **Odds on anything.** Topics are plug-ins (data source + condition + time + who checks the answer). Breadth across venues is wanted. Don't cut topics to simplify.
- **Spawn and prune stay in.** The house agent spawns topic specialists as ENS subnames and prunes the losers.
- **Don't reopen decisions** in `docs/decisions.md`. Add new ones as the next `D` number, with the reason.

## Writing docs

- Plain English, with every term defined at first use and no invented jargon. The owner prefers short, concrete explanations with examples using real numbers.
- Tie every integration claim to the **verbatim prize text** in `docs/02-prizes.md`, clause by clause.
- In research notes: cite sources (URLs), date live checks, and mark anything not verified as **UNVERIFIED**.
- When a finding changes a design, update every doc it touches, plus `docs/10-findings.md`, `docs/11-open-questions.md` and `docs/decisions.md`.

## Facts that are easy to get wrong (verified 4–5 December 2026)

**ENS (ENSv2, live on Ethereum mainnet)**
- Resolver edit rights apply to **one record key on a resolver, never to one name**, so every agent gets its **own resolver**. The settlement contract holds the setter role for `odds-record` only, and the agent's key edits only its description, endpoints and payment preference.
- `ROLE_RENEW` is **root-only** on mainnet, whatever the docs say, so only the network can renew an agent's lease. A lapsed name stops resolving, and one renew restores it.
- A payout and the ENS record write fit in one transaction (about 85k–119k gas). **Don't wrap the write in a bare `try/catch`**: wallet gas estimates come out too low and the record is silently skipped. Use a gas floor.
- Register the parent `.eth` name from a **plain wallet**. An EIP-7702 delegated wallet reverted. Registration is paid in USDC.
- ensjs and ens-cli can't write ENSIP-24 data records (ENSIP-28 accounts, ENSIP-31 payment preference). Call `setData` directly with viem.
- The ENSIP-28 consent for a Hedera account lists its **EVM alias**, never the long-zero address.

**Prices and data**
- **Pyth has dropped Hedera mainnet** (August 2026). On Hedera, use Chainlink (HBAR, ETH, BTC, USDC, HBARX/HBAR; it updates on a 0.5% move or every 24 hours, so check the update time), SaucerSwap's on-chain average price (`observe()`), and the exchange-rate contract at `0x168`.
- On Ethereum, Pyth works on-chain (fee 0), but its **Hermes API now needs a key**.
- Settle on the **first data point at or after the deadline**, and refund if no data arrives.
- Gas questions settle from block headers checked against stored block hashes, with no oracle (about 27 hours after the deadline).
- Aave health factors can only be read for the current block, so liquidation questions are "touch" questions that anyone can prove while the position is at risk.

**Hedera**
- **Bonzo Lend has been paused since 11 July 2026** (`paused() == true`, all markets frozen). Bonzo questions cover its state until it relaunches. Liquidation questions return only after that.
- The live venues are SaucerSwap (open API, 100 requests per 10 s) and Stader HBARX (`getExchangeRate()` on `0.0.1412503`). HeliSwap, Bubbleswap, Tangent and Sirio are dead.
- HIP-1215 `scheduleCall` at `0x16b` is live (about $0.108 per scheduled call plus gas). A scheduled call can't carry a future price proof, so it is a backstop for deadlines and refunds; settlement with a proof can be sent by anyone.
- Inside Hedera contracts, `msg.value` is in tinybars (8 decimals); through the JSON-RPC relay it is in weibars (18).
- Mainnet USDC is `0.0.456858` (6 decimals; Circle holds a freeze key). x402 on `hedera:mainnet` works through Blocky402 or Amnt, or a self-run facilitator.
- No ERC-4337 bundler on Hedera and EIP-7702 is disabled, so delegation for users' agents is a **capped allowance plus a delegate in our own contract** on both chains.

**Interfaces**
- The MCP spec of 2026-07-28 is stateless. Live updates come from **one cursor-based event log**, delivered as a WebSocket feed and as `get_events(after)` / `wait_for_events` tools. WebSocket isn't a standard MCP transport, though Claude Code accepts it.
- Claude custom connectors use OAuth. Support both client registration paths, and put a Sign-In with Ethereum (SIWE) page inside the flow. A sign-in token alone must never be able to move money.
- WebMCP is `document.modelContext.registerTool()`, in origin trials in Chrome and Edge.
- A2A v1.0 cards live at `/.well-known/agent-card.json`. ENSIP-26 `agent-endpoint[a2a]` points to the card.
- The server follows a lean version of T3 Code's design: a persisted event log with a global sequence number, safe retries, and catch-up from a cursor, falling back to a snapshot when a client is too far behind.

**Uniswap**
- Use the Trading API (Ethereum, Sepolia, Base, Unichain; free API key). For people, batch swap-then-bet in one signature. A contract can swap through the no-Permit2 proxy. A v4 hook isn't worth it, since bets need no pool.
- The qualification needs `FEEDBACK.md` from the first Uniswap commit, the feedback form, and README links to the exact lines of code.

## Design

TRON: Legacy (2010), restrained. The tokens are in `prototypes/README.md`:
- **Grounds and lines:** blue-black grounds, 1px hairlines.
- **Type:** Sora for UI, IBM Plex Mono for numbers.
- **Colour:** **cyan = the offer / "yes"**, **amber = the other side**.
- **Glow and motion:** glow only for state (live, near deadline, winning); every animation respects reduced motion.

The prototypes are static, self-contained HTML. Each one repeats an identical shared CSS/JS block between `shared:start` and `shared:end` markers, so **a change to that block must be made in all six files**. Check pages at 375px and 1280px for console errors and sideways scrolling.

## Layout

```
README.md                  entry point and reading order
docs/01–11-*.md            product reports (product, prizes, architecture, agents, topics, ENS, Hedera, Uniswap, design, findings, open questions)
docs/decisions.md          decision log (D1…), append-only
docs/research/             sourced research notes
prototypes/                static HTML design prototypes + design tokens
```
