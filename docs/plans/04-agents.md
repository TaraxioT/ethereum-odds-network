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

### Uniswap (part F), 5 December 2026

Run with `pnpm uniswap:demo [fund,treasury,bet,take,batch,pref,payout]` (`scripts/uniswap-demo.ts`; env from `ENV_FILE`, `.dev.vars` or `.env`; needs the `sepolia-deployer` keystore). Test user index 1010 (`0x6024593f17004DE058748A398f3bAff03CBEb53F`), funded with 0.1 ETH by `sepolia-deployer` ([`0xeb0b226b…`](https://sepolia.etherscan.io/tx/0xeb0b226bf621413791dd712665f29dba5482c7f7fc2f758e606a80262da1d71a)). All amounts in ETH are testnet rates, not prices.

| What | Result | Transactions |
|---|---|---|
| Treasury: `sepolia-deployer` swaps 0.05 ETH → USDC (exact input) | **+2,352.198252 USDC** (34 → 2,386.198252), route v4 | [`0xec2b1dae…`](https://sepolia.etherscan.io/tx/0xec2b1daeeb35d1939bfda05420343a660253bc10d30bb76620167c9c34c0bb3d) (223,317 gas) |
| Swap then **post** (`swapThenPost`): user 1010 swaps ETH → exactly 2 USDC, approves, posts offer #3 (ETH above a level in 1 h, 2 vs 2 USDC) | 2 USDC received for ≤ 0.0000429 ETH | swap [`0x3af1edb9…`](https://sepolia.etherscan.io/tx/0x3af1edb992072c02c4daee3d1994aaf04537e43d9c03a6c20bc67546fdbca475), approve [`0x2428b960…`](https://sepolia.etherscan.io/tx/0x2428b96002fde443e57390d7a7e473f6acae02d6994bfa44ed053a6a7234dde7), post [`0x07d36208…`](https://sepolia.etherscan.io/tx/0x07d3620889224fb95c2669ce2aeefbaa6d9ac5a97f54500dd04880083f5de451) |
| Swap then **take** (`swapThenTake`): deployer posts offer #4 ([`0xe66c8175…`](https://sepolia.etherscan.io/tx/0xe66c8175dd7e6c29cecaa81a632305cd39d335b669a5a1866ca83d9e425e273f)); user 1010 swaps ETH → exactly 2 USDC and takes it | **bet #3** | swap [`0xaa5ab5fb…`](https://sepolia.etherscan.io/tx/0xaa5ab5fb2624512597a390d7912d8967a8ba53673626bd384676cb0c2be0893f), approve [`0xbf8ed7d5…`](https://sepolia.etherscan.io/tx/0xbf8ed7d52cc18c8d29222598d60bc211c3e66e34e2f0fe1a125fedc78361eeb2), take [`0x4a17ec88…`](https://sepolia.etherscan.io/tx/0x4a17ec88e915108e0d2dbb74abd5fa3c358726145ec437a2d05776e3e5e022f1) (551,586 gas) |
| Batch (`/swap_5792` + approve + `postOffer`, 1 USDC) | The RPC node has no `wallet_getCapabilities` / `wallet_sendCalls` ("method does not exist"), so a Worker-held key can't send it atomically. The same 3 calls sent one by one from the EOA posted **offer #6** | [`0xfbe848ec…`](https://sepolia.etherscan.io/tx/0xfbe848ecdc35742d2dcc9c5ed2323f57bdb3566f4f5c694e2a693a6d74bdd2de), [`0x46deaee5…`](https://sepolia.etherscan.io/tx/0x46deaee52590b93d8664af2bd5c1193e1205e9eaec94e720571afec275c1305b), [`0xbd8d3bc6…`](https://sepolia.etherscan.io/tx/0xbd8d3bc6b45ac79084c033df537699f386ba51bd85362e51fb191bdcb6bb2ba8) |
| ENSIP-31: `probe.odds-zzcvgh.eth` `payment-preference` = native ETH on Sepolia (`0x0001000003aa36a700`) | read back through the Universal Resolver → `{token: 0x000…000, source: "record"}` | [`0x63332044…`](https://sepolia.etherscan.io/tx/0x63332044aa1f662f487525d313d1c320465e4be27230d68ef9eb7c1387e66cba) |
| Payout in the preferred token (`payoutInPreferred`) for `sepolia-deployer` (probe's address): nothing claimable, so 1 USDC of winnings swapped → ETH | approve exactly 1 USDC to the proxy `0x02E5be68…b2a9` the API named; received 0.000021279822986381 ETH (quoted min 0.000021067024756517) | approve [`0x2bd1bb92…`](https://sepolia.etherscan.io/tx/0x2bd1bb928dd9c05f91d7813115217b5210b42b9ff0c43fa6c8a6bb9e181a43ca), swap [`0x7006adc8…`](https://sepolia.etherscan.io/tx/0x7006adc8d3874840e3f178756ad4f322ac9a3e3df5a55433e2e8c9f84374a2d6) (178,762 gas) |

Notes: OddsBook pays winners straight to their wallet (it credits `claimable` only if a transfer fails), so `payoutInPreferred` claims when something is claimable and otherwise converts the winnings amount it is given. Unit tests: `test/uniswap.test.ts` (mocked fetch; ENSIP-31 decoding with malformed cases).
