# Plan 07 · Hedera inside the app: one product, run from the server (S7)

Stage window: Saturday 5 December 23:45 IST to Sunday 6 December 11:00 IST (the demo freeze in plan 06). Decision: D58, which replaces two lines of D46: "runs as local scripts" and "the deploy command is never run for Hedera work".

## Progress (6 December)

- Done on branch `hedera-in-the-app`: the `HederaDesk` object with both agents, the desk account `0.0.11750379` (co-signed writes checked live, message 391), the owner's buttons and private link, the "Who runs the agents" panel with last turns and gas, the newest decision opened with its checks, Hedera in the main menu and a card on the Grid, tests for the approval states and the desk counted as the owner.
- Switched over (6 December, 19:23 UTC): merged (#18), deployed with the desk off, set the five secrets, `/admin/hedera/check` passed, stopped the laptop agents and turned the desk on. The first turns failed with `window is not defined`: the SDK's web crypto files call `window.crypto`, so the Worker build now keeps the Node versions of those. Every turn since has been clean (first server offers: 154 and 155; AI decisions from message 422 on). The laptop scripts and their `pnpm` commands are deleted.
- Not started: steps 4 to 6 (ENS `accounts[296]` and `odds-record[hedera]`, `GET /api/hedera`, the MCP tool).

## Why

Ethereum Odds Network is one team product. The Hedera work was kept in its own folders only so it could not break the live Sepolia demo. It was never meant to be a second project. Three things are wrong today:

1. **The two Hedera agents run on one laptop.** If the laptop sleeps, the duel stops. Nothing in the product may run on a laptop.
2. **The owner's controls are terminal commands** (`pnpm hedera:approve` and the rest). The owner should press buttons in the app.
3. **Hedera sits on a page of its own**, and ENS doesn't know the Hedera agents exist. It should be one app, one set of ENS names, one record and one submission.

## Goals

- Both Hedera agents (the formula and the AI agent) run inside the live server, all day, every day.
- The owner approves, says no, stops and restarts the AI agent with buttons in the app.
- Hedera is part of the main page and the main feed.
- The two Hedera agents have ENS names on Sepolia. Their Hedera accounts and their Hedera record are on those names, and anyone can check them.
- One submission: Hedera becomes the third partner, with ENS and Uniswap.

**Not goals:** Hedera mainnet, x402, HIP-1215 or HTS USDC (D34 and D46 stand). Payment preference (ENSIP-31) for Hedera. Taking Hedera offers from the Sepolia board.

**Anti-goals** (failure even if everything else works): two copies of an agent running at once; anything that breaks the live Sepolia demo; any step that needs the owner to type a command.

## What exists today (checked Saturday 5 December, 23:30 IST)

| Part | State |
|---|---|
| Contracts on Hedera testnet (chain 296) | `OddsBook`, `ChainlinkAtTimeSource`, `TestUSD`. Unchanged by this plan. |
| Decision log | One HCS topic, `0.0.11747234`, about 280 messages. |
| The formula | `scripts/hedera/quoter.ts`, every 20 seconds, on a laptop. In the hour to 23:40 IST it spent 21 HBAR on 48 contract calls: 42 were new offers replacing old ones (each offer was takeable for only 5½ minutes), 4 returned stakes, 2 settled bets. It had 74.5 HBAR left, enough until about 03:00 IST. **Topped up with 250 HBAR from the owner account at 23:41 IST** (now 324.5; the owner has 477). |
| The AI agent | `scripts/hedera/agent.ts`, Claude Haiku, every 60 seconds, on a laptop. Spent 1.1 HBAR in the last hour and has 125 HBAR. |
| Owner commands | `scripts/hedera/owner.ts`, signed by the owner account `0.0.11732094` (727 HBAR). |
| The page | `/hedera` reads the log from the mirror node in the browser. The main page doesn't link to it. |
| ENS | No name mentions Hedera. |

## The check that makes this possible

The server is a Cloudflare Worker. Before writing this plan I tested whether a Worker can write to Hedera directly. The test ran in `wrangler dev`, the same runtime as production, on Saturday 5 December at 23:28 IST:

- Hedera's own library (`@hashgraph/sdk`, its browser build) sends over plain HTTPS ("gRPC-web") and runs in a Worker unchanged.
- A topic message signed **with a wrong key on purpose** came back `INVALID_SIGNATURE` in 0.7 seconds. The real network read and refused it, and nothing was posted.
- The receipt for the agents' newest real message came back `SUCCESS, sequence 273` in 0.9 seconds.
- The free balance query answers `BUSY` (Hedera throttles it). Balances are read from the mirror node instead.

Size: the library adds about 3.0 MB to the Worker (0.4 MB compressed). Only the Hedera part loads it, through a dynamic `import()`, so the rest of the app doesn't start any slower. If the upload limit gets in the way, the fallback is to hand-write the two messages we need (submit and receipt), about 200 lines.

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A Durable Object in the one Worker, using Hedera's browser library** | Same deployable, same logs, same secrets. Tested above. Adds 0.4 MB compressed. | **Picked** |
| Cloudflare Containers running the existing scripts | No porting, but a second deployable, slower starts and a new bill. Not verified on this account. | Dropped |
| A hand-written Hedera encoder in the Worker | Smallest, but the field numbers, message chunks and receipts are all ours to get right tonight. | Fallback only |
| Keep the scripts on a laptop | Ruled out by the owner. | No |

For the keys:

| Approach | Trade-off | Verdict |
|---|---|---|
| **The agents' existing keys as Worker secrets** (never the mnemonic), plus one new key for the owner's buttons | Keeps both accounts and their whole history. Testnet money only. | **Picked** (D58) |
| Privy server wallets (as D50 does on Sepolia) | A log message needs a native Hedera signature, and our Privy policies cover Sepolia only. It would also mean new accounts, which splits the duel's history. | Later |

## What runs where, after this plan

| Part | Where | How often |
|---|---|---|
| The formula | Worker: Durable Object `HederaDesk` (one instance, named `desk`), alarm loop | every 20 seconds |
| The AI agent | the same Durable Object | every 60 seconds |
| Owner buttons | the app: the Hedera card on the main page, and the Hedera view | when pressed |
| Hedera record on ENS | Worker, through the relayer, on Sepolia | after a settlement, at most once every 10 minutes per name |
| Decision log | the HCS topic | unchanged |

Nothing runs on a laptop. `scripts/hedera/quoter.ts`, `agent.ts` and `owner.ts`, and their `pnpm` commands, are deleted, so they can't be started by mistake. `deploy.ts` and `smoke.ts` stay as one-off setup tools.

## Steps, in build order

Each step is a pull request from the branch `hedera-in-the-app`, squash-merged after CI and then deployed. Step 1 ships first because it moves the agents off the laptop.

### 1. The Hedera desk in the Worker

- New folder `worker/hedera/`:
  - `hcs.ts` writes to the log: submit, then wait for the receipt. Hedera's browser library is loaded with a dynamic import.
  - `chain.ts` sends transactions with viem through hashio (`https://testnet.hashio.io/api`) and reads prices, offers and bets.
  - `quoter.ts` runs one turn of the formula.
  - `ai.ts` runs one turn of the AI agent.
  - `headlines.ts` reads the news.
  - All of it is ported from `scripts/hedera/*` with the same logic. Shared rules stay in `core/hedera.ts`.
- `worker/durable/hedera.ts` holds `HederaDesk`. Its alarm runs a formula turn every 20 seconds and an AI turn every 60 seconds. It stores whether it is on, the time of each agent's last turn, the last error, and any decision waiting for a person.
- **Approval without waiting in a loop.** When a decision needs a person (a stake above $3), the desk writes it to the log as it does today and remembers it. On each turn it checks the log for the owner's answer and acts on it. With no answer after 120 seconds, the decision is dropped, as today.
- **Order kept.** A decision is written to the log, and its receipt received, before any transaction is sent. The kill switch is read again just before sending.
- **Keys** are Worker secrets: `HEDERA_QUOTER_KEY` (key index 0), `HEDERA_AI_KEY` (key index 300) and `HEDERA_DESK_KEY` (new, see step 2). The mnemonic itself never goes on the server. The Worker already has `ANTHROPIC_API_KEY`.
- **Off switch.** The desk starts off. An admin route turns it on and off, with no redeploy needed. The every-minute cron re-arms the alarm if it ever stops.
- **Fuel.** Almost all the formula's fuel goes on replacing offers (42 of 48 calls in an hour, about 0.5 HBAR each), against 2 bets an hour. Offers now run 20 minutes instead of 8, and an offer is replaced because the price moved at most once every 10 minutes per asset. That is about 10 to 15 new offers an hour, so 5 to 8 HBAR an hour. The card shows the hours of fuel left. Below 10 HBAR the formula stops posting new offers but keeps settling.

### 2. The owner's buttons

- **A new Hedera account for the buttons**, which I create once and fund with 10 HBAR. `core/hedera.ts` counts its messages as the owner's. The owner's own key never goes on the server: it may hold more than test money.
- `POST /api/hedera/owner/approve|deny|halt|resume` is allowed for signed-in people whose names are listed in `HEDERA_OWNERS`, or with the admin token. The server writes the owner's message to the log, then wakes the desk so an approved bet goes out at once.
- **Buttons**:
  - On a waiting decision: **Approve this bet** and **Say no**.
  - On the card: **Stop the AI agent** or **Restart the AI agent**, whichever applies.
  - Each is a real button with an outcome `aria-label`, a `data-action` and `data-state`. Results are announced through the existing `aria-live` announcer.

### 3. Hedera from the main page

- **On the Grid** (the home page), a "Hedera duel" card in the right-hand column shows:
  - the formula against the AI agent, with the score and money won or lost
  - the newest decision and its reason
  - any bet waiting for approval, with its two buttons
  - fuel left
  - a way in to the full Hedera view
- **In the menu:** a "Hedera" entry.
- **In the main feed**, each AI decision appears as the agent's thought (`agent.thought`, from `hedera.odds-zzcvgh.eth`), with a Hedera badge and links to HashScan and to the log message. The formula's moves appear as `agent.action` from the house.
- **Explorer links follow the chain**: Etherscan for Sepolia, HashScan for Hedera. A new `core/explorer.ts` replaces five hard-coded Sepolia links (`web/components/Names.tsx`, `web/components/TxButton.tsx`, `web/live/payout.tsx`, `web/live/progress.tsx`, `core/fixtures.ts`).
- The Hedera view stays as a page inside the app, and `/hedera` keeps working for old links.

### 4. One set of ENS names

- **The formula is the house.** It already uses the house's key (`agents.house.owner`, `0x09bF…4d8C`) on Hedera. `house.odds-zzcvgh.eth` gains `accounts[296]` and its ENSIP-28 consent, signed by that key.
- **The AI agent gets `hedera.odds-zzcvgh.eth`**, a network agent like `pairs` and `touch`. The label `hedera` is already reserved for the network. It gets:
  - class `Agent` and a description
  - `accounts[296]` (`0xDc53…c5e2`) with the consent that key signs
  - `agent-endpoint[web]` pointing at its view
  - `odds-record[hedera]` (step 5)
- **How a Sepolia name can vouch for Hedera.** Ethereum can't read Hedera's history, so the network relays the record and makes it checkable:
  1. Each Hedera key signs its own consent (EIP-712).
  2. The relayed result goes under its own key, `odds-record[hedera]`, so it stays true that only the settlement contract writes `odds-record`.
  3. Every value names the log position it was computed from, which anyone can replay.

### 5. One record

- `odds-record[hedera]` has the same format as `odds-record`, plus the log position, for example `v1 bets=12 won=7 lost=5 net=+3.40 log=0.0.11747234#291`.
- The relayer writes it. It is admin of the network's resolvers and holds every setter role. The value comes from the desk's replay of the log, is written at most once every 10 minutes per name, and only when it has changed.
- The profile page shows the Sepolia record and the Hedera record side by side.

### 6. For agents

- REST: `GET /api/hedera` returns the desk's status and the state rebuilt from the log.
- MCP: a read-only `get_hedera` tool.
- The WebSocket feed and `get_events` carry the step 3 events, with no extra work.

### 7. Switch-over, with no double running

1. Merge step 1 and deploy, with the desk off.
2. Set the three secrets. Create and fund the buttons' account.
3. Stop the two laptop agents.
4. Turn the desk on. Watch the first formula turn and the first AI turn land in the log, within 2 minutes.
5. The laptop scripts are deleted on `main`, so they can't come back.

### 8. Docs

- D58 in `docs/decisions.md`.
- `CLAUDE.md`: one product on two chains instead of two products with two owners, and the Hedera block updated.
- `README.md`, plan 05 (a pointer to this plan), and plan 06 (Hedera as the third partner, plus a Hedera scene).
- `docs/10-findings.md`: a Worker can write to HCS over gRPC-web, and the balance query answers `BUSY`.
- `docs/11-open-questions.md`.

## Prize text this answers

From `docs/02-prizes.md`, verbatim clauses on the left:

| Clause | What changes | Where |
|---|---|---|
| "An AI agent that decides on and executes at least one DeFi action on Hedera testnet or mainnet" | Same agent, now running on the live server all the time instead of on a laptop. | `worker/hedera/ai.ts` |
| "Guardrails like spending limits or human approval for large moves" | Approval becomes a button in the app. It used to be a terminal command. | step 2 |
| "Useful decision audit trail on HCS" | Unchanged log. Each decision also appears in the main feed with a link to its log message. | step 3 |
| "Multiple agents coordinating or competing" | The formula (the house) against the AI agent, shown on the main page. | step 3 |
| "list the accounts it operates with each account's signed consent" (ENS) | `accounts[296]` with consent on `house` and `hedera`. The prize table calls this "the link between the two products". | step 4 |
| "Hedera must be central" (host notes) | Hedera is on the main page, in the main feed and on the agents' names. It stays on testnet (D46). | steps 3–5 |

## Risks

- **Worker size or start-up time** with Hedera's library. Mitigation: the dynamic import. Fallback: the hand-written encoder.
- **Keys on the server.** Key index 0 also owns `house.odds-zzcvgh.eth` on Sepolia, and holds 0.001 ETH and no USDC there. The relayer key already on the server has more power over that name, so this adds no new power over ENS. Recorded in D58.
- **Deploys are manual** (`wrangler deploy`). Deploy only from an up-to-date `main`, so nobody's newer work is overwritten.
- **Model cost.** One Haiku call a minute is about 1,440 calls a day, on the network's own key. This is the network's own agent, so it doesn't break the rule about paying for other people's models.

## Verification

- Tests (money paths only):
  - the approval state across turns: approve, say no, time out
  - the buttons' account counted as the owner in `replay`
  - the `odds-record[hedera]` text
- Live, after the switch-over:
  - formula offers and AI decisions land in the log every few minutes, with the laptop off
  - **Approve this bet** sends a waiting bet, and **Say no** drops one
  - **Stop the AI agent** stops it within one turn
  - HashScan links open
  - `hedera.odds-zzcvgh.eth` resolves through the Universal Resolver, with `accounts[296]` and `odds-record[hedera]`

## Left to the builder

- How the desk's work is split across alarm turns, and its retry and back-off on hashio errors.
- The exact wording on the card. It follows plan 01 and the "Odds only in money" rule.
- Whether formula moves show in the feed one by one or as a summary, if one by one is too noisy.
