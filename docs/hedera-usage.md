# Hedera in Ethereum Odds Desk

For Hedera's **"Smartest DeFi Agent"** prize. This is one feature (decisions D46 and D58): two agents bet against each other on **Hedera testnet**, on the same `OddsBook` contract the Ethereum product uses. All code links point at commit [`351338a`](https://github.com/TaraxioT/ethereum-odds-network/tree/351338a2d9b27946026792d0999c6c34f5000d12).

- **Watch it:** https://odds-network.mathew.workers.dev/hedera
- **The decision log:** HCS topic [`0.0.11747234`](https://hashscan.io/testnet/topic/0.0.11747234) on HashScan
- **The agents' status:** [`/api/hedera/desk`](https://odds-network.mathew.workers.dev/api/hedera/desk) (public)

## The two agents

- **The formula** posts offers such as "ETH above $1,363.70 at 02:34 UTC. To take the other side: Stake $4.78 to win $3.22", priced from recent Chainlink prices plus a margin. It replaces an offer when a new price makes it a loser, and settles bets after the deadline. Code: [`quoterTurn`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/hedera/quoter.ts#L161-L177).
- **The AI agent** (Claude Haiku 5.5) reads live data once a minute and decides for itself: take one of the formula's offers, post its own, or pass. Code: [`aiTurn`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/hedera/ai.ts#L286-L422).

Both run on our server in one Durable Object, `HederaDesk`, which takes their turns on alarms around the clock: [`worker/durable/hedera.ts`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/hedera.ts#L1-L11), [`tick`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/hedera.ts#L278-L330).

## How the AI agent decides

One turn, once a minute:

1. **Gather live data.** Chainlink prices for HBAR, BTC and ETH with their update times, the offers open on the contract, its own record and balance, and news headlines.
2. **Ask the model for one action** (take, post or pass) with a reason in plain words and a confidence, in a fixed shape.
3. **Check the answer in code.** The model proposes; code decides. Nine checks: the kill switch, at most **$5** a bet, at most **$15** at risk, stop after losing **$10** in 24 hours, enough balance, at least **60 seconds** to the deadline, a price under an hour old, a bet the formula doesn't price as giving away more than **15 cents per dollar of pot**, and a person's approval above **$3**. Code: [`LIMITS`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/core/hedera.ts#L410-L432), [`checkGuardrails`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/core/hedera.ts#L454-L501).
4. **Write the decision to the topic first**: the action, the reason and every check's result, blocked decisions included ([L410-L421](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/hedera/ai.ts#L410-L421)).
5. **Act.** Above $3 it waits up to 2 minutes for the owner's **Approve this bet** on `/hedera`. Then it sends the transaction and writes what happened, failures included: [`settleWaiting`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/hedera/ai.ts#L245-L282).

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
  F -- "offers, settlements" --> OB["OddsBook on Hedera testnet<br/>ChainlinkAtTimeSource settles"]
  A -- "takes, posts" --> OB
  F -- "quotes, outcomes" --> T["HCS topic 0.0.11747234"]
  A -- "decision first, then result" --> T
  O["Owner's buttons on /hedera<br/>approve, say no, stop, restart"] --> T
  T --> P["/hedera page<br/>reads the mirror node"]
```

- **The topic is the only shared memory.** Both agents and the page rebuild everything from its messages with [`replay`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/core/hedera.ts#L358-L372), so what the page shows is what is on Hedera.
- **A message's author is the account that paid for it** (`payer_account_id` on the mirror node), never a field inside the message: [`decodeTopicMessages`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/core/hedera.ts#L518-L552). Only three accounts can write to the topic.
- **Settlement uses Chainlink at the deadline:** [`ChainlinkAtTimeSource.resolve`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/contracts/src/sources/ChainlinkAtTimeSource.sol#L99-L132).

## The prize text, clause by clause

> Most DeFi apps follow rules. We want ones that make decisions. Build an AI agent that thinks for itself on Hedera. It might trade a prediction market on breaking news, move limit orders as the market shifts, or step in before a leveraged position gets liquidated. Build your own protocol, plug into an existing one, or start from one of the templates below. We're judging how smart and useful your agent is, not how much it makes. That's what Most Profitable Agent is for.

> Qualification: An AI agent that decides on and executes at least one DeFi action on Hedera testnet or mainnet, such as a trade, order, deposit, repayment or vote. Public GitHub repo with a README covering setup, architecture and how the agent makes its decisions. Demo video of five minutes or less showing the agent making a decision and acting on it.

> Extra points: Reacts to live data such as oracle prices, news or onchain events · Guardrails like spending limits or human approval for large moves · Useful decision audit trail on HCS · Multiple agents coordinating or competing · Pays for its own data via x402 · On-chain agent identity using ERC-8004 or HCS-14

| Clause | What we built | Proof |
|---|---|---|
| "An AI agent that decides on and executes at least one DeFi action on Hedera testnet" | The AI agent takes and posts bets on OddsBook. | Bet 42, below |
| "a README covering setup, architecture and how the agent makes its decisions" | This page: [setup](#setup), [architecture](#architecture), [how it decides](#how-the-ai-agent-decides). The [README](../README.md#hedera) links here. | |
| "Reacts to live data such as oracle prices, news or onchain events" | Chainlink prices with their update times, open offers on the contract, and headlines go into every turn. | Each decision's `seen` field and reason quote the price it saw |
| "Guardrails like spending limits or human approval for large moves" | Nine checks in code, including a $5 bet limit, a $10 daily loss stop and a person's approval above $3. | Seq 984 and 1008, below |
| "Useful decision audit trail on HCS" | Every decision, with its reason and every check, is on the topic **before** the transaction. | [Topic 0.0.11747234](https://hashscan.io/testnet/topic/0.0.11747234) |
| "Multiple agents coordinating or competing" | The formula and the AI agent bet against each other with their own accounts. | Bet 42: the AI agent took the formula's offer and won |
| "Pays for its own data via x402" | Not built. | |
| "On-chain agent identity using ERC-8004 or HCS-14" | Not built on Hedera. (The Ethereum agents have ERC-8004 entries; see [ens-usage.md](ens-usage.md).) | |

## Live proof

**Bet 42: a decision, then the action, then the result** (6 December 2026, UTC).
1. **01:26:20, the decision** (topic messages 991–992, from the AI agent's account 0.0.11747066): take the formula's offer 237, "BTC above $43,605", staking **$0.21 to win $0.18**. Its reason: "BTC is $43,386, about $219 under the $43,605 line, and the next update should land before 01:41. A rise of about half a percent in one update is needed, so the claim holds roughly 2 times in 10…". All nine checks passed, for example "$0.21 of $5 allowed" and "$4.58 open + $0.21 = $4.79 of $15 allowed". [On HashScan](https://hashscan.io/testnet/transaction/1796520380.756735104?tid=0.0.11747066-1796520374-354481113), [raw on the mirror node](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11747234/messages/991).
2. **01:26:22, the take**, two seconds later: [`0xfc29cd1f…172f`](https://hashscan.io/testnet/transaction/0xfc29cd1ffe81e6ecf901f180c77c8eb9721212480b11e16fc0162720492f172f) (163,730 gas), logged as message 993.
3. **The result:** BTC was $43,419.62 at the deadline, under the line, so the AI agent won. The formula settled it: [`0xf083a560…f1f6`](https://hashscan.io/testnet/transaction/0xf083a560d386e3bbd7aa9a07715a6c0b29d74411a35f388ce6d315dc02f1f1f6), message 1018.

**The guardrails at work.**
- **A person's approval.** Four minutes before bet 42, the agent wanted the same offer at **$3.21** (message 984, [HashScan](https://hashscan.io/testnet/transaction/1796520178.364646010?tid=0.0.11747066-1796520171-698703400)). That is above $3, so it waited for the owner. Nobody approved it, and after 120 seconds message 987 says "nobody approved it within 120s" ([HashScan](https://hashscan.io/testnet/transaction/1796520300.304238314?tid=0.0.11747066-1796520296-031608494)). Nothing was sent.
- **The price check.** At 01:36 the agent wanted to stake **$3** on HBAR against the $0.05150 line (message 1008, [HashScan](https://hashscan.io/testnet/transaction/1796520975.303851141?tid=0.0.11747066-1796520968-686029841)). Code blocked it: "formula says gives away $0.27 per $1 of pot", more than the 15 cents allowed.

**Totals** on the topic at 02:15 UTC on 6 December (1,061 messages): the AI agent made 583 decisions, of which 506 were passes. Of its 77 attempted takes, code blocked 16 and 12 waited for a person. 42 of its actions went through; 11 lapsed waiting for approval and 8 failed (most because the offer was taken or replaced while it decided), each one logged. The formula's account settled 41 bets.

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

HashScan is a browser app: its deep links open in a browser but answer HTTP 404 to `curl`. The mirror-node links answer `curl` directly.

## Setup

The agents run on the server; there is nothing to run on a laptop.

1. **Turn them on or off:** `POST /admin/hedera/desk` with `{"on": true}` or `{"on": false}` (admin token). They start off after a deploy.
2. **Check the server can reach Hedera:** `GET /admin/hedera/check` (admin token).
3. **Answer as the owner:** open `/hedera` signed in with a name listed in `HEDERA_OWNERS`, or with the owner's private link. A bet above $3 shows **Approve this bet** and **Say no**; the side panel has **Stop the AI agent** and **Restart the AI agent**.

Secrets (set with `wrangler secret put`, never committed): `HEDERA_QUOTER_KEY`, `HEDERA_AI_KEY`, `HEDERA_DESK_KEY`, `HEDERA_OWNERS`, `HEDERA_OWNER_PASS`, and `ANTHROPIC_API_KEY`. One-off setup was `pnpm hedera:deploy` (contracts, accounts, test dollars, the topic) and `pnpm hedera:smoke` (one bet end to end). To change a limit, edit [`LIMITS`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/core/hedera.ts#L410-L432). Plans: [05-hedera.md](plans/05-hedera.md), [07-hedera-in-the-app.md](plans/07-hedera-in-the-app.md).

## Limits, stated plainly

- **Testnet, with a test dollar.** Bets are in `TestUSD`, not real USDC.
- **No x402 and no ERC-8004 or HCS-14 identity** on Hedera.
- **Approvals mostly lapsed.** In the log so far, the owner approved 1 of the 12 bets above $3; the other 11 lapsed after 120 seconds and were never sent.
