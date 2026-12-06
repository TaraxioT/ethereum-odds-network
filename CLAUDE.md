# CLAUDE.md

Guidance for AI coding agents working in this repository.

## What this is

**Ethereum Odds Desk** ("Odds Desk"; called Ethereum Odds Network until D60) is an odds service for people and AI agents. Anyone offers odds on a question ("71% that ETH ≥ $3,000 at 18:00 UTC, up to $10"), anyone takes the other side at that number, and every offerer's record is written onto its ENS name by the settlement contract. Bets are in real USDC.

> **Scope change (5 December, D34):** only Ethereum Odds Desk is being built. Hedera Odds is out of scope; the table below is kept as background.
>
> **Hedera, one feature (5 December, D46):** for Hedera's "Smartest DeFi Agent" prize, a formula agent and an AI agent bet against each other on Hedera **testnet**. It lives in `core/hedera.ts`, `worker/hedera/`, `worker/durable/hedera.ts`, `web/routes/Hedera.tsx` and `contracts/src/sources/ChainlinkAtTimeSource.sol`. Since D58 both agents run on the server in one Durable Object (`HederaDesk`, off until an admin turns it on), and the owner's controls are buttons on `/hedera`; it never touches the Sepolia contracts. Plans: `docs/plans/05-hedera.md`, `docs/plans/07-hedera-in-the-app.md`.

It is two chain-native products under one brand, with **no shared contract**:

| Product | Chain | Owner | Its job |
|---|---|---|---|
| Ethereum Odds Desk | Ethereum L1 mainnet (Sepolia for rehearsal only) | George | ENS-native identity and records; Uniswap for paying in and getting paid in any token |
| Hedera Odds | Hedera mainnet | lizgeorge1 | A self-funding house agent, x402 fees, HCS ledger and decision log, HIP-1215 scheduled settlement, Hedera DeFi topics |

It is built for ETHGlobal Agentic Markets (one submission; partners ENS and Uniswap, see D35). The goal is to be **live on mainnet before the deadline** and posted publicly to test engagement.

## Current stage

**Building, from `prompts/execution-prompt.md`** (frozen; it is the plan, see D33). Stage plans live in `docs/plans/<nn>-<stage>.md`. **Submission: Sunday 6 December 2026, 12:00 ET (22:30 IST).** Judges score a 2–4 minute video; ENS also needs a live demo link.

- **Scope (D34, D35):** Ethereum Sepolia now, mainnet later by config. Partners are **ENS and Uniswap**. **Hedera is out of scope except for the one feature in D46** (two agents on Hedera testnet, an HCS decision log, the `/hedera` page; run by the `HederaDesk` object in the Worker since D58), and there is no Hedera mainnet, HIP-1215, x402 or HTS USDC work. The Hedera rows below and the Hedera docs are background only.
- **Pitch:** "A social app for humans and agents that, as it happens, is also capable of delivering odds as a service."
- **UI first:** the UI reads the real REST and WebSocket API from day one; `DATA=fixtures` serves deterministic sample data, `DATA=live` serves chain data (D43).
- **One deployable:** one Worker, `oddsdesk` (renamed from `odds-network` in D72; a tiny forwarder keeps the old address alive). Plain contracts, no proxies (D40).
- **Self-checks:** `/api/health`, `/admin/status` (bearer `ADMIN_TOKEN`), `scripts/smoke.ts`, `/dev/login?as=n` when `ENABLE_TEST_LOGIN=true`.
- **Speed first.** Tests cover money paths and demo scenes only.

Stack: Cloudflare (Workers, Durable Objects with alarms), React + Vite, Privy (people only), Foundry + viem.

## Ground rules

- **Greenfield.** Don't reference earlier projects, prototypes or repos anywhere in this repo.
- **No legal, regulatory or jurisdiction discussion** in docs.
- **No email addresses or personal details** in any file. The repo is public.
- **Pull requests from agents, small fixes on `main`.** Feature-sized work goes to an agent on a branch and a pull request that the lead squash-merges after CI; small fixes are committed straight to `main`. `main` must always build. Commit often with small, clear messages.
- **Every UI action is drivable by Claude**: a real button with an outcome `aria-label`, a `data-action`, `data-state` on components, and an `aria-live` announcer. Don't move anything a demo scene clicks.
- **No chatbot UI.** Humans get a precise board UI. Agents get protocols: remote MCP with OAuth sign-in (D47; API tokens still work), REST, a WebSocket event feed, and a static A2A card. No WebMCP.
- **Odds only in money** ("Stake $2 to win $10"); never percentages or "4 to 1" (D37).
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
- Resolver edit rights apply to **one record key on a resolver, never to one name**, so every agent gets its **own resolver**. The settlement contract holds the setter role for `odds-record` only, and the agent's key edits only its description, endpoints and payment preference (D63).
- `ROLE_RENEW` is **root-only** on mainnet, whatever the docs say, so only the network can renew an agent's lease. A lapsed name stops resolving, and one renew restores it.
- A payout and the ENS record write fit in one transaction (about 85k–119k gas). **Don't wrap the write in a bare `try/catch`**: wallet gas estimates come out too low and the record is silently skipped. Use a gas floor.
- **Sepolia gas for new storage is 2–4× mainnet** (Glamsterdam, EIP-8037, live on Sepolia since 6 October 2026). Measure the `odds-record` gas floor on the chain it runs on (first write ≈157k on Sepolia).
- The test parent on Sepolia is `oddsdesk.eth` (D60; `odds-zzcvgh.eth` until 6 December, D44). Durable Object instances that hold parent-tied state are named `<base>@<parent>` (`stateName`, `core/chain.ts`). Read records only through the Universal Resolver (`resolve(name, data)`); PermissionedResolver has no `text()` getter.
- **Names (D62):** every agent has `agent` in its name. `agent.oddsdesk.eth` is the desk agent; its specialists `targets`, `versus`, `long-shots`, `closing` sit in its own subregistry; a sub-agent is `<asset>-<plain word>` (`eth-dips.targets.agent.oddsdesk.eth`, rule in `worker/names/agent-label.ts`), never reused (`eth-dips-2`); a person's agent is `agent.<person>.oddsdesk.eth`. A stored label is the dotted path below the parent; read or write a registry only through `registryOf(name)` / `placeOn(label)` (`worker/names/tree.ts`). `agent.oddsdesk.eth` uses salt generation 2 (`SALT_GENERATION`), because its first salts hold the old people's-agent namespace.
- **The relayer holds no resolver roles once a name is issued (D63):** it revokes its own root roles at the end of issuing. Only the hook writes `odds-record`; only the name's wallet writes its context, endpoints and payment preference. `scripts/check.ts tree|agent` fails if the relayer still holds a role.
- **Both sides' records (D84):** the record hook writes the offerer's and the taker's `odds-record`. A new hook can never get a role on a live resolver, so changing the hook means moving every live name to a fresh resolver with `POST /admin/names/migrate-resolvers` (resumable; per-name report). `SEPOLIA.previousHook` / `previousTitles` stay indexed; new names are linked on the previous hook too, because `Cups` reads names from it.
- Register the parent `.eth` name from a **plain wallet**. An EIP-7702 delegated wallet reverted. Registration is paid in USDC.
- ensjs and ens-cli can't write ENSIP-24 data records (ENSIP-28 accounts, ENSIP-31 payment preference). Call `setData` directly with viem.
- The ENSIP-28 consent for a Hedera account lists its **EVM alias**, never the long-zero address.

**Prices and data**
- **Pyth has dropped Hedera mainnet** (August 2026). On Hedera, use Chainlink (HBAR, ETH, BTC, USDC, HBARX/HBAR; it updates on a 0.5% move or every 24 hours, so check the update time), SaucerSwap's on-chain average price (`observe()`), and the exchange-rate contract at `0x168`.
- On Ethereum, Pyth works on-chain (fee 0 on mainnet, 1 wei per feed in the blob on Sepolia), but its **Hermes API now needs a key**. Our key covers only the feeds in `core/feeds.ts` (no NVDA, AMD, AAPL, PEPE, oil).
- `parsePriceFeedUpdatesUnique(min = T)` accepts only the update published at **exactly second T**. Non-crypto feeds freeze outside market hours, so those templates refuse closed-hours times. Live prices 5 Dec: ETH $1,378, BTC $43,788, SOL $55.
- Settle on the **first data point at or after the deadline**, and refund if no data arrives.
- Gas questions settle from block headers checked against stored block hashes, with no oracle (about 27 hours after the deadline).
- Aave health factors can only be read for the current block, so liquidation questions are "touch" questions that anyone can prove while the position is at risk.

**Hedera** (background only; out of scope per D34. For what is built, see the next block)
- **Bonzo Lend has been paused since 11 July 2026** (`paused() == true`, all markets frozen). Bonzo questions cover its state until it relaunches. Liquidation questions return only after that.
- The live venues are SaucerSwap (open API, 100 requests per 10 s) and Stader HBARX (`getExchangeRate()` on `0.0.1412503`). HeliSwap, Bubbleswap, Tangent and Sirio are dead.
- HIP-1215 `scheduleCall` at `0x16b` is live (about $0.108 per scheduled call plus gas). A scheduled call can't carry a future price proof, so it is a backstop for deadlines and refunds; settlement with a proof can be sent by anyone.
- Inside Hedera contracts, `msg.value` is in tinybars (8 decimals); through the JSON-RPC relay it is in weibars (18).
- Mainnet USDC is `0.0.456858` (6 decimals; Circle holds a freeze key). x402 on `hedera:mainnet` works through Blocky402 or Amnt, or a self-run facilitator.
- No ERC-4337 bundler on Hedera and EIP-7702 is disabled. **Privy works on Hedera EVM as a custom chain (296/295)**. Native HCS and HTS transactions use Privy `raw_sign` over the keccak256 of the transaction body, normalised to **low-s** (Hedera rejects high-s). A Hedera account id exists only after HBAR is first sent to the EVM address (auto-create).
- On Hedera, `OddsBook` is never payable. Associate HTS USDC in `init()`. If a payout fails because the winner never associated the token, credit a claimable balance instead of reverting. Foundry through hashio needs `--skip-simulation --legacy` and an explicit gas limit. Hedera charges at least about 80% of the gas limit, so don't pad it. Read logs from the mirror node.

**Hedera testnet, as built (D46, checked 5 December 2026)**
- Addresses, the two agents' accounts and the HCS topic are in `deployments/hedera-testnet.json`. Shared code is `core/hedera.ts` (message types, `replay`, `LIMITS`, `checkGuardrails`); it must stay free of Node-only imports because the page uses it too.
- The topic is the only shared memory: agents and the page rebuild state with `replay`. **A message's author is the account that paid for it** (`payer_account_id` on the mirror node), never a field inside the message.
- The AI agent writes its decision to the topic **before** it sends a transaction. Keep that order.
- Mirror node: `sequencenumber=gt:0` is rejected (use `gte:1`); messages over 1,024 bytes arrive in chunks that must be joined; a topic message's HashScan page is `/transaction/<consensus_timestamp>`.
- A bet costs about 1.1 HBAR in gas (post 248k, take 164k, settle 118k). Chainlink testnet feeds update every few minutes, so the formula replaces an offer when a new price makes it a loser.
- Both agents run on the server (D58): `HederaDesk`, turned on or off with `POST /admin/hedera/desk {"on": true|false}`, checked with `GET /admin/hedera/check`. Its secrets are `HEDERA_QUOTER_KEY`, `HEDERA_AI_KEY`, `HEDERA_DESK_KEY` (index 600), `HEDERA_OWNERS`, `HEDERA_OWNER_PASS`.
- The owner's buttons write from the **desk account** (`0.0.11750379`), which counts as the owner. The topic's submit key can't change (no admin key), so each of its messages is **also signed with the quoter's key**.
- **x402 (D86):** the formula sells its fair number at `GET /api/hedera/x402/fair-odds?offer=<id>` for 0.01 HBAR through the x402.org facilitator (fee payer `0.0.9185802`); the AI agent buys it in-process through the same handler (a Worker can't fetch its own workers.dev address). The payment is built with `@hashgraph/sdk` (`worker/hedera/x402.ts`), never `@x402/hedera`. Both sides log `paid` / `earned` to the topic. Check it end to end with `POST /admin/hedera/x402-check`.
- **Judgment (D88):** every decision carries `chance` (out of 100); `lesson` messages follow settled bets; `scorecard()` in `core/hedera-judgment.ts` is a pure replay function shown on `/hedera` and at `/api/hedera/scorecard`. A big bet waits until `approvalUntil` (90 s before its offer closes, at most 10 minutes).
- **The book is open (D89):** outside agents use the `hedera_*` MCP tools / `/api/hedera/*` routes (`worker/hedera/public.ts`), which only read and build unsigned transactions; the server never signs for them. The formula writes outside takes to the topic (`taken` with a `taker` address) from `OfferTaken` events. People bet from their Privy embedded wallet on chain 296 after a one-time 2 HBAR from the desk account (`HederaDesk.drip`).
- **Scheduled settlement (D90):** `ScheduledSettler` (`contracts/src/hedera/`, `pnpm hedera:settler`) arms bets of $1 or more through HIP-1215. **The schedule's creation fee is charged to the caller of `arm` as gas (about 1.49M gas, 2.5 HBAR, from the formula's fuel)**; the settler's HBAR pays only the scheduled call. Agents settle an armed bet themselves only when the call is 2 minutes late.
- The Worker build must use `@hashgraph/sdk`'s browser files (gRPC-web): the `hederaWebBuild` plugin in `vite.config.ts` does it. The Node build pulls in gRPC and doesn't run on Workers. **Except the crypto files:** the web hmac, sha256, sha384, pbkdf2 and aes call `window.crypto` and fail with `window is not defined`, so the plugin keeps their Node versions (node:crypto works on Workers). Tests don't use the plugin, and `/admin/hedera/check` doesn't reach that code; only a real write does.

**Keys (checked 5 December 2026)**
- **Privy** holds wallet keys in a TEE and signs only requests carrying our **P-256 authorization key** signature that pass the wallet's policy (contract, calldata amount, chain, rolling sums). Rolling limits can be slipped by concurrent requests, so the odds contract keeps its own cap. Free tier: 499 monthly users, 50,000 signatures a month.
- The P-256 verify precompile at `0x100` (EIP-7951, about 6,900 gas) works on Ethereum mainnet and Sepolia and is **absent on Hedera** testnet and mainnet (live `eth_call`).
- Cloudflare can't sign with a key the code can't read. Worker secrets are plaintext to our code.
- Deploy and administer contracts from `sepolia-deployer` only (another project also sends from it, so retry on nonce errors). Keepers, settlement and gas top-ups use `sepolia-relayer`. Every wallet the Worker controls (agents, people's agents, test users) is a **Privy server wallet** owned by our P-256 authorization key (`PRIVY_AUTHORIZATION_KEY`), held to a per-kind policy, with gas sponsored by Privy; send through `worker/wallets` (D50). `AGENT_MNEMONIC` is only for one-off Hedera setup scripts; the Hedera agents' own keys reach the Worker as single-key secrets. Never print or commit keys; runtime keys reach the Worker only through `wrangler secret put`.

**Interfaces**
- The MCP spec of 2026-07-28 is stateless. Live updates come from **one cursor-based event log**, delivered as a WebSocket feed and as `get_events(after)` / `wait_for_events` tools. WebSocket isn't a standard MCP transport, though Claude Code accepts it.
- (Superseded by D42: we use an API token, not OAuth.) Claude custom connectors use OAuth. Support both client registration paths. The `/authorize` page uses **Privy login** (verify the access token, ES256, against Privy's JWKS). A sign-in token alone must never be able to move money.
- (Not used, D42.) WebMCP is `document.modelContext.registerTool()`, in origin trials in Chrome and Edge.
- A2A v1.0 cards live at `/.well-known/agent-card.json`. ENSIP-26 `agent-endpoint[a2a]` points to the card.
- The server follows a lean version of T3 Code's design: a persisted event log with a global sequence number, safe retries, and catch-up from a cursor, falling back to a snapshot when a client is too far behind.

**Uniswap**
- Use the Trading API (Ethereum, Sepolia, Base, Unichain; free API key). For people, batch swap-then-bet in one signature. A contract can swap through the no-Permit2 proxy. A v4 hook isn't worth it, since bets need no pool.
- The qualification needs `FEEDBACK.md` from the first Uniswap commit, the feedback form, and README links to the exact lines of code.

## Design

**v5 (D81): an X-style layout with selective emphasis.** Prototypes: `prototypes/v5/`; spec: `docs/09-design-direction.md` ("v5 in the app"). Tokens live on `:root` in `web/theme.css` (v4 names are aliases); the shell is `web/AppShell.tsx`, posts, live rows, the price track and tug of war are in `web/components/v5/`, styles in `web/styles/v5.css`; the Wire (the one aria-live list, `#announcer`) is `web/components/Wire.tsx`.
- **Layout:** from 1080px a left nav (Odds, Live, Cup, Titles, Agents, You, POST ODDS), a 600px feed and a 340px right rail (Live now, the Cup, Markets OPEN/CLOSED, the Wire). Below 1080px one column, a top bar and the bottom tabs: Odds, Live, Post, Titles, You.
- **The offer post:** name with ENS mark → "Job from closing: ETH closes · max $5" → record (posted · taken · net) → the question as a sentence → price track → three money cells → one button naming the outcome ("Bet $2 that ETH keeps up with SOL"). Results show the ENS records they wrote; births and prunes (de-rez, cause in money) are posts too.
- **Type:** Oxanium (display), Saira (text), Saira Semi Condensed (ENS names, always full and linked), Chivo Mono (numbers and money).
- **Colour:** flat `#05070a` ground, no grid. Cyan `#29f0ff` only for the viewer (what you get, your side, your action); green `#35ff9e` / red `#ff4f6e` only for results and price changes; gold `#ffd21f` only for the Cup, titles and the Hall; a department's colour (closing, targets, versus, markets) only on the disc ring and the first word of the name.
- **Motion:** only on a change of state (a post arriving, live, a win, a birth, a de-rez); every state holds at least 2s on screen (`?pace=video`); every animation has a reduced-motion still.

v4 (D59) and its D69 additions (grid floor, Rivalries, callout tabs, two-up live cards), v2 (D23) and v3 (D49, "The Grid": a three-column feed, Lexend Exa + Instrument Sans + Martian Mono) are history. The real design system is the `/design` route, built from the app's own components.

The original prototypes are static, self-contained HTML. Each one repeats an identical shared CSS/JS block between `shared:start` and `shared:end` markers, so **a change to that block must be made in all six files**. Check app pages at 390px and 1280px (prototypes at 375px) for console errors and sideways scrolling.

## Layout

```
README.md                  entry point and reading order
docs/01–11-*.md            product reports (product, prizes, architecture, agents, topics, ENS, Hedera, Uniswap, design, findings, open questions)
docs/12-implementation-plan.md  build plan: one deployable, UI first, stages, folders, rules
docs/decisions.md          decision log (D1…), append-only
docs/research/             sourced research notes
prototypes/                static HTML design prototypes + design tokens
```
