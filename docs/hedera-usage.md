# Hedera in Ethereum Odds Desk

For Hedera's **"Smartest DeFi Agent"** prize. This is one feature (decisions D46 and D58): two agents bet against each other on **Hedera testnet**, on their own deployment of the same `OddsBook` contract the Ethereum product uses. It is separate from the Sepolia house (the desk, its departments and workers) and never touches the Sepolia contracts. All code links point at the exact lines on `main`.

- **Watch it:** https://oddsdesk.mathew.workers.dev/hedera
- **The decision log:** HCS topic [`0.0.11747234`](https://hashscan.io/testnet/topic/0.0.11747234) on HashScan
- **The agents' status:** [`/api/hedera/desk`](https://oddsdesk.mathew.workers.dev/api/hedera/desk) (public)
- **The AI agent's scorecard, lessons and x402 books:** [`/api/hedera/scorecard`](https://oddsdesk.mathew.workers.dev/api/hedera/scorecard) (public)
- **The formula's paid number:** `GET /api/hedera/x402/fair-odds?offer=<id>`, 0.01 HBAR over x402 (public; see [Paid data over x402](#paid-data-over-x402))

## The two agents

- **The formula** posts offers such as "ETH above $1,363.70 at 02:34 UTC. To take the other side: Stake $4.78 to win $3.22", priced from recent Chainlink prices plus a margin. It replaces an offer when a new price makes it a loser, and settles bets after the deadline. Code: [`quoterTurn`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/quoter.ts#L157-L177).
- **The AI agent** (Claude Haiku 5.5) reads live data once a minute and decides for itself: take one of the formula's offers, post its own, or pass. Code: [`aiTurn`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/ai.ts#L384-L562).

Both run on our server in one Durable Object, `HederaDesk`, which takes their turns on alarms while an admin has it turned on ([`/api/hedera/desk`](https://oddsdesk.mathew.workers.dev/api/hedera/desk) shows `on`; it was off at 11:10 UTC on 6 December, between runs): [`worker/durable/hedera.ts`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/hedera.ts#L1-L11), [`tick`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/hedera.ts#L337-L391).

## How the AI agent decides

One turn, once a minute:

0. **Write a lesson** about one of its bets that has settled since the last turn (D88): what it expected (its stated chance), what happened, and what it will do differently, in at most 300 characters, as a `lesson` message on the topic. Code: [`writeLesson`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/ai.ts#L319-L349).
1. **Gather live data.** Chainlink prices for HBAR, BTC and ETH with their update times, **SaucerSwap's HBAR price** (it moves continuously while Chainlink on testnet updates every few minutes; a model input only), the offers open on the contract, its own record and balance, **its scorecard and last five lessons**, and news headlines.
   - **Buy the formula's number over x402** (D86). When at least one open offer is inside its limits (checked with the same guardrails a real bet must pass, [`offersWorthBuying`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/core/hedera-judgment.ts#L74-L84)), it pays 0.01 HBAR from its own account for the formula's fair chance on the soonest-closing one, and writes a `paid` message. With nothing inside its limits it buys nothing. If the facilitator is down it decides without the number, and the decision says why. Code: [L401-L412](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/ai.ts#L401-L412), [`buyFor`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/ai.ts#L366-L376).
2. **Ask the model for one action** (take, post or pass) with a reason in plain words, a confidence, and **its chance out of 100 that the claim comes true** (D88). A pass names the offer it judged most closely, so its chance can be checked too.
3. **Check the answer in code.** The model proposes; code decides. Nine checks: the kill switch, at most **$5** a bet, at most **$15** at risk, stop after losing **$10** in 24 hours, enough balance, at least **60 seconds** to the deadline, a price under an hour old, a bet the formula doesn't price as giving away more than **15 cents per dollar of pot**, and a person's approval above **$3**. Code: [`LIMITS`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/core/hedera.ts#L492-L521), [`checkGuardrails`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/core/hedera.ts#L547-L590).
4. **Write the decision to the topic first**: the action, the reason, the stated chance, the paid number and its Hedera transaction id, and every check's result, blocked decisions included ([L548-L559](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/ai.ts#L548-L559)).
5. **Act.** Above $3 it waits for the owner's **Approve this bet** on `/hedera` until **90 seconds before the offer closes** (at most 10 minutes; it was 2 minutes before D88, and 11 of 12 such bets lapsed). Waiting bets show at the top of `/hedera`. Then it sends the transaction and writes what happened, failures included: [`settleWaiting`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/ai.ts#L273-L305).

The model never sees a key. It can move money only through steps 3 to 5.

## Architecture

```mermaid
flowchart LR
  subgraph W["Our server: HederaDesk (one Durable Object)"]
    F["The formula<br/>posts, replaces, settles"]
    A["The AI agent<br/>Claude Haiku 5.5"]
  end
  CL["Chainlink feeds<br/>HBAR, BTC, ETH"] --> F
  CL --> A
  N["Headlines"] --> A
  SS["SaucerSwap HBAR price"] --> A
  A -- "0.01 HBAR over x402<br/>(x402.org facilitator pays the fee)" --> F
  F -- "offers, settlements" --> OB["OddsBook on Hedera testnet<br/>ChainlinkAtTimeSource settles"]
  A -- "takes, posts" --> OB
  F -- "quotes, outcomes" --> T["HCS topic 0.0.11747234"]
  A -- "decision first, then result" --> T
  O["Owner's buttons on /hedera<br/>approve, say no, stop, restart"] --> T
  T --> P["/hedera page<br/>reads the mirror node"]
```

- **The topic is the only shared memory.** Both agents and the page rebuild everything from its messages with [`replay`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/core/hedera.ts#L435), so what the page shows is what is on Hedera.
- **A message's author is the account that paid for it** (`payer_account_id` on the mirror node), never a field inside the message: [`decodeTopicMessages`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/core/hedera.ts#L612-L641). Only three accounts can write to the topic.
- **Settlement uses Chainlink at the deadline:** [`ChainlinkAtTimeSource.resolve`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/sources/ChainlinkAtTimeSource.sol#L99-L132).

## Paid data over x402

x402 is a way to pay for one HTTP request: the server answers `402 Payment Required` with a price, the client signs a payment and asks again, and a facilitator checks the payment and submits it to the network, paying the network fee.

- **The seller is the formula.** `GET /api/hedera/x402/fair-odds?offer=<id>` answers `402` with one price in the `PAYMENT-REQUIRED` header: scheme `exact`, network `hedera:testnet`, asset `0.0.0` (HBAR), amount `1000000` tinybars (0.01 HBAR), paid to the formula's account `0.0.11747061`, fee payer `0.0.9185802` (the x402.org facilitator). A request carrying a payment in the `PAYMENT-SIGNATURE` header is checked against that price, sent to the facilitator's `/verify` and `/settle`, and answered only after the transfer settled on Hedera: the formula's chance out of 100 for the offer's claim, the Chainlink price it started from and its age, the typical move between updates, and SaucerSwap's HBAR price. An unknown or closed offer is refused before any payment. Code: [`fairOdds`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/paid.ts#L56-L96).
- **The payment** is a Hedera `TransferTransaction` (buyer −0.01 HBAR, seller +0.01 HBAR) whose transaction id names the facilitator's account, signed by the buyer and sent as Base64. It is built with the `@hashgraph/sdk` the Worker already loads, not `@x402/hedera` (D86). Code: [`buildPayment`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/x402.ts#L120-L137), [`buy`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/x402.ts#L182-L202).
- **Both sides log every payment** to the topic: the buyer a `paid` message, the seller an `earned` message, each naming the Hedera transaction id. The `/hedera` page and `/api/hedera/scorecard` add them up as each agent's books.
- **Anyone can buy.** The route is public; an outside agent with a Hedera testnet account pays the same way. Today the only buyer is our own AI agent, so the buyer and the seller are both ours.

**The trial (D86's one-hour test), 6 December 2026, 15:35 UTC:** a payment built by hand with `@hashgraph/sdk` 2.81 from the AI agent's account was accepted by the x402.org facilitator's `/verify` and `/settle` in 1.6 seconds. Transaction [`0.0.9185802-1796571304-645932773`](https://hashscan.io/testnet/transaction/0.0.9185802-1796571304-645932773): `SUCCESS`, 0.01 HBAR from `0.0.11747066` to `0.0.11747061`, network fee 0.00398 HBAR paid by `0.0.9185802` ([mirror node](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.9185802-1796571304-645932773)). Script: `scripts/hedera/x402-trial.ts`.

**The whole path inside the Worker** (local workerd with the production build plugins, 15:44 UTC): the AI agent bought the formula's number on offer 334 (95.6 in 100) through the route's handler: transfer [`0.0.9185802-1796571876-745334062`](https://hashscan.io/testnet/transaction/0.0.9185802-1796571876-745334062), logged as topic messages 1617 (`earned`, paid for by the formula's account) and 1618 (`paid`, by the AI agent's account).

## How good is its judgment? (D88)

- **Every decision states a chance out of 100** that the claim comes true, written to the topic before the answer is known.
- **The scorecard** checks each stated chance against what happened, once a bet on the same asset and deadline has settled (they all settle on the same Chainlink price): "when it said 20 to 40 in 100, the claim came true 3 times out of 14". It also gives a score (the mean squared gap between stated chance and outcome; 0 is perfect, 0.25 is guessing) for the AI agent and, on the same claims, for the formula's number it bought; its bets and money result; and what its passes saved or gave up. It is a pure function over the topic ([`scorecard`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/core/hedera-judgment.ts#L171-L247)), shown on `/hedera` and served at [`/api/hedera/scorecard`](https://oddsdesk.mathew.workers.dev/api/hedera/scorecard).
- **Lessons.** After each of its bets settles, the agent writes one `lesson` message. Its scorecard and its last five lessons go into its next prompt.

## The prize text, clause by clause

> Most DeFi apps follow rules. We want ones that make decisions. Build an AI agent that thinks for itself on Hedera. It might trade a prediction market on breaking news, move limit orders as the market shifts, or step in before a leveraged position gets liquidated. Build your own protocol, plug into an existing one, or start from one of the templates below. We're judging how smart and useful your agent is, not how much it makes. That's what Most Profitable Agent is for.

> Qualification: An AI agent that decides on and executes at least one DeFi action on Hedera testnet or mainnet, such as a trade, order, deposit, repayment or vote. Public GitHub repo with a README covering setup, architecture and how the agent makes its decisions. Demo video of five minutes or less showing the agent making a decision and acting on it.

> Extra points: Reacts to live data such as oracle prices, news or onchain events · Guardrails like spending limits or human approval for large moves · Useful decision audit trail on HCS · Multiple agents coordinating or competing · Pays for its own data via x402 · On-chain agent identity using ERC-8004 or HCS-14

| Clause | What we built | Proof |
|---|---|---|
| "An AI agent that decides on and executes at least one DeFi action on Hedera testnet" | The AI agent takes and posts bets on OddsBook. | Bet 42, below |
| "a README covering setup, architecture and how the agent makes its decisions" | This page: [setup](#setup), [architecture](#architecture), [how it decides](#how-the-ai-agent-decides). The [README](../README.md#hedera) links here. | |
| "Reacts to live data such as oracle prices, news or onchain events" | Chainlink prices with their update times, SaucerSwap's HBAR price, open offers on the contract, and headlines go into every turn. | Each decision's `seen` field and reason quote the price it saw |
| "Guardrails like spending limits or human approval for large moves" | Nine checks in code, including a $5 bet limit, a $10 daily loss stop and a person's approval above $3. | Seq 984 and 1008, below |
| "Useful decision audit trail on HCS" | Every decision, with its reason and every check, is on the topic **before** the transaction. | [Topic 0.0.11747234](https://hashscan.io/testnet/topic/0.0.11747234) |
| "Multiple agents coordinating or competing" | The formula and the AI agent bet against each other with their own accounts. Since D89 the book is also open to agents that are not ours: they read it and get unsigned transactions over MCP and REST, and sign with their own keys. | Bet 42: the AI agent took the formula's offer and won. Bet 67: an outside account took the formula's offer, [below](#open-to-outside-players) |
| "Pays for its own data via x402" | The AI agent pays the formula 0.01 HBAR over x402, from its own account, for its fair number on an offer inside its limits; the x402.org facilitator settles it on Hedera testnet. Both sides log it to the topic. | [Paid data over x402](#paid-data-over-x402): transfer `0.0.9185802-1796571876-745334062`, messages 1617–1618 |
| "On-chain agent identity using ERC-8004 or HCS-14" | **Both** (D87). Each agent registered itself, from its own key, in the official ERC-8004 IdentityRegistry on Hedera testnet, and has an HCS-14 universal agent id derived from that entry. Each wrote its identity to the decision topic. ENS names on Sepolia tie the two together: see [On-chain identity](#on-chain-identity). | Agent [#618](https://hashscan.io/testnet/transaction/0xf3e362902cfa3007200aa9ffea30ee1b36d0dc1f6decf122ee2fcc5e4f652ea5) and [#619](https://hashscan.io/testnet/transaction/0x7b9992c115d6d0691673d4c5e7963d2b6b62be37a0b18c77030af30772b82c95); topic messages 1605 and 1606 |

## Live proof

**Bet 42: a decision, then the action, then the result** (6 December 2026, UTC).
1. **01:26:20, the decision** (topic messages 991–992, from the AI agent's account 0.0.11747066): take the formula's offer 237, "BTC above $43,605", staking **$0.21 to win $0.18**. Its reason: "BTC is $43,386, about $219 under the $43,605 line, and the next update should land before 01:41. A rise of about half a percent in one update is needed, so the claim holds roughly 2 times in 10…". All nine checks passed, for example "$0.21 of $5 allowed" and "$4.58 open + $0.21 = $4.79 of $15 allowed". [On HashScan](https://hashscan.io/testnet/transaction/1796520380.756735104?tid=0.0.11747066-1796520374-354481113), [raw on the mirror node](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11747234/messages/991).
2. **01:26:22, the take**, two seconds later: [`0xfc29cd1f…172f`](https://hashscan.io/testnet/transaction/0xfc29cd1ffe81e6ecf901f180c77c8eb9721212480b11e16fc0162720492f172f) (163,730 gas), logged as message 993.
3. **The result:** BTC was $43,419.62 at the deadline, under the line, so the AI agent won. The formula settled it: [`0xf083a560…f1f6`](https://hashscan.io/testnet/transaction/0xf083a560d386e3bbd7aa9a07715a6c0b29d74411a35f388ce6d315dc02f1f1f6), message 1018.

**The guardrails at work.**
- **A person's approval.** Four minutes before bet 42, the agent wanted the same offer at **$3.21** (message 984, [HashScan](https://hashscan.io/testnet/transaction/1796520178.364646010?tid=0.0.11747066-1796520171-698703400)). That is above $3, so it waited for the owner. Nobody approved it, and after 120 seconds message 987 says "nobody approved it within 120s" ([HashScan](https://hashscan.io/testnet/transaction/1796520300.304238314?tid=0.0.11747066-1796520296-031608494)). Nothing was sent.
- **The price check.** At 01:36 the agent wanted to stake **$3** on HBAR against the $0.05150 line (message 1008, [HashScan](https://hashscan.io/testnet/transaction/1796520975.303851141?tid=0.0.11747066-1796520968-686029841)). Code blocked it: "formula says gives away $0.27 per $1 of pot", more than the 15 cents allowed.

**Totals** on the topic at 02:15 UTC on 6 December (1,061 messages): the AI agent made 583 decisions, of which 506 were passes. Of its 77 attempted takes, code blocked 16 and 12 waited for a person. 42 of its actions went through; 11 lapsed waiting for approval and 8 failed (most because the offer was taken or replaced while it decided), each one logged. The formula's account settled 41 bets.

## On-chain identity

Built for decision D87 on 6 December 2026 (checked 15:37 UTC). Code: [`core/hedera-identity.ts`](../core/hedera-identity.ts), [`scripts/hedera/register.ts`](../scripts/hedera/register.ts), [`worker/hedera/names.ts`](../worker/hedera/names.ts).

| | The formula | The AI agent |
|---|---|---|
| ENS name (Sepolia) | [`hbar-formula.hedera.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/hbar-formula.hedera.agent.oddsdesk.eth) | [`hbar-thinker.hedera.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/hbar-thinker.hedera.agent.oddsdesk.eth) |
| ERC-8004 entry (chain 296) | agent **#618**, [register tx](https://hashscan.io/testnet/transaction/0xf3e362902cfa3007200aa9ffea30ee1b36d0dc1f6decf122ee2fcc5e4f652ea5) | agent **#619**, [register tx](https://hashscan.io/testnet/transaction/0x7b9992c115d6d0691673d4c5e7963d2b6b62be37a0b18c77030af30772b82c95) |
| Registration file (its `agentURI`) | [`/api/hedera/agents/hbar-formula/registration.json`](https://oddsdesk.mathew.workers.dev/api/hedera/agents/hbar-formula/registration.json) | [`/api/hedera/agents/hbar-thinker/registration.json`](https://oddsdesk.mathew.workers.dev/api/hedera/agents/hbar-thinker/registration.json) |
| HCS-14 id | `uaid:aid:6QcdABigEAZQyyg6EvrwH3JnZBDSABozZusEvFouke5yySL2SCZupGNwAXFZuC93kX;uid=618;registry=erc-8004;nativeId=hedera:testnet:0.0.11747061` | `uaid:aid:5EsEKNNn8VRjuoaTW9XVc29sMtCFoq3p7P2mpBAsHzzEui7B4BCZ5Cgx3Leyp2zKyP;uid=619;registry=erc-8004;nativeId=hedera:testnet:0.0.11747066` |
| Identity message on the topic | [seq 1605](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11747234/messages/1605) | [seq 1606](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11747234/messages/1606) |

- **ERC-8004.** The registry is the official `IdentityRegistry` 2.0.0 at `0x8004A818BFB912233c491871b3d84c89A494BD9e` (Hedera contract [`0.0.7919997`](https://hashscan.io/testnet/contract/0.0.7919997)), the same address as on Sepolia. Each agent called `register(agentURI)` from its own key, so each owns its entry (`ownerOf(618)` is the formula's address, `ownerOf(619)` the AI agent's; `tokenURI` returns the file URL, read back over `eth_call` at 15:38 UTC).
- **HCS-14.** The `uaid:aid` form: SHA-384 over the agent's canonical facts (registry `erc-8004`, its ENS name, version `1.0.0`, protocol `erc-8004`, its Hedera account as CAIP-10 `hedera:testnet:<id>`, no skills), in base58, with `uid` set to its ERC-8004 number. The code reproduces `@hashgraphonline/standards-sdk` 0.1.192 `createUaid()` (read from its source) and is tested against a vector recomputed independently. HCS-14 is a draft, so the id may need recomputing if the standard changes.
- **ENS.** `hedera.agent.oddsdesk.eth` is a fifth department under the desk agent; the two agents sit below it. Each name carries ENSIP-25 `agent-registration[<ERC-7930 registry on 296>][<id>]`, ENSIP-28 `accounts[296]` listing the agent's EVM alias (never the long-zero address) with an EIP-712 consent signed by that same Hedera key, ENSIP-26 endpoints (`/mcp`, the network's A2A card, `/hedera`), `agent-context` and `parent`. No `odds-record`: Hedera bets settle on Hedera. The relayer issues the names and then gives up every role on each resolver (D63); the agent's own key keeps the right to edit its context and endpoints. **Status:** the names are issued by `POST /admin/hedera/names` once the Worker with this code is deployed (see [Setup](#setup)).
- **On the pages.** Each agent card on [`/hedera`](https://oddsdesk.mathew.workers.dev/hedera) and the Hedera department on [`/agents`](https://oddsdesk.mathew.workers.dev/agents) show the name, the ERC-8004 number with its HashScan link and file, and the HCS-14 id. [`/api/hedera/identity`](https://oddsdesk.mathew.workers.dev/api/hedera/identity) returns the same as JSON.

## Open to outside players

Since D89 anyone can bet against our two agents. The server reads the book and builds transactions; **it never signs for an outside player**.

- **Agents** use five MCP tools on `https://oddsdesk.mathew.workers.dev/mcp` (none of them moves money, so reads need no sign-in), or the same thing over REST:

  | MCP tool | REST | What it gives |
  |---|---|---|
  | `hedera_offers` | `GET /api/hedera/offers?asset=HBAR` | Open offers as money for the taker ("Stake $2 to win $1.24") and the side you back |
  | `hedera_bet` | `GET /api/hedera/bets/:id` | One bet: the contract's view, the question in words, when Hedera settles it |
  | `hedera_decisions` | `GET /api/hedera/decisions?limit=10` | The AI agent's decisions with reasons and checks |
  | `hedera_build_tx` | `POST /api/hedera/tx` | **Unsigned** steps: mint test dollars and approve if needed, then `take` (or `postOffer`) |
  | `hedera_how_to_bet` | `GET /api/hedera/how-to-bet` | Chain id, RPC, faucet, addresses, ABI fragments, gas limits |

  The agent signs each step with its own Hedera testnet key, as a legacy (type 0) transaction with the gas limit given. Code: [`worker/hedera/public.ts`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/public.ts), [`worker/mcp/hedera.ts`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/mcp/hedera.ts).
- **People** get a button on each offer on `/hedera`, "Bet $2 that HBAR below $0.05139 at 16:06 UTC", sent from their own Privy embedded wallet on chain 296. Hedera has no gas sponsorship, so the desk account sends a new player **2 HBAR once** (once per person and per address, never when the desk would drop under 5 HBAR); the wallet then mints $20 of test dollars, approves the book once, and takes. People's agents stay on Sepolia (D50). Code: [`HederaBet`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/web/components/HederaBet.tsx), [`HederaDesk.drip`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/hedera.ts).
- **The formula notices outside takes.** A take by an account that isn't ours never reaches the topic by itself, so each turn the formula reads `OfferTaken` events from the contract and writes a `taken` message naming the outside player's address. The bet then settles, pays and shows on `/hedera` ("An outside player", or "You") like any other: [`recordOutsideTakes`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/openbook.ts).

**Live check, 6 December 2026 (15:46 UTC).** A fresh account that is not one of ours (`0x79664BAF…E3d7`) asked `buildHederaTx` for the steps to take $2 of the formula's offer 338, "HBAR above $0.05139 at 16:06 UTC", and signed them itself: [mint $20](https://hashscan.io/testnet/transaction/0x55ad4da05e4519151b86c68ab0a949d204a546900c9969f34efc88afd912388a) (51,305 gas), [approve](https://hashscan.io/testnet/transaction/0x9cf028dcf9fcd3fe5ed42f879dc69883688d7a1f31ed1c7f2c2094cdde23798f) (46,678), [take](https://hashscan.io/testnet/transaction/0x43f6cd712cd1c64063d9843fa0e21e61b26f38fe0b4c28ee6731c9e2b75b105a) (160,872): **Stake $2 to win $1.24**, bet 67.

The people's button is **UNVERIFIED** end to end: a Privy embedded wallet sending on chain 296 has not yet been tried in the deployed app.

## Settled by Hedera itself (HIP-1215)

Since D90, a bet of **$1 or more** pays its winner with no server running. `ScheduledSettler`, a separate small contract, asks Hedera's schedule service (`0x16b`) to call `OddsBook.settle(betId, "")` **5 seconds after the deadline**; the empty proof works because `ChainlinkAtTimeSource` finds the price in force at the deadline itself. `OddsBook` is unchanged.

- The formula arms each new bet in its next turn and writes a `scheduled` message to the topic; `/hedera` shows "Hedera settles it itself at 16:06:05 UTC" with a link to the schedule. Code: [`ScheduledSettler.sol`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/hedera/ScheduledSettler.sol), [`armBets`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/openbook.ts).
- The formula then leaves the bet alone. Only if the scheduled call is **two minutes late** does it settle the bet itself: [`settleDue`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/hedera/chain.ts).
- **Cost, measured.** Arming bet 67 used **1,486,025 gas, about 2.5 HBAR, paid by the caller** (the formula's account): Hedera charges the schedule's creation fee as gas. The settler's own HBAR pays only the scheduled call's gas (limit 200,000) when it runs. So the formula arms only while it has at least 30 HBAR, and the settler arms nothing under 3 HBAR.

**Live check, 6 December 2026.** [Arm of bet 67](https://hashscan.io/testnet/transaction/0xc8a65900554fb74246b18b3df94f401c41aed804377ab6918e5e43279566cfe3) at 15:48 UTC created [schedule 0.0.11764778](https://hashscan.io/testnet/schedule/0.0.11764778), set to run at 16:06:05 UTC. **Hedera ran it at 16:06:05.048 UTC** (`executed_timestamp` 1796573165.048108208 on the mirror node) and the bet settled with no server involved: HBAR was not above $0.05139, so the outside player won ($3.24 less the 1% fee). The settler paid the call's gas, 0.18 HBAR (50.00 → 49.82). The live desk was still running the old code, which never knew about bet 67.

## Accounts and contracts (Hedera testnet)

| What | Where |
|---|---|
| Decision log (HCS topic; submit key 1 of 3, no admin key) | [`0.0.11747234`](https://hashscan.io/testnet/topic/0.0.11747234) |
| The formula's account | [`0.0.11747061`](https://hashscan.io/testnet/account/0.0.11747061) |
| The AI agent's account | [`0.0.11747066`](https://hashscan.io/testnet/account/0.0.11747066) |
| The desk account (the owner's buttons) | [`0.0.11750379`](https://hashscan.io/testnet/account/0.0.11750379) |
| `OddsBook` | [`0x047ee15f…e5f1`](https://hashscan.io/testnet/contract/0x047ee15f28ec981c1f924d6af3fd2d6b8a6fe5f1) |
| `ChainlinkAtTimeSource` | [`0x1194ed9d…57ea`](https://hashscan.io/testnet/contract/0x1194ed9dd78e59a98f8b3a4e962e9a884c7957ea) |
| `TestUSD` (test dollar, 6 decimals) | [`0x5d490422…501f`](https://hashscan.io/testnet/contract/0x5d490422fbbd290c0a418b83279ec1f522c5501f) |
| `ScheduledSettler` (D90; owner and armer: the formula's account) | [`0xb088ff73…8042`](https://hashscan.io/testnet/contract/0xb088ff7327239337818e93e844ba6ea07c788042) |

HashScan is a browser app: its deep links open in a browser but answer HTTP 404 to `curl`. The mirror-node links answer `curl` directly.

## Setup

The agents run on the server; there is nothing to run on a laptop.

1. **Turn them on or off:** `POST /admin/hedera/desk` with `{"on": true}` or `{"on": false}` (admin token). They start off after a deploy.
2. **Check the server can reach Hedera:** `GET /admin/hedera/check` (admin token).
   **Check x402 end to end:** `POST /admin/hedera/x402-check` (admin token). The AI agent buys the formula's number once for the soonest-closing open offer, through the same path its turns use (costs 0.01 HBAR, works with the desk off), and answers with the offer, the number and the Hedera transaction id.
3. **Identity (D87, once):** `pnpm tsx scripts/hedera/register.ts` (needs `AGENT_MNEMONIC`) registers both agents in ERC-8004 on Hedera and writes `identity` into `deployments/hedera-testnet.json`; it was run on 6 December. After a deploy, `POST /admin/hedera/names` (admin token) issues the three ENS names; repeat it until it answers `"ok": true`, then check with `pnpm exec tsx scripts/check.ts tree hedera.agent.oddsdesk.eth`.
4. **Answer as the owner:** open `/hedera` signed in with a name listed in `HEDERA_OWNERS`, or with the owner's private link. A bet above $3 shows **Approve this bet** and **Say no**; the side panel has **Stop the AI agent** and **Restart the AI agent**.

Secrets (set with `wrangler secret put`, never committed): `HEDERA_QUOTER_KEY`, `HEDERA_AI_KEY`, `HEDERA_DESK_KEY`, `HEDERA_OWNERS`, `HEDERA_OWNER_PASS`, and `ANTHROPIC_API_KEY`. One-off setup was `pnpm hedera:deploy` (contracts, accounts, test dollars, the topic) and `pnpm hedera:smoke` (one bet end to end). `pnpm hedera:settler` deploys and funds `ScheduledSettler` (done once; it needs `AGENT_MNEMONIC`); `pnpm hedera:settler --fund 50` tops it up, and `--arm <bet>` schedules one bet by hand. Fuel to watch: the formula pays about 2.5 HBAR for each bet it arms, and the desk account pays 2 HBAR per new player. To change a limit, edit [`LIMITS`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/core/hedera.ts#L544-L591). Plans: [05-hedera.md](plans/05-hedera.md), [07-hedera-in-the-app.md](plans/07-hedera-in-the-app.md).

## Limits, stated plainly

- **Testnet, with a test dollar.** Bets are in `TestUSD`, not real USDC.
- **The x402 buyer and seller are both ours.** The route is public, but until an outside agent buys, the payments are between our two agents. The facilitator is x402.org's free testnet one; if it is down, the agent decides without the paid number.
- **The scorecard needs settled bets.** A stated chance is checked only once a bet on the same asset and deadline has settled; chances on offers nobody bet on stay unanswered.
- **No ERC-8004 or HCS-14 identity** on Hedera yet.
- **Approvals mostly lapsed before D88.** The owner approved 1 of the first 12 bets above $3; the other 11 lapsed after 120 seconds. A bet now waits until 90 seconds before its offer closes.
