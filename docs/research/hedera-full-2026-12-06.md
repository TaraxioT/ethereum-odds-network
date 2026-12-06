# Hedera, fully implemented: what it should mean and how to build it

Research note and plan, 6 December 2026. Every live check below was made between **14:12 and 14:16 UTC** that day unless a different time is given. This is advice only: no app code, deployment, transaction or secret was changed for it. Anything not checked is marked **UNVERIFIED**.

Terms used here, defined once:

- **HCS** (Hedera Consensus Service): an append-only message log on Hedera. A "topic" is one such log.
- **x402**: a way to pay for one HTTP request. The server answers `402 Payment Required` with a price, the client signs a payment and asks again, and a **facilitator** (a third-party server) checks the payment and submits it to the network, paying the network fee.
- **ERC-8004**: a standard on-chain registry of AI agents. Registering mints the agent a numbered entry that points to a file describing it.
- **HCS-14**: a Hedera community standard for a universal agent id (a "UAID"), a text id built from facts about the agent.
- **HIP-1215**: a Hedera feature that lets a contract schedule a future call to a contract, with no server involved.
- **Mirror node**: Hedera's public read-only API for accounts, transactions and topic messages.

## Answers first

1. **"Fully implemented" should mean: all six extra points of "Smartest DeFi Agent" are met with on-chain proof, the agent's judgment is measured in public, and the Hedera book is open to players who are not us.** Today four of six are met. The two missing ones (x402 and on-chain identity) are both small, because the facts turned out well: x402 works on Hedera testnet in plain HBAR with no API key, and the official ERC-8004 registry is already deployed on Hedera testnet at the same address we use on Sepolia.
2. **Stay on Hedera testnet.** The prize text allows it ("on Hedera testnet or mainnet"), and mainnet earns an extra point only in the other track.
3. **Enter "Most Profitable Agent" only if an outside party has paid the agent by the time the submission is updated.** ETHGlobal's rule makes entering free: both Hedera tracks count as one partner prize. But the track requires revenue "from counterparties other than the builder", and we have none yet. Do not shape the build around it.
4. **Biggest risk:** the x402 client library pulls in a second Hedera SDK that may not run on Workers. The plan avoids it by building the payment with the SDK already in the Worker; that needs a one-hour trial before anything else is built on it.

Recommended order:

| # | Item | Prize clause it earns (verbatim) | Size |
|---|---|---|---|
| 1 | The AI agent buys data over x402; the formula sells it | "Pays for its own data via x402" | about half a day |
| 2 | On-chain identity: ERC-8004 on Hedera, an HCS-14 id, and ENS names | "On-chain agent identity using ERC-8004 or HCS-14" | half a day, plus half a day for the ENS names |
| 3 | Measured judgment: a calibration scorecard, lessons on HCS, a faster price signal, approvals that get answered | "We're judging how smart and useful your agent is" · "Reacts to live data" · "human approval for large moves" | about a day |
| 4 | Open the Hedera book: MCP and REST tools, then a button for people | "Multiple agents coordinating or competing" · "useful" | half a day for tools, a day for the button |
| 5 | Settlement scheduled by a contract (HIP-1215) | none of the listed extra points; a Hedera host preference | half a day |
| 6 | Not now: Hedera mainnet, real USDC, SaucerSwap orders | | |

Items 1 to 3 are the entry. Item 4's tools are cheap and make item 1 honest. Item 5 and the people's button come last.

---

## 1. Live facts the plan depends on

| Fact | Result | How it was checked |
|---|---|---|
| The app is up | `ok: true`, commit `19809dd`, `data: live`, Sepolia | `GET https://oddsdesk.mathew.workers.dev/api/health`, 14:12 UTC |
| The Hedera agents are running | `on: true`, no errors, model `claude-haiku-5-5`. The last ten lines from the AI agent are all "pass". | `GET /api/hedera/desk`, 14:12 UTC |
| Fuel | Formula `0.0.11747061`: 220.87 HBAR (the API estimates 128 hours left). AI agent `0.0.11747066`: 103.63 HBAR. Desk `0.0.11750379`: 9.99 HBAR. | mirror node `/balances`, 14:12 UTC |
| The decision topic is alive | Last message is sequence 1462, paid by the AI agent's account | mirror node `/topics/0.0.11747234/messages?order=desc&limit=1`, 14:12 UTC |
| Chainlink testnet feeds are fresh | HBAR $0.05010 (9 minutes old), BTC $45,844.64 (11 minutes), ETH $1,419.65 (17 minutes) | `latestRoundData()` on the three feeds in `deployments/hedera-testnet.json` through `testnet.hashio.io`, 14:13 UTC |
| HIP-1215 answers on testnet and mainnet | `hasScheduleCapacity(now + 600 s, 500,000 gas)` returned `true` on both | `eth_call` to `0x16b`, selector `0xdfb4a999`, 14:13 UTC |
| x402 on Hedera **testnet** has a free public facilitator | `https://x402.org/facilitator/supported` lists `hedera:testnet`, scheme `exact`, fee payer `0.0.9185802`, protocol version 2. No API key. | live `GET`, 14:13 UTC; [Hedera docs](https://docs.hedera.com/solutions/ai/x402/facilitators.md) |
| A second testnet facilitator exists | Launa, `https://testnet.facilitator.launa.dev`, fee payer `0.0.9839454`, "open to everyone" | Hedera docs, same page. Its `/supported` was **not** called: **UNVERIFIED** live |
| x402 on Hedera **mainnet** | Blocky402 (`api.blocky402.com`, fee payer `0.0.10571514`) and Amnt (`facilitator.amnt.io`, fee payer `0.0.10774954`) both list `hedera:mainnet` | live `GET /supported`, 14:12 UTC. Whether `/settle` needs a key is still **UNVERIFIED** |
| x402 on Hedera pays in HBAR or any HTS token | Asset `0.0.0` means HBAR, amounts in tinybars (1 HBAR = 100,000,000 tinybars). The payment is "a direct, partially-signed `TransferTransaction`" that the facilitator co-signs as fee payer and submits. | [exact scheme](https://docs.hedera.com/solutions/ai/x402/exact-scheme.md), [paying](https://docs.hedera.com/solutions/ai/x402/pay-with-x402.md) |
| x402 packages | `@x402/hedera`, `@x402/core`, `@x402/fetch` are all 2.33.0, published 1 December 2026. `@x402/hedera` depends on `@hiero-ledger/sdk` 2.90.1. The Worker uses `@hashgraph/sdk` ^2.81.0. | npm registry, 14:12 UTC |
| Both agents can receive any token | `max_automatic_token_associations: -1` (unlimited), ECDSA keys, no tokens held | mirror node `/accounts/<id>`, 14:13 UTC |
| Circle's test USDC exists on Hedera testnet | Token `0.0.429274`, "USD Coin", 6 decimals, has a freeze key | mirror node `/tokens/0.0.429274`, 14:13 UTC |
| **ERC-8004 is deployed on Hedera testnet** | `0x8004A818BFB912233c491871b3d84c89A494BD9e` has code; `name()` is "AgentIdentity", `symbol()` "AGENT", `getVersion()` "2.0.0"; Hedera contract id `0.0.7919997`. It is in use: a `register(string)` call (selector `0xf2c298be`) landed at 14:10 UTC today. The reputation registry `0x8004B663056A597Dffe9eCcC1965A193B7388713` also has code. | `eth_getCode` and `eth_call` through `testnet.hashio.io`; mirror node `/contracts/…/results`, 14:13 UTC |
| ERC-8004 is **not** on Hedera mainnet at the usual addresses | `eth_getCode` returned `0x` for `0x8004A169…a432` and `0x8004BAa1…9b63` | `mainnet.hashio.io`, 14:12 UTC |
| HCS-14 | Status "Draft". Two id forms: `uaid:aid:…` (derived from the agent's data) and `uaid:did:…` (wraps an existing id). It has a section on lining up with ERC-8004. Library: `@hashgraphonline/standards-sdk` 0.1.192 (19 October 2026). | [hol.org/docs/standards/hcs-14](https://hol.org/docs/standards/hcs-14/); npm. The exact fields that go into the hash were **not** read: **UNVERIFIED** |
| SaucerSwap's API is open | Mainnet `/tokens` returned 1,544 tokens with no key; HBAR $0.05034, USDC $1.0010. Testnet `/tokens` answered 200. Mainnet total value locked $20.8M. | live `GET`, 14:13–14:15 UTC |
| SaucerSwap leads the Chainlink testnet feed | At 14:15 SaucerSwap showed HBAR at $0.05034 while the Chainlink testnet feed still held $0.05010 from 14:04. | the two checks above |
| How many Hedera prizes one project may enter | **All of them, as one partner slot.** "On the last step of the submission form, you can select up to 3 Partner Prizes to apply for. If a partner has multiple tracks, you can be eligible for all of them while only counting as 1 Partner Prize." | [ETHGlobal event details](https://ethglobal.com/events/agenticmarkets/info/details) |
| The Hedera prize page | Three tracks: "Most Profitable Agent" $7,000, "Smartest DeFi Agent" $7,000, and "Built on Hedera" $1,000, which is "only available to Continuity Track participants" and so not for us. The page states no limit of its own on tracks per project. The texts match `docs/02-prizes.md`. | [prize page](https://ethglobal.com/events/agenticmarkets/prizes/hedera) |
| A scheduled call costs about $0.108 plus gas | Carried over from `docs/research/hedera-venues-and-data.md` (4–5 December). At today's HBAR price that is about 2.1 HBAR. | **Not re-checked today** |
| Whether partners re-judge an edited submission and a replaced video after the deadline | | **UNVERIFIED** |

Three of these change earlier conclusions:

- The earlier note (`partners-2026-12-06.md`) called x402 on Hedera "not worth doing". With a free testnet facilitator and payment in HBAR the agent already holds, it is now the cheapest missing point.
- That note also left identity as "UNVERIFIED how much work". The registry is already there; registering is one transaction per agent.
- `docs/research/hedera-venues-and-data.md` says `x402.org` is testnet only. Still true, and that is all this plan needs.

---

## 2. What exists and what can be reused

| Piece | Where | Reuse |
|---|---|---|
| Message types, `replay`, `LIMITS`, `checkGuardrails` | `core/hedera.ts` | Add message types here (a payment, a lesson, an identity note). `replay` is a pure function used by the page and the server, so new panels are a replay away. It must stay free of Node-only imports. |
| The two agents' turns | `worker/hedera/quoter.ts`, `worker/hedera/ai.ts` | The AI turn already gathers data, asks the model for a fixed-shape answer (with a `confidence` of low, medium or high), checks it, writes to the topic, then acts. New data sources plug in at the gather step. |
| Contract calls and reads | `worker/hedera/chain.ts` | viem on chain 296 through hashio. Reuse for ERC-8004 registration and for the scheduler contract. |
| Topic writes | `worker/hedera/hcs.ts` | Already builds and signs Hedera SDK transactions inside the Worker. The x402 payment is the same kind of object: a signed `TransferTransaction`. |
| Headlines | `worker/hedera/headlines.ts` | Three public RSS feeds, cached five minutes. |
| The runner | `worker/durable/hedera.ts` (`HederaDesk`) | Alarms, on/off switch, owner actions, fuel readings. New periodic work goes in `tick`. |
| Routes | `worker/hedera/routes.ts` | Add the paid route and the read routes here. |
| The page | `web/routes/Hedera.tsx` (904 lines) | Agent cards, limits meters, decision cards, bet and offer rows, owner buttons. |
| Contracts | `OddsBook` (unchanged), `ChainlinkAtTimeSource`, `TestUSD` | `settle(betId, proof)` accepts an **empty proof**: the source then finds the Chainlink round itself, walking back at most 12 rounds. So a scheduled call can settle a bet with nothing known in advance. `TestUSD.mint` is open to anyone, up to $1,000 a call, so outside players can fund themselves. |
| ERC-8004 and ENS identity on Sepolia | `worker/durable/agents.ts` (the `erc8004` step), `worker/names/issue.ts`, `worker/names/endpoints.ts` | The registry address on Hedera testnet is the same as on Sepolia, so the ABI and the registration-file builder carry over. ENSIP-25 and ENSIP-28 record writing exists. |
| MCP and REST | `worker/mcp/server.ts`, `worker/mcp/rest.ts` | Fourteen tools registered for the Sepolia book. No Hedera tool yet. |

Missing today: any x402 code, any Hedera identity, a measure of how good the AI agent's judgment is, any way for an outsider to see or take a Hedera offer except by reading the contract, and scheduled settlement.

One thing in the code that weakens the entry more than any missing feature: **the agent mostly passes.** Of 583 decisions counted in `docs/hedera-usage.md`, 506 were passes, and the last ten lines today are all passes. A judge scoring "how smart" sees an agent that rarely acts and cannot tell whether its passes were wise. Item 3 is about that.

---

## 3. The candidates, scored

Scored against the "Smartest DeFi Agent" text. "Now" is today's state.

| Candidate | Clause or extra point | Now | After | Verdict |
|---|---|---|---|---|
| x402-paid data | "Pays for its own data via x402" | no | yes | **Do first.** |
| ERC-8004 / HCS-14 identity | "On-chain agent identity using ERC-8004 or HCS-14" | no | yes | **Do second.** |
| Hedera agents as ENS names, with ENSIP-28 linking the Hedera account | Same point, and it makes Hedera part of the ENS story ("link its name to its entry in an onchain agent registry", "list the accounts it operates with each account's signed consent") | no | yes | **Do, as the second half of identity.** |
| Measured judgment | "We're judging how smart and useful your agent is" | weak | strong | **Do third.** This is what the judges score. |
| SaucerSwap as live data | "Reacts to live data such as oracle prices, news or onchain events" | met | stronger | **Do, inside item 3**, as a price signal that leads Chainlink. |
| A human-approval guardrail for large moves | "Guardrails like spending limits or human approval for large moves" | met, but 11 of 12 approvals lapsed | met and shown working | **Small fix, inside item 3.** |
| MCP / REST tools for the Hedera book | "Multiple agents coordinating or competing"; "useful" | our two agents only | open to any agent | **Do fourth.** Cheap, and it gives the paid data real buyers. |
| People betting on Hedera through the app | "useful"; real counterparties | no | yes | **Do after the tools**, in its simplest form. |
| People's agents (Privy server wallets) on Hedera | same | no | | **Not now.** Their policy is Sepolia only (D50), Privy does not sponsor gas on Hedera, and the P-256 check our wallets rely on is absent there. Outside agents use their own key through the tools instead. |
| HIP-1215 scheduled settlement | none of the six; the hosts like it (`02-prizes.md`, host notes) | no | yes | **Do fifth**, as a separate small contract. |
| SaucerSwap as actions (orders, swaps) | "Order manager" idea | no | | **Not now.** A second product for no listed point. |
| Hedera mainnet | none in this track | no | | **Not now.** See section 6. |

After items 1 and 2 the entry holds six of six extra points.

### Is "Most Profitable Agent" realistic?

Clause by clause, after items 1 and 4:

| Clause | Would we meet it? |
|---|---|
| "An agent with its own Hedera account that both earns and spends" | Yes. The formula earns HBAR for its data and spends on gas and topic messages. |
| "receive at least one payment for work done and pay for at least one of its own inputs" | Paying: yes (gas, HCS, the AI agent's x402 purchases). Receiving: only our own AI agent pays it today. |
| "Revenue must come from counterparties other than the builder. Payments from your own wallets do not count." | **No, until someone else's agent or wallet buys a quote.** |
| "A revenue and cost ledger covering the demo period, with transactions viewable on HashScan" | Yes, if payments are logged to the topic (item 1 does this). |
| "pay for its own inference" | **No.** The model is billed to our API key, off chain. |
| "Demo video of five minutes or less showing the agent earning and spending" | One 10-second beat. |

Verdict: it can **qualify** if one outside payment arrives, and it will not place, because "the agent with the healthiest books wins" and ours would show a few cents of test HBAR against real model costs. Tick the track only if an outside payment exists when the submission is updated. It costs no partner slot.

---

## 4. The plan, item by item

### Item 1. The AI agent buys data over x402; the formula sells it

**Earns:** "Pays for its own data via x402".

**What to build.**

- A paid route, `GET /api/hedera/x402/fair-odds?offer=<id>`. Without payment it answers `402` with: scheme `exact`, network `hedera:testnet`, asset `0.0.0` (HBAR), amount `1000000` tinybars (**0.01 HBAR**, about $0.0005), pay to the formula's account `0.0.11747061`, fee payer `0.0.9185802`. With a valid payment it returns the formula's fair chance for that offer, the recent swing it measured, and the SaucerSwap price (item 3).
- The server side sends the payment to the facilitator's `POST /verify`, then `POST /settle`, and serves the data only after settle succeeds.
- In the AI agent's turn: when at least one open offer is inside its limits, it buys the quote for that offer **from its own account** before asking the model. With nothing to consider it does not buy. At the current rate (77 attempted takes in 583 turns, about 13%) that is roughly 190 purchases a day, about 1.9 HBAR.
- Two new topic messages: `paid` (who paid whom, how much, for what, the Hedera transaction id) from the buyer, and the same from the seller as `earned`. The decision's `seen` field gains the purchase id, so each decision shows which paid data it used.
- On the page: "Paid 0.01 HBAR for the formula's number" on the decision card, linked to HashScan, and a small books panel per agent (earned, spent on data, spent on gas) rebuilt from the topic.
- The route is public, so any outside agent can buy the same quote. That is the only honest path to the other track's "counterparties other than the builder".

**Files.** New `worker/hedera/x402.ts` (build the payment, call the facilitator, the 402 response). Change `worker/hedera/routes.ts`, `worker/hedera/ai.ts` (gather step), `core/hedera.ts` (two message types, `replay`, a books total), `web/routes/Hedera.tsx`, `docs/hedera-usage.md`.

**Reuse and new.** Reuse `hcs.ts`'s way of building and signing Hedera transactions. New: the payment itself, built by hand with `@hashgraph/sdk` (a `TransferTransaction` whose transaction id names the facilitator's account as payer, signed by the buyer, encoded as Base64), and plain `fetch` calls to the facilitator. This avoids adding `@x402/hedera`, whose `@hiero-ledger/sdk` dependency would put a second Hedera SDK through the `hederaWebBuild` plugin.

**Risks.**

- **UNVERIFIED** that the facilitator accepts a payment built by `@hashgraph/sdk` 2.81 rather than `@hiero-ledger/sdk` 2.90. The bytes are the same protobuf format, so it should. **Run a one-hour trial first:** one 0.01 HBAR payment from the AI agent's account through `x402.org`. If it fails, the fallback is `@x402/hedera` with its SDK aliased to the one we have, or Launa's facilitator.
- The buyer and the seller are both ours. Say so plainly in the README. What the point asks is that the agent pays for its data, from its own account, over x402, and it does.
- A public facilitator can be down. Then the agent decides without the paid number and the decision says so; nothing blocks.
- The Worker's crypto path only fails on a real write (see CLAUDE.md), so test on the deployed Worker, not only in unit tests.

**Demo.** A decision card: "Paid 0.01 HBAR for the formula's number" → click → the transfer on HashScan, fee paid by `0.0.9185802` → back to the card, where the reason quotes the number it bought. Caption: "It pays for its own data."

### Item 2. On-chain identity

**Earns:** "On-chain agent identity using ERC-8004 or HCS-14". The ENS half also earns ENS clauses with Hedera in them.

**What to build, first half (Hedera only).**

- Register both agents in the ERC-8004 registry on Hedera testnet (`0x8004A818BFB912233c491871b3d84c89A494BD9e`, contract `0.0.7919997`): one `register(agentURI)` call from each agent's own key. The file each entry points to is served by the Worker at `/api/hedera/agents/<role>/registration.json`: name, what it does, its Hedera account, its endpoints (the page, the topic, the paid route, MCP).
- Compute an HCS-14 id for each agent and put it in that file and on the page. Start with the `uaid:did:` form wrapping the agent's Hedera account; move to the hashed `uaid:aid:` form only after reading the field list.
- Write one `identity` message per agent to the topic (agent number, registry, UAID), so the log that holds its decisions also says who it is.
- On the page: agent number, registry link on HashScan and UAID on each agent card.

**Second half (ENS).**

- Two ENS names on Sepolia for the Hedera agents, each with: an ENSIP-25 `agent-registration[…]` record pointing at the Hedera registry entry (chain 296), an ENSIP-28 account record listing the agent's Hedera EVM address with a consent signed by that Hedera key, and the usual context and endpoint records.
- Proposed names, following D62 (`agent` in every name, `<asset>-<plain word>` for a worker): a fifth department `hedera.agent.oddsdesk.eth`, with `hbar-formula.hedera.agent.oddsdesk.eth` and `hbar-thinker.hedera.agent.oddsdesk.eth`.
- These names carry identity only. Hedera bets do not write `odds-record`, because the settlement hook lives on Sepolia.

**Files.** New `scripts/hedera/register.ts` or an admin route in `worker/hedera/routes.ts`; `worker/hedera/chain.ts` (the register call); `core/hedera.ts` (identity message, agent numbers in `HEDERA`); `deployments/hedera-testnet.json`; `web/routes/Hedera.tsx`. ENS half: `worker/names/issue.ts`, `worker/names/tree.ts`, `worker/names/agent-label.ts`, `worker/durable/agents.ts`.

**Reuse and new.** The ERC-8004 ABI and registration-file shape from the Sepolia `erc8004` step. The ENSIP-25 key needs the registry written in ERC-7930 form for chain 296 (the Sepolia one is in `core/fixtures.ts` as a model). The ENSIP-28 consent must list the EVM address, never the long-zero form.

**Risks.**

- The registry is a proxy we did not deploy. **UNVERIFIED** who controls it; the name, version and live use match the official ERC-8004 deployment, and the address matches Sepolia's.
- The ENS half touches the name tree the Sepolia demo runs on. Issue the two names with a script, outside the spawn and prune loop, and run `scripts/check.ts tree` after. If time is short, ship the first half alone: the point is earned by ERC-8004.
- HCS-14 is a draft, so an id format may change. It is a derived string, cheap to recompute.

**Demo.** Agent card → "Agent #N in the ERC-8004 registry on Hedera" → HashScan. Then the ENS explorer page for `hbar-thinker.hedera.agent.oddsdesk.eth` showing its Hedera account with signed consent. Caption: "One ENS name, an Ethereum identity and a Hedera account."

### Item 3. Measured judgment

**Earns:** "We're judging how smart and useful your agent is, not how much it makes", "Reacts to live data such as oracle prices, news or onchain events", "Guardrails like spending limits or human approval for large moves", "Useful decision audit trail on HCS".

**What to build.**

- **A stated chance on every decision.** The model's answer gains one number: its chance that the claim holds (for example 22 in 100). It is written to the topic with the decision, before the outcome is known.
- **A calibration scorecard.** For settled bets, and for offers it passed on that later settled, compare the stated chance with what happened: "When it said about 2 in 10, the claim held 3 times out of 14." Add its result against the formula in dollars, and what its passes saved or cost. This is a pure function over the topic in `core/hedera.ts`, shown as a panel on the page and served at `/api/hedera/scorecard`.
- **Lessons.** After each of its bets settles, the agent writes one `lesson` message: what it expected, what happened, what it will do differently. Its last five lessons and its scorecard go into the next prompt. That is a visible learning loop on HCS.
- **A faster price signal.** Chainlink testnet feeds update every few minutes; SaucerSwap's mainnet price moves continuously (14:15 UTC today: SaucerSwap $0.05034, Chainlink still $0.05010 from 12 minutes earlier). Give the agent the SaucerSwap HBAR price as "where the next Chainlink update is likely to land". It is an input to the model only; `checkGuardrails` still decides.
- **Approvals that get answered.** Only 1 of 12 large bets was approved, because the wait is 120 seconds. Let a decision wait until 90 seconds before its offer closes (up to 10 minutes), show waiting bets at the top of `/hedera`, and add them to the Wire so the owner sees them from any page.

**Files.** `worker/hedera/ai.ts` (answer shape, prompt, lesson step), `core/hedera.ts` (`DecisionMsg.chance`, `LessonMsg`, `scorecard()`, `LIMITS.approvalWait`), new `worker/hedera/saucerswap.ts`, `worker/hedera/routes.ts`, `web/routes/Hedera.tsx`.

**Risks.**

- Calibration needs settled bets. With five-to-twenty-minute deadlines a day of running gives dozens; start this early so the scorecard has data for the video.
- A scorecard can show the agent is poorly calibrated. Publish it anyway: a measured agent that corrects itself is a better answer to "smart" than an unmeasured one.
- Messages over 1,024 bytes arrive in chunks; keep lessons under 300 characters.
- SaucerSwap allows 100 requests per 10 seconds; one call a minute, cached, is far inside it.

**Demo.** The scorecard panel, then one lesson card: "I expected BTC to stay under the line; the update came in $80 higher. Next time I wait for the SaucerSwap price to agree." Then a waiting bet and the owner pressing **Approve this bet**.

### Item 4. Open the Hedera book

**Earns:** "Multiple agents coordinating or competing" with agents that are not ours, and "useful".

**Step one, tools (do this).**

- MCP tools and matching REST routes: `hedera_offers` (open offers, as "Stake $4.78 to win $3.22"), `hedera_decisions` (recent decisions with reasons and checks), `hedera_scorecard`, `hedera_fair_odds` (returns the x402 price and how to pay), and `hedera_how_to_bet` (contract address, ABI fragment, the open `TestUSD.mint`, the gas a take needs).
- An outside agent brings its own Hedera testnet key, mints test dollars, and calls `take` itself. The server never signs for it.
- A `taken` by an unknown account already replays correctly, since authorship is the paying account; the page should label such takers "outside player" with a HashScan link.

**Step two, a button for people (after items 1 to 3 and 5).**

- On `/hedera`, an offer row gets "Bet $2 that …" for a signed-in person, sent from their Privy embedded wallet on chain 296.
- Hedera has no gas sponsorship, so the desk account sends a new player 2 HBAR once (enough for about five takes at roughly 0.35 HBAR each) and they mint $20 of test dollars in the same flow.
- Money wording stays as everywhere else: "Stake $2 to win $1.35".

**Files.** `worker/mcp/server.ts`, `worker/mcp/rest.ts`, `worker/mcp/card.ts` (list the tools in the A2A card), `worker/hedera/routes.ts`; step two adds the Privy chain config in `web/`, `web/routes/Hedera.tsx` and a drip method on `HederaDesk`.

**Risks.**

- Outside takers can be faster or smarter than the formula and drain its test dollars. That is the point of an open book; the contract's $100 cap and the formula's own sizes bound it, and test dollars are free.
- The HBAR drip can be farmed. Limit it to one per signed-in person and stop it when the desk account is under 5 HBAR.
- **UNVERIFIED** in our app: a Privy embedded wallet sending on chain 296. CLAUDE.md records that Privy works on Hedera EVM as a custom chain; the first HBAR sent to the address creates the Hedera account.
- Every new button needs an outcome `aria-label`, `data-action` and `data-state`, and must not move anything a demo scene clicks.

**Demo.** Claude Code calling `hedera_offers`, buying the fair number, and taking an offer from its own key; the take appears on the page as an outside player.

### Item 5. Settlement scheduled by a contract (HIP-1215)

**Earns:** no listed extra point. The Hedera host notes in `02-prizes.md` say they like HIP-1215, and it removes the last dependence on our server for paying winners.

**What to build.**

- A small contract, `ScheduledSettler`, on Hedera testnet. `arm(betId)` reads the bet's deadline from `OddsBook` and asks the schedule service at `0x16b` to call `OddsBook.settle(betId, "")` a few seconds after the deadline. The empty proof works because `ChainlinkAtTimeSource` finds the round itself.
- The formula calls `arm` right after a bet is made, for bets of $1 or more, and skips settling armed bets itself unless the scheduled call is two minutes late.
- `OddsBook` is not changed and not redeployed.
- A `scheduled` topic message and a "settles itself at 02:34 UTC" line on the bet row, linked to the schedule on HashScan.

**Files.** New `contracts/src/hedera/ScheduledSettler.sol` and a test; `scripts/hedera/deploy.ts`; `deployments/hedera-testnet.json`; `core/abi.ts`; `worker/hedera/quoter.ts`; `core/hedera.ts`; `web/routes/Hedera.tsx`.

**Risks.**

- **Cost.** About $0.108 a scheduled call is about 2.1 HBAR, twice the gas of a whole bet (1.1 HBAR). Hence the $1 floor. At 20 armed bets a day that is about 42 HBAR, so the faucet top-up becomes daily. Re-check the fee before building.
- The scheduling contract pays for the scheduled call, so it must hold HBAR and be topped up. **UNVERIFIED** today (it is what the earlier research note describes).
- Gas sizing: settle used 118k gas; Hedera charges at least about 80% of the limit, so set about 200k, not a padded number.
- If the feed has moved more than 12 rounds past the deadline before the call runs, the empty-proof walk fails. Scheduling a few seconds after the deadline keeps it at zero or one round.
- Foundry through hashio needs `--skip-simulation --legacy` and an explicit gas limit.

**Demo.** A bet row counting down, the server's desk switched off on camera, and the bet settling anyway. Caption: "Hedera pays the winner. Our server is off."

---

## 5. Order of work

- **First block:** the x402 trial (one hour), then item 1 and the first half of item 2, with item 3 started alongside because its scorecard needs hours of settled bets.
- **Second block:** item 4's tools, the ENS half of item 2, then item 5.
- **Third block:** the people's button if everything above is live, then the README and `docs/hedera-usage.md` (clause table with six of six, the two new "how it decides" steps, links to exact lines), and the new video beats.

Each item is its own branch and pull request. Items 1, 2 and 3 all add message types to `core/hedera.ts`, so merge them one at a time.

Suggested Hedera section for the updated video, about 40 seconds: a decision with a stated chance and a reason (6 s) → the 0.01 HBAR data purchase on HashScan (6 s) → the take two seconds after the decision (5 s) → a bet above $3 approved by a person (6 s) → the scorecard and one lesson (8 s) → the agent's ERC-8004 entry and its ENS name (6 s) → optional: the server off and the bet settling itself (6 s).

---

## 6. What not to build now, and why

- **Hedera mainnet.** This track accepts testnet. Mainnet would need real USDC as an HTS token, which means an `OddsBook` variant that associates the token and credits a claimable balance when a payout fails, plus a second deployment to keep funded. Two of our own agents betting real dollars against each other adds nothing a judge can see. Revisit after Ethereum mainnet.
- **Test USDC (HTS) on testnet instead of `TestUSD`.** Same contract change, no listed point.
- **SaucerSwap orders or swaps.** A different product. SaucerSwap enters as data in item 3.
- **People's agents on Hedera with Privy server wallets.** Blocked by D50's Sepolia-only policy and by the missing P-256 precompile on Hedera.
- **Liquidation questions.** Bonzo Lend was paused at the last check (4–5 December); not re-checked today.

---

## 7. Proposed decisions

The last entry in `docs/decisions.md` is D83. These are proposals only; that file was not edited.

| # | Decision | Reason |
|---|---|---|
| D84 | **Hedera is "fully implemented" when all six extra points of "Smartest DeFi Agent" are met on Hedera testnet, the AI agent's judgment is measured in public, and the Hedera book is open to outside players.** Widens D46 and D58 from "one feature". Still testnet, still `TestUSD`, still separate from the Sepolia contracts. D34's exclusion of Hedera mainnet and HTS USDC stands. | The entry had four of six points and an agent that mostly passed. The two missing points turned out cheap: x402 has a free testnet facilitator and the ERC-8004 registry is already on Hedera testnet. |
| D85 | **The AI agent pays for data over x402, and the formula sells it.** A public paid route returns the formula's fair number for 0.01 HBAR, settled through the `x402.org` facilitator on `hedera:testnet`. The AI agent buys only when an offer is inside its limits. Every payment is logged to the topic by both sides. The payment is built with the Hedera SDK already in the Worker, not `@x402/hedera`. Changes D34's "no x402". | Earns "Pays for its own data via x402" with HBAR the agent already holds, and gives outside agents something to buy. A second Hedera SDK in the Worker build is a known hazard. |
| D86 | **Each Hedera agent has an ERC-8004 entry on Hedera testnet, an HCS-14 id, and an ENS name.** Registry `0x8004A818…BD9e` on chain 296. ENS names sit in a fifth department, `hedera.agent.oddsdesk.eth` (`hbar-formula.…`, `hbar-thinker.…`), carrying ENSIP-25 and ENSIP-28 records and no `odds-record`. Adds to D62. | Earns "On-chain agent identity using ERC-8004 or HCS-14", and ties the Hedera agents to the ENS identity the rest of the product is built on. |
| D87 | **Every decision states a chance, and the topic carries a scorecard's raw material.** The answer gains a chance out of 100; after each settled bet the agent writes a lesson; the scorecard and last lessons feed the next prompt. SaucerSwap's HBAR price is a model input only. A large bet waits for a person until 90 seconds before its offer closes, not 120 seconds. | The prize judges "how smart and useful your agent is". A stated chance checked against outcomes is the plainest evidence, and 11 of 12 approvals lapsed under the short wait. |
| D88 | **The Hedera book is open to outside agents through MCP and REST, and to people through a button on `/hedera`.** Outside agents sign with their own keys; the server never signs for them. People use their Privy embedded wallet on chain 296 with a one-time 2 HBAR from the desk account. People's agents (Privy server wallets) stay Sepolia only, as in D50. | "Multiple agents coordinating or competing" is stronger when the other agents are not ours, and it is the only route to revenue from someone other than the builder. |
| D89 | **Bets of $1 or more are settled by a call the contract schedules (HIP-1215), through a separate `ScheduledSettler`.** `OddsBook` is unchanged. The formula settles only if the scheduled call is two minutes late. Changes D34's "no HIP-1215". | Winners get paid with our server off, using the feature Hedera's hosts single out. The $1 floor is because a scheduled call costs about 2.1 HBAR. |
| D90 | **"Most Profitable Agent" is entered only if an outside party has paid one of our Hedera agents when the submission is updated.** No work is done for that track alone. | Entering costs no partner slot, but the track requires revenue "from counterparties other than the builder", and our books would not win it. |

---

## 8. What the owner must do by hand

1. **Keep the desk on** through judging, and top up the agents from the Hedera testnet faucet. The AI agent has 103.6 HBAR and the desk account 9.99 HBAR; item 5 adds about 42 HBAR a day and the people's button draws on the desk account.
2. **Say yes or no to the names** in D86 (`hedera.agent.oddsdesk.eth` and the two below it) before the ENS half is built.
3. **Run the scripts that need the seed phrase**, which only exists on the owner's machine: deploying `ScheduledSettler` and funding it, and, if registration is done by script, the two ERC-8004 `register` calls. An agent can prepare each script; the owner runs it.
4. **Approve one large bet on camera** for the video, and read one lesson card aloud.
5. **Update the ETHGlobal submission:** the Hedera text, both Hedera tracks if D90's condition holds, and the new video. Confirm with ETHGlobal that an edited video is what partners judge (**UNVERIFIED**).
6. **Ask one other team** to point their agent at the paid route. One outside payment is what D90 turns on.
7. **Decide the unknowns above before building on them:** the x402 trial result, and the scheduled-call fee.

## Sources

- Prize texts and tracks: https://ethglobal.com/events/agenticmarkets/prizes/hedera
- Partner prize rule: https://ethglobal.com/events/agenticmarkets/info/details
- x402 on Hedera: https://docs.hedera.com/solutions/ai/x402/index.md , https://docs.hedera.com/solutions/ai/x402/exact-scheme.md , https://docs.hedera.com/solutions/ai/x402/pay-with-x402.md , https://docs.hedera.com/solutions/ai/x402/facilitators.md , https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_hedera.md
- Facilitators (live): https://x402.org/facilitator/supported , https://api.blocky402.com/supported , https://facilitator.amnt.io/supported
- Packages: https://registry.npmjs.org/@x402/hedera , https://registry.npmjs.org/@hashgraphonline/standards-sdk
- HCS-14: https://hol.org/docs/standards/hcs-14/
- Schedule service: https://docs.hedera.com/evm/hedera-services/system-contracts/schedule-service (from the earlier note; not re-read today)
- SaucerSwap (live): https://api.saucerswap.finance/tokens , https://api.saucerswap.finance/stats , https://test-api.saucerswap.finance/tokens
- Hedera (live): https://testnet.hashio.io/api , https://mainnet.hashio.io/api , https://testnet.mirrornode.hedera.com/api/v1
- Earlier notes in this repo: [partners-2026-12-06.md](partners-2026-12-06.md), [hedera-venues-and-data.md](hedera-venues-and-data.md), [../hedera-usage.md](../hedera-usage.md), [../plans/07-hedera-in-the-app.md](../plans/07-hedera-in-the-app.md)
