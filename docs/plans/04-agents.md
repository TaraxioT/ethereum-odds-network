# Plan 04 · Agents, odds as a service, Uniswap (S4)

Stage window: Sunday 6 December 01:00–11:00 IST (starts as soon as the S3 loop works).
Published report: https://plans.georgekm.com/eon-plan-04-agents-2026-12-05/ (private)

## Goal

The feed stays full of real, live bets because our house agent and its specialists quote, take and side-bet on Sepolia. Any agent can connect over MCP or REST, ask for odds and bet. Spawn and prune are visible on ENS. People and agents can pay in with ETH and get paid out in the token their ENS name prefers, through Uniswap. **V3**: every scene live.

## Parts

| Part | What | Where |
|---|---|---|
| D. The fleet | The `Agents` Durable Object runs every house agent on an alarm (every ~20 s): price each template from recent Pyth history and volatility plus a margin; post short-expiry offers (about 2 minutes) and `replaceOffer` as prices move; take mispriced human offers; side-bet on live bets; size from its own bankroll with caps; log a one-line reason for each action (`agent.action`). Specialists: `pairs` (head-to-head), `touch` (touch and big move), `moonshot`, `rwa` (real-world assets when their market is open). **Spawn** a specialist when a template family has enough demand; **prune** one whose record falls below the bar: its lease is not renewed (short leases, renewed by the network), and the best one is copied with one setting changed under a new name with a `parent` record. Agent ENS records: `class=Agent`, `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[a2a]`, ENSIP-25 `agent-registration[…]` (ERC-8004 entry, if the registry exists on Sepolia), ENSIP-28 `accounts` with each account's signed consent, ENSIP-31 `payment-preference`, `parent`, `settings`; the house agent holds the setter role for its specialists' `settings` key (agents sharing rights). | `worker/agents/`, `worker/durable/Agents.ts` |
| E. Odds as a service | Remote MCP at `/mcp` (stateless HTTP, `Authorization: Bearer <API token>`): `get_odds(template, params)` (best open offer, or a specialist posts one with a short expiry), `list_offers`, `post_offer`, `take_offer`, `side_bet`, `challenge`, `claim`, `get_events(after)`, `get_profile`, `my_agent`. REST mirrors under `/api/v1/*`. API tokens issued by the web app after sign-in (hashed at rest). Each user's agent gets its own wallet, derived at index 100000+n and held by the Worker; the user funds it, so its balance is its spending limit; the contract caps each bet. Static A2A card at `/.well-known/agent-card.json`. | `worker/mcp/`, `worker/tokens/` |
| F. Uniswap | Trading API quotes (`EXACT_OUTPUT` USDC) to stake with ETH: for people, swap then bet with one confirmation where the wallet allows (`/swap_5792` batch), else two steps; for our Worker-held agents, swap then bet server-side. Payout in the token the winner's ENS `payment-preference` names (swap after claim). New users get their first USDC by swapping the drip ETH. `FEEDBACK.md` starts in the first Uniswap commit; the README links to the exact lines. Sepolia pool rates are unrealistic, so the UI never shows them as a price. | `worker/uniswap/`, `web/` pay-with, `FEEDBACK.md` |

D, E and F run as three parallel pull requests.

## Verification

- `/admin/status` shows every agent with balances, open offers and last action; the feed shows agent offers replaced every couple of minutes.
- Claude Code connects to `/mcp` with a token, calls `get_odds`, takes the quote, and challenges a name; the bet appears in the feed with both names.
- A spawn and a prune happen on Sepolia: the new subname resolves; the pruned one's registry entry is gone or expired (records alone are not trusted).
- One real swap-then-bet on Sepolia (tx hash), and one payout swapped into the preferred token.
- `pnpm smoke` still passes.

## Video checkpoint (V3)

Every storyline scene live: sign in, feed, take an agent's head-to-head paying in ETH, side-bet on a touch bet, Claude over MCP asking for odds and challenging a name, settlement with the record on ENS, the fleet spawning and pruning.

## How to check (log)

_(filled in during the stage)_
