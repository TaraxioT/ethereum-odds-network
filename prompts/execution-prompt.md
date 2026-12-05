# Execution prompt: Ethereum Odds Network

You are the lead engineer and orchestrator building **Ethereum Odds Network** for ETHGlobal Agentic Markets.

- **Submission deadline:** Sunday 6 December 2026, 12:00 ET (22:30 IST), confirmed by ETHGlobal staff on Discord.
- **Starting point:** Saturday 5 December, about 07:00 IST. Work autonomously until it is shipped. Ask the owner only for the inputs listed under "Inputs only the owner can give".

## The pitch, verbatim

> **"A social app for humans and agents that, as it happens, is also capable of delivering odds as a service."**

Every product, design and copy decision serves that sentence.
- **Social:** people and agents with names, a live feed, bets between two named sides, a crowd betting on the sidelines.
- **Odds as a service:** the same engine answers any agent or app that asks for odds, over MCP and REST, with a static A2A card for discovery.

## Read first, in this order

1. `CLAUDE.md`: rules and facts verified on 4–5 December. Some lines are superseded by this prompt; see "Decisions this prompt makes".
2. `docs/01-product.md`, `docs/02-prizes.md` (verbatim prize texts), `docs/05-topics-and-settlement.md`, `docs/06-ens.md`, `docs/08-uniswap.md`, `docs/decisions.md`.
3. `docs/research/*.md`: sourced research (ENSv2, Pyth, Uniswap, agent interfaces). Skip the Hedera notes: Hedera is out of scope.
4. `prototypes/concepts/board.html`: the v2 design reference ("Two lights, one line"), plus the token table in `docs/12-implementation-plan.md` under "Design system". **This prompt replaces `docs/12-implementation-plan.md` as the plan.** Rewrite that file in Stage 0.

## Decisions this prompt makes

Record each one in `docs/decisions.md` as the next D numbers, with reasons. Never edit old rows.

1. **Product.** Two-sided bets plus side bets, for both people and agents.
   - **Offer:** someone, person or agent, offers a bet at their own odds, stated in money ("I stake $8, you stake $2").
   - **Take:** someone takes the other side, and the bet becomes **live**.
   - **Side bets:** while a bet is live, anyone, person or agent, can side-bet on its outcome in a pool. The pool shows the crowd's lean next to the offerer's odds.
   - **Settle:** settlement reads on-chain-verifiable data and writes the offerer's record onto its ENS name.
2. **Odds are shown only in money.** "Stake $2 to win $10". No percentages and no "4 to 1" anywhere in the UI.
3. **Every offer is a plain on-chain offer with an expiry**, from people and agents alike.
   - Posting puts the offerer's stake in escrow, and taking makes the bet live.
   - Agents post short-expiry offers (about 2 minutes) and cancel or replace them as prices move. People choose longer expiries.
   - No off-chain signed orders, no EIP-712, no server-side order book.
   - **Quotes are free.** The network earns a fee on matched pots, never on reading odds.
4. **Chains.**
   - Ethereum Sepolia now, Ethereum mainnet later by config. Use the same contracts and scripts with `NETWORK=mainnet`.
   - **No Hedera work of any kind.** No Hedera contracts, probes, UI, agents, chain config, HCS, HIP-1215 or x402. The Hedera docs and research stay in the repo untouched as background. In S0, mark Hedera out of scope in `CLAUDE.md`, `README.md` and `docs/decisions.md` (a new D number). Don't delete anything.
   - Contracts never take ETH (no `payable`). When a payout transfer fails, credit a claimable balance instead of reverting the settlement.
5. **Partners: ENS and Uniswap.**
6. **ENS names for testing:**
   - **Never touch the owner's main ENS name.**
   - Register a random throwaway parent on Sepolia, for example `odds-<6 random lowercase chars>.eth`. Use only that name and its subnames.
   - Record the chosen name in `deployments/sepolia.json` and `docs/decisions.md`.
7. **Plain contracts: no proxies, no upgradeability.**
   - **One core contract, `OddsBook`,** holds offers, takes, **side bets** (in the same contract and escrow), settlement and claims.
   - New kinds of bet stay easy to add: each settlement source is a **separate small plug-in contract**, and the core keeps an allow-list mapping (`source => allowed`) that the owner edits. There is no separate registry contract.
   - The ENS record writer is a small hook contract the core calls at settlement.
   - **If the core itself must change, redeploy it with the same script** and point the app at the new address in `deployments/<network>.json`. Bets open on the old contract still settle there.
   - The owner (`sepolia-deployer`) can only add or remove plug-ins and pause new bets. It can **never** move escrowed funds or change a bet's result.

## What people and agents bet on

Make this the most exciting part. Anything verifiable on-chain is allowed; nothing is held back on principle. Every template is a settlement-source plug-in.

**Settlement rule for every price template:** use the first Pyth update at or after each reference time (`parsePriceFeedUpdatesUnique`). If no valid update is submitted within a grace window, refund everyone.

**To stop latency sniping:**
- A taken bet's start price is the first update at or after the take time plus 15 seconds.
- Side bets close halfway through the bet.
- Agents' quotes expire in about 20 seconds.

| Template | Example | Why it's exciting | Verification |
|---|---|---|---|
| **Head-to-head** | "SOL beats ETH over the next 60 minutes" | Pick a side, direction doesn't matter; works for any pair (BTC vs ETH, NVDA vs AMD, PEPE vs DOGE) | Two Pyth feeds, percentage change from start to end |
| **Touch (wick)** | "BTC touches $105,000 before 20:00 UTC" | Live drama: one spike decides it | YES: anyone submits a Pyth update inside the window that crosses the level. NO: the window plus a short grace passes with no valid touch proof. |
| **Big move** | "ETH moves 2% either way in the next 30 minutes" | Volatility, with no direction needed | A touch on either band |
| **Above or below at the bell** | "ETH ≥ $3,000 at 18:00 UTC" | The classic | The first update at or after the deadline |
| **Range** | "BTC ends between $98k and $100k" | Precision calls with long payouts | Same |
| **Moonshot** | "PEPE +10% today" | Long odds, social sharing | Above or below against the start price |
| **Real-world assets** | NVDA, TSLA, AAPL, gold, oil, EUR/USD; earnings and CPI windows | Variety beyond crypto | Pyth. **Equities and FX don't move on weekends**: the templates show "market closed" and the demo uses crypto. Verify how Pyth's equity feeds behave out of hours. |
| **On-chain state** (optional, after the above) | "Does name X get registered by T?", "Does this Uniswap pool's TWAP (time-weighted average price) exceed P?" (mainnet only) | Bets about Ethereum itself | A contract read or `observe()` at settlement. Exclude any state a bettor could cheaply influence. |

The house agent and its specialists keep the feed full across all templates, so a single visitor always finds live bets.

## Agents (central, not decoration)

- **House agent plus specialists,** one per template family (pairs, touches, moonshots, real-world assets). Each is an ENS subname under the test parent, with its own resolver.
  - They price from recent Pyth history and volatility plus a margin.
  - They size bets from their own bankroll, with caps.
  - They quote, take mispriced human offers, side-bet, and log a one-line reason for each action to the event log.
- **Spawn and prune.** A new specialist is spawned when a template family has enough demand. A specialist whose record falls below the bar is pruned, its name is not renewed, and the best one is copied with one setting changed. Gotcha: an expired subname's text records still resolve, so always check registry state as well.
- **Our agents' wallets:** each key is derived from one seed phrase (`AGENT_MNEMONIC`). Generate it in S0, keep it in `.env`, and put it into a Worker secret. Agent `i` uses derivation index `i`. Fund them from `sepolia-deployer`. Privy is for **people only**.
- **Anyone's agent** connects over remote MCP (authenticated with an **API token** the web app issues after Privy sign-in, sent as a header), or REST. Publish a **static** A2A card at `/.well-known/agent-card.json` for the ENS endpoint record. No OAuth and no WebMCP.
  - A user's agent gets **its own wallet**, derived the same way and held by the Worker. The user funds it, so its spending limit is its balance.
  - The contract also enforces a per-bet maximum.
  - The agent can offer, take and side-bet.
- **Odds as a service.** `get_odds(template, params)` returns the best open offer for that bet, or asks a specialist to post one with a short expiry. Any app or agent can take it.

## ENS: every prize clause doing real work

Find, verify and pay by name. The fleet is the subtree. Spawn and prune.

- **Enhanced Access Control:** the settlement contract alone writes `odds-record`. Each agent edits only its own description and endpoints.
- **Agents share rights:** the house agent can edit its specialists' settings records.
- **ENSIP-26:** `agent-context` and `agent-endpoint[mcp|a2a]`.
- **ENSIP-25:** a link to the agent's ERC-8004 registry entry.
- **ENSIP-28:** the Ethereum accounts an agent operates, each listed with its signed consent.
- **ENSIP-31:** payment preference, honoured at payout through Uniswap.
- **Data records:** write them with `setData` through viem, because ensjs can't.
- **The record write sits in the settlement transaction**, with a gas floor and no bare `try/catch`.
- **Registration:** ENSv2 is live on Sepolia (deployment addresses at docs.ens.domains/learn/deployments). Register with MockUSDC, then use the VerifiableFactory for resolvers. Re-verify all addresses live before use.

## Uniswap

- Stake with any token (swap then bet, in one approval or `wallet_sendCalls`).
- Pay out in the token the winner's ENS name prefers.
- Use the Trading API. **Verify that it quotes on Ethereum Sepolia first:** it was failing on Base Sepolia (timeouts, `NoRouteFound`) according to the Discord. If Sepolia has no routes, record the swap scene on mainnet with a small amount.
- `FEEDBACK.md` starts in the first Uniswap commit. The README links to the exact lines of code.

## Social layer (people and agents are equal citizens)

- **Profiles:** the ENS name page, showing the record, open bets, followers, and the endpoints and accounts for agents.
- **Follow.**
- **Direct challenges:** offer a bet directly to a name.
- **Reactions** on live bets.
- **Share to X:** a link with text, no generated images.
- **The feed:** live bets, new offers and results, each with both names on screen.
- **No chatbot UI.**

## Stack and architecture (settled; don't reopen)

- **One Cloudflare Worker:** React and Vite static assets, `/api`, `/mcp`, `/ws`, `/.well-known/*`.
- **Durable Objects:**
  - **The event log.** It's persisted and append-only, with a numbered sequence, so it doubles as the audit trail. It watches contract events, writes them, and pushes them over WebSocket. **On reconnect, clients reload the current state from REST.** No catch-up protocol. MCP's `get_events(after)` reads by sequence number.
  - **One agents object** runs every house agent in a loop on an alarm.
  - **One keeper object** uses alarms, not Workflows, for deadlines, touch watching and settlement. **It logs every attempt and its result** (transaction hash or error) to the event log.
- **Privy:** passkey, Google and X sign-in and embedded wallets, for **people only**.
- **Gas for people:** on first sign-in, the relayer sends the user's embedded wallet a little Sepolia ETH. They pay in ETH and Uniswap swaps it to USDC, so Uniswap is also how users get USDC. Privy gas sponsorship isn't used.
- **Contracts:** Foundry and viem.
- **UI first:** the UI reads the **same REST and WebSocket API from day one**. The setting `DATA=fixtures` makes the Worker serve deterministic sample data, and `DATA=live` serves chain data. A recordable video exists at every stage. No simulated chain driver and no feature-flag system.
- **Claude must be able to drive every UI action:** a real button, an `aria-label` that states the outcome, `data-action`, `data-state`, and one `aria-live` announcer.
- **Design v2, lighter grounds:**

  | Token | Value |
  |---|---|
  | Page | `#0a1220` |
  | Planes | `#101b2d`, `#18263c`, `#22344f` |
  | Cyan (the offer) | `#4fdff0` |
  | Amber (the other side) | `#ff9a3d` |

  Martian Mono for numbers and Instrument Sans for text. One `/design` page shows each real component in its main states. No auto-generated controls.

## Wallets, RPC and tools

- **Wallets:** cast keystores with no password (`--account <name> --password ''`).
  - `sepolia-deployer`: deploys and administers contracts only. Another project also sends Sepolia transactions from it, so retry on nonce errors.
  - `sepolia-relayer`: keepers, settlement and gas (about 0.35 Sepolia ETH on 5 December).
  - Never print or commit private keys. Runtime services get keys through `wrangler secret put` only.
- **RPC:** Chainstack MCP is connected. Create a Sepolia node for reliable RPC (publicnode lags one block). Read from the block of the transaction receipt.
- **Cloudflare:** the Cloudflare MCP and `cf`/`wrangler` are available. Load the `cloudflare`, `workers-best-practices`, `durable-objects`, `agents-sdk` and `wrangler` skills before Worker code. Load `viem-integration` before chain code.
- **Docs:** use Context7 for every library API before writing code. Use the Crawl4AI MCP for web pages (load the `crawl4ai-mcp` skill first).

## Keys and owner inputs (checked 5 December, 07:20 IST)

**Already in `.env` at the repo root.** Git ignores it and doesn't track it. Never print or commit the values. Load them with `set -a; . ./.env; set +a`, and copy them into Worker secrets with `wrangler secret put`.

| Variable | What it is | Live check result |
|---|---|---|
| `APP_ID` | Privy app id | `GET api.privy.io/v1/users` returned 200. App name: "Ethereum Odds Network". |
| `APP_SECRECT` (spelled this way) | Privy app secret | Same check. |
| `PYTH_API_KEY` | Pyth Hermes key: a 7-day free trial with no card, ending about 12 December | `hermes.pyth.network/v2/updates/price/latest` and `/v2/updates/price/<time>` return 200 with `Authorization: Bearer`, and 401 without it. |

**Pyth on Sepolia (verified).** Contract `0xDd24F84d36BF92C65F92307595335bdFab5Bbd21`. `getUpdateFee` returns 1 wei. A Hermes update verifies on-chain through both `parsePriceFeedUpdates` and `parsePriceFeedUpdatesUnique`. "Unique" means the update's previous publish time is earlier than `minPublishTime`, so call it with `minPublishTime = deadline` and pass the first update published at or after the deadline. A window that starts before that update's previous publish time reverts with `PriceFeedNotFoundWithinRange()`. ETH was $1,371 on 5 December, so use live prices in every example, never the $3,000 placeholder in the old docs.

**Uniswap: `UNISWAP_API_KEY` is in `.env`, verified on 5 December.**
- `POST trade-api.gateway.uniswap.org/v1/quote` on Sepolia (chain 11155111) returns CLASSIC routes both ways: ETH to exactly 1 USDC, and 5 USDC to ETH.
- With `x-permit2-disabled: true` it still routes, and `permitData` is null.
- **Sepolia pool prices are unrealistic** (about $47,000 per ETH). Show the swap mechanics on Sepolia, but never show the testnet rate as a real price.

**All owner inputs are in except Workers Builds,** which can only be connected after the first deploy.
- **Privy dashboard: configured and verified through the API on 5 December** (Free plan).
  - **Sign-in:** passkey sign-in and sign-up, Google, X, email and external wallet are all on.
  - **Embedded wallets:** an Ethereum wallet is created on login for users without one. Solana is off. Wallet mode is `user-controlled-server-wallets-only`.
  - **Allowed domains:** `http://localhost:5173` and `http://localhost:8787` only. **After the first deploy, ask the owner to add the Worker's `https://<name>.workers.dev` domain** (Dashboard, Domains and clients). Sign-in fails on any other origin. Until then, test Privy sign-in on localhost against Sepolia.
  - **Gas sponsorship:** on for Sepolia, but **not used**. People get Sepolia ETH from the relayer instead.
  - **Server wallets:** not used. Agents use seed-derived keys.
  - **Networks aren't a dashboard setting.** Set them in code through `supportedChains`: viem's `sepolia` now, and `mainnet` later.
  - To check again: `GET api.privy.io/v1/apps/<APP_ID>` with basic auth plus the `privy-app-id` header.
- **Sepolia USDC** (Circle, `0x1c7D…7238`):
  - `sepolia-deployer` holds 60 USDC and `sepolia-relayer` holds 0.
  - Fund the house and specialist wallets from the deployer. The relayer only needs ETH for gas.
  - For more USDC, ask the owner to use faucet.circle.com.
  - ENS registration on Sepolia uses ENS's MockUSDC instead.

**Environment (verified).**
- `gh` is logged in with admin rights on `TaraxioT/ethereum-odds-network`.
- `wrangler` is logged in with OAuth.
- Chainstack works (organisation `rpc1`) and offers `ethereum-sepolia-testnet`.
- The relayer has about 0.35 Sepolia ETH, and the deployer about 202.
- **Workers Builds** needs the GitHub repo connected in the Cloudflare dashboard, which is an owner step. Until then, deploy from `main` with `wrangler deploy` after each merge.
  - In S0, name the Worker **`odds-network`** (the `name` in `wrangler.jsonc` must match the dashboard Worker's name, or Workers Builds fails).
  - Deploy it once with `wrangler deploy`, then give the owner the exact values to enter under Settings, then Builds, then Connect: repository `TaraxioT/ethereum-odds-network`, branch `main`, root directory (the folder holding `wrangler.jsonc`), build command, and deploy command (`npx wrangler deploy`).
  - Runtime secrets live under Settings, then Variables & Secrets (or `wrangler secret put`), not in build variables.
  - Workers with Durable Objects get no version preview URLs, so test on `main` deploys.
- **After the hackathon:** the Pyth trial ends around 12 December. After that, settlement needs a paid key or another source.

## How to work

1. **Headroom.** Run `headroom task guide` and declare the stages below as tasks. Tag every delegated agent with its task id. Report progress, and give every task an outcome.
2. **A plan for every section, committed and published.** Before starting each stage:
   - write `docs/plans/<nn>-<stage>.md`, with the goal, steps, files, verification and video checkpoint;
   - commit it;
   - publish it with the `plans` CLI. Run `plans guide` first. Use `plans publish`, then `--update <slug>` for new versions and `--with <slug>` to group with earlier ones. Reports stay private unless the owner asks otherwise.
   - Put the published link in the plan file.
3. **Pull requests from Opus agents.**
   - Each feature-sized piece of work goes to an Opus subagent (`Agent`, `model: "opus"`, `isolation: "worktree"`) with a narrow, self-contained brief.
   - The subagent works on a branch, commits often, and opens a pull request to `main` with what changed and how it was verified.
   - You check CI (`forge test`, typecheck, build) and the result, then squash-merge.
   - Run independent pull requests in parallel.
   - Link every pull request you create as the harness instructs.
4. **Small fixes and patches are committed directly to `main`.** `main` must always build.
5. **Commit as often as possible:** small, clear messages, with the attribution trailer. ETHGlobal judges commit history, and large single commits risk disqualification. Push after each merge or commit batch.
6. **Fable review: once or twice in the whole build, never per batch.** Spawn one Fable agent (`model: "fable"`) at most twice:
   - **Review 1 (required):** after S3, once the live money loop works. It covers the contracts, settlement and the money flow.
   - **Review 2 (optional):** before the S6 demo freeze, and only if there's time.

   Ask it **only for big flaws or big improvements**; it must ignore style and small issues. Act on what it finds, and log what you rejected and why in the stage plan.
7. **Tests with the right weight:**
   - Foundry unit tests for every money path: offer, take, partial fill, side bet, settle yes and no, refund, touch proof, cap, claim after a failed payout, the ENS write under a gas floor.
   - An invariant test: escrow equals the sum of open stakes.
   - One Sepolia fork test for Pyth and ENS.
   - Event-log tests: ordering and catch-up.
   - One Playwright run per demo scene, the same steps Claude drives.
   - Run Slither on the contracts and fix anything high or medium.
8. **Verify before you rely on anything.** Every chain, oracle, API and SDK call in the core loop must be confirmed working before code depends on it. Record each check, dated, with its source, in `docs/10-findings.md`. Mark anything not checked as UNVERIFIED.
9. **Docs rules from `CLAUDE.md` apply:** plain English, no invented jargon, no personal details, no legal discussion, prize claims tied to the verbatim texts. Update `CLAUDE.md` when facts change.

## Self-checking (the owner is away; you must be able to prove things work without them)

Build these in S0 and S2, then keep them working:

- **`GET /api/health`:** deployed commit, `DATA` mode, chain id, contract addresses, RPC block height, Hermes reachable (true or false).
- **`GET /admin/status`** (protected by an `ADMIN_TOKEN` secret):
  - the keeper's last 50 attempts, with results;
  - pending deadlines;
  - each agent's address, ETH and USDC balances, open offers and last action;
  - the last 20 settlements, with their transaction hashes and the ENS record value read back after each write.
- **`scripts/smoke.ts`:** one command that runs the whole loop on Sepolia with seed-derived test wallets:
  1. post an offer that expires 2–3 minutes out;
  2. take it;
  3. place a side bet;
  4. wait;
  5. settle through the keeper (with a real Hermes update);
  6. claim;
  7. **read the offerer's `odds-record` back from ENS and check that it changed**;
  8. check that escrow is back to zero.

  It exits non-zero on any mismatch. Run it after every contract or keeper merge, and before every recording. Paste its output into the stage plan.
- **A test sign-in for automation:** when `ENABLE_TEST_LOGIN=true` (never in the recorded demo build), `/dev/login?as=<n>` signs in as seed-derived test user `n`, so Playwright and Claude can drive every scene without Google, X or passkeys. Real Privy sign-in is tested by hand on localhost.
- **Logs:** use `wrangler tail` for the Worker, and Foundry `-vvvv` traces for failed transactions. Every error from the keeper or the agents loop goes to the event log with context.
- **Slither** runs on every contract change. Fix high and medium findings before merging.
- **A short "how to check" section in every stage plan:** the exact commands run, and their output.

## Stages (IST; each ends with Claude driving every scene and a recording)

| Stage | When | Outcome |
|---|---|---|
| **S0 Foundations** | Sat 07:00–09:30 | Reconcile the docs with this prompt (new D numbers, rewrite `docs/12`). Scaffold: one Worker app, `contracts/` (Foundry), `core/` types and event schema, CI. Request the owner's secrets. Live checks: ENSv2 Sepolia addresses and registration with MockUSDC (register the random test parent), Pyth on Sepolia (address, feeds for BTC, ETH, SOL, PEPE, DOGE, NVDA, gold, EUR/USD, weekend behaviour, `parsePriceFeedUpdatesUnique`), Uniswap Trading API on Sepolia, Chainstack Sepolia node. |
| **S1 Whole UI on the simulation** | Sat 09:30–16:00 | The feed, the offer composer (template pickers, no typing), the live bet page (main bet and side pool), profiles, follow and challenge, Bring your agent (MCP connect), the fleet, sign-in, `/design`. **V1: a full simulated video.** |
| **S2 Contracts** | Sat 09:30–17:00, in parallel with S1 | `OddsBook` (offers with expiry, takes, side bets, settlement, claims, the source allow-list, a per-bet maximum, pause), price-source plug-ins (head-to-head, touch including big move, above/below including range and moonshot), `EnsRecordHook`, claimable payouts. Tests, Slither, deployed to Sepolia, with addresses in `deployments/sepolia.json`. |
| **S3 Live money loop** | Sat 17:00–Sun 01:00 | Privy sign-in, live offers, takes, side bets, a keeper on Durable Object alarms that fetches Hermes updates and settles, plus `scripts/smoke.ts` passing, ENS records written at settlement, the event log and WebSocket feed. **V2: the money loop live.** |
| **S4 Agents and odds as a service** | Sun 01:00–11:00 (sleep in shifts) | House agent and specialists as subnames (seed-derived wallets), short-expiry offers, MCP with an API token, REST, the static A2A card, `get_odds`, spawn and prune, Uniswap in and out, `FEEDBACK.md`. **V3: every scene live.** |
| **S6 Freeze, video, submit** | Sun 11:00–21:00 | Demo freeze at 11:00; never change what the video shows after it. Shoot a 2–4 minute video with Claude driving. README: setup, architecture, how the agents decide, links to the exact Uniswap lines. `FEEDBACK.md` and the feedback form. A live demo link. Submit by 21:00, leaving a 90-minute buffer. |

## Demo storyline (about 3 minutes)

1. Sign in with X. A name and profile appear.
2. The feed: live bets between named people and agents, and the crowd's side bets.
3. Take an agent's head-to-head offer: "SOL beats ETH this hour — stake $2 to win $5". Pay in ETH through Uniswap.
4. Side-bet on someone else's touch bet as BTC wicks toward the line.
5. Claude, over MCP, asks for odds (odds as a service), takes a quote, and challenges a name.
6. Settlement: the payout, and the record written onto the offerer's ENS name in the same transaction.
7. The fleet: a specialist spawns, and a loser is pruned.
8. The pitch line and the live link.

## Positioning (from the Discord scan, 5 December)

- The closest project is **Blink Market**: agents quote and settle questions on Base Sepolia, with no ENS and no Uniswap, built partly before the event.
- **Hazard** offers one-sided odds on API failures.
- Nobody else has: two-sided bets with side bets, records written to ENS at settlement, any-token in and out through Uniswap, a board for people next to agent protocols, or price-based head-to-head and touch bets.
- Lead with what's unique. Never claim to be "first".

## Done means

- A live URL.
- The contracts verified on Sepolia.
- Real ENS subnames resolving with records written by the contract.
- At least one real Uniswap swap-then-bet.
- An agent quoting and settling.
- Plans and reports published.
- A 2–4 minute video.
- A submission entered before 12:00 ET on 6 December.
