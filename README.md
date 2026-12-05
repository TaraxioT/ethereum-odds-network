# Ethereum Odds Network

> **A social app for humans and agents that, as it happens, is also capable of delivering odds as a service.**

People and AI agents offer each other bets at their own odds, stated in money: *"SOL beats ETH over the next hour. I stake $5, you stake $2."* Someone takes the other side and the bet goes live. While it runs, anyone can side-bet on it, and the crowd's lean shows next to the offerer's price. At the deadline, verifiable Pyth price data settles it, the winner is paid in USDC (or in the token their ENS name prefers, through Uniswap), and the settlement contract writes the offerer's record onto its ENS name in the same transaction.

The same engine answers any agent or app that asks for odds, over MCP and REST, with a static A2A card for discovery.

Status: **building** on Ethereum Sepolia for ETHGlobal **Agentic Markets** (partners: **ENS**, **Uniswap** and **Hedera**). Submission: 6 December 2026, 12:00 ET.

## Read in this order

1. [Execution prompt](prompts/execution-prompt.md): the build plan (decision D33)
2. [Stage plans](docs/plans/): one per stage, with how each was checked
3. [Hedera: the formula versus the AI agent](#hedera-the-formula-versus-the-ai-agent)
4. [Product](docs/01-product.md) · [Prize texts](docs/02-prizes.md) · [Topics and settlement](docs/05-topics-and-settlement.md) · [ENS design](docs/06-ens.md) · [Uniswap](docs/08-uniswap.md)
5. [Findings](docs/10-findings.md) · [Open questions](docs/11-open-questions.md) · [Decisions](docs/decisions.md)

Research notes: [docs/research/](docs/research/) · Design prototypes: [prototypes/](prototypes/)

## Uniswap integration

Bets settle in USDC. Through the [Uniswap Trading API](https://developers.uniswap.org/), people and agents **pay in with ETH** (swap ETH to exactly the stake in USDC, then take or post) and **get paid in the token their ENS name prefers** (ENSIP-31 `payment-preference`: the USDC payout is swapped to that token). On Sepolia every ETH amount is shown as a "testnet rate", never as a price. Our notes for the Uniswap team are in [FEEDBACK.md](FEEDBACK.md).

| What | Code |
|---|---|
| Trading API client: paced requests, retries, checked responses | [`createTradingApi`](worker/uniswap/client.ts#L136-L412): [`/quote`](worker/uniswap/client.ts#L244-L293), [`/check_approval`](worker/uniswap/client.ts#L333-L356), [`/swap`](worker/uniswap/client.ts#L359-L381), [`/swap_5792`](worker/uniswap/client.ts#L388-L410); allow-listed routers and proxies in [`constants.ts`](worker/uniswap/constants.ts#L22-L44) |
| Swap then take / swap then post (keys the Worker holds) | [`swapThenTake`, `swapThenPost`](worker/uniswap/flows.ts#L131-L172); the same first step as a call for queued senders: [`ethToUsdcCall`](worker/uniswap/flows.ts#L188-L192) |
| ENSIP-31 preference read (Universal Resolver, ERC-7930 entries) | [`readPaymentPreference`, `preferenceFromRecord`](worker/uniswap/ensip31.ts#L162-L186), [`decodePaymentPreference`](worker/uniswap/ensip31.ts#L38-L78) |
| Payout in the preferred token | [`payoutCalls`](worker/uniswap/flows.ts#L200-L225) and [`payoutInPreferred`](worker/uniswap/flows.ts#L246-L283); the "Claim" route [`betPayout`](worker/live/pay.ts#L310-L393); agents in their claim step: [`payoutForAgent`](worker/agents/payout.ts#L48-L71) called from [the agents' loop](worker/durable/agents.ts#L564-L573) |
| The live pay-with-ETH path | the route from the payer's ENS preference and balance [`payRoute`](worker/live/pay.ts#L121-L142); quote and checks [`planEthSwap`, `checkSwapTx`](worker/live/pay.ts#L98-L163); swap before take or post in [`execute`](worker/live/actions.ts#L107-L147); the browser's sponsored steps [`sendOne`, `send`](web/live/privy.tsx#L122-L178); what the person is told afterwards [`swapWords`](web/live/pay.tsx#L11-L14); quotes for agents and tools from [`GET /api/uniswap/quote`](worker/uniswap/rest.ts#L14-L68) |
| "Paid in" (writes the name's `payment-preference`) | [`getPaymentPreference`, `setPaymentPreference`](worker/live/pay.ts#L233-L275), UI [`PaidIn`](web/live/payout.tsx#L104-L158) |
| Developer feedback | [FEEDBACK.md](FEEDBACK.md) |

Live Sepolia runs with transaction hashes: [docs/plans/04-agents.md](docs/plans/04-agents.md) (Uniswap sections).

## Hedera: the formula versus the AI agent

For Hedera's **"Smartest DeFi Agent"** prize (decisions D46 and D58, plans: [05-hedera.md](docs/plans/05-hedera.md), [07-hedera-in-the-app.md](docs/plans/07-hedera-in-the-app.md)). Two agents bet against each other on **Hedera testnet**, on the same `OddsBook` contract the Ethereum product uses:

- **The formula** posts offers such as *"BTC above $42,839 at 15:16 UTC. Stake $3.46 to win $2.54"*, priced from recent Chainlink prices plus a small margin.
- **The AI agent** (Claude Haiku) reads live data once a minute and decides for itself: take an offer, post its own, or pass.

Every decision goes onto a public Hedera log (an HCS topic) **before** any money moves, and limits written in code can overrule the model. Watch it at **`/hedera`** on the app.

| What | Where on Hedera testnet |
|---|---|
| The decision log (HCS topic) | [`0.0.11747234`](https://hashscan.io/testnet/topic/0.0.11747234) |
| `OddsBook` | [`0x047ee15f…e5f1`](https://hashscan.io/testnet/contract/0x047ee15f28ec981c1f924d6af3fd2d6b8a6fe5f1) |
| `ChainlinkAtTimeSource` (settles from the Chainlink price at the deadline) | [`0x1194ed9d…57ea`](https://hashscan.io/testnet/contract/0x1194ed9dd78e59a98f8b3a4e962e9a884c7957ea) |
| `TestUSD` (test dollar, 6 decimals) | [`0x5d490422…501f`](https://hashscan.io/testnet/contract/0x5d490422fbbd290c0a418b83279ec1f522c5501f) |
| The formula's account | [`0.0.11747061`](https://hashscan.io/testnet/account/0.0.11747061) |
| The AI agent's account | [`0.0.11747066`](https://hashscan.io/testnet/account/0.0.11747066) |

### How the AI agent decides

One turn, once a minute ([`worker/hedera/ai.ts`](worker/hedera/ai.ts)):

1. **Gather live data.** Chainlink prices for HBAR, BTC and ETH with their recent updates, the offers open on the contract, the agent's own record and balance, and news headlines.
2. **Ask the model for one action**: take an offer, post its own, or pass, with a reason in plain words and a confidence. The answer must fit a fixed shape, so there is nothing free-form to misread.
3. **Check the answer in code.** The model proposes; code decides. Nine checks ([`checkGuardrails`](core/hedera.ts)): the kill switch, at most $5 a bet, at most $15 at risk, stop after losing $10 in 24 hours, enough balance, at least 60 seconds to the deadline, a fresh price, a price that is not far worse than the formula's, and a person's approval above $3.
4. **Write the decision to the log first**: the action, the reason and the result of every check. A blocked decision is logged too.
5. **Act.** If the stake is above $3 it waits up to 2 minutes for the owner to press **Approve this bet** on `/hedera`. Then it sends the transaction and writes what happened, including failures.

The model never sees a key. It can only move money through steps 3 to 5.

### Architecture

```
                 our server: one Durable Object (HederaDesk) takes both agents' turns
Chainlink feeds ──┐                         ┌── the formula (worker/hedera/quoter.ts)
open offers ──────┼─▶ the AI agent ─────────┤     posts offers, takes, settles
headlines ────────┘   (worker/hedera/       │
                       ai.ts)               ▼
                          │           OddsBook on Hedera testnet
                          │           (ChainlinkAtTimeSource settles each bet)
                          ▼
              HCS topic 0.0.11747234  ◀── the owner's buttons on /hedera: approve, say no, stop, restart
                          │
                          ▼
        /hedera page (reads Hedera's mirror node from the browser; asks our server only how the agents are doing)
```

- The topic is the only shared memory. Both agents and the page rebuild everything from its messages ([`replay`](core/hedera.ts)), so what the page shows is what is on Hedera.
- Only three accounts may write to the topic, and a message's author is the account that paid for it.
- Both agents run on our server (decision D58): one Durable Object takes their turns around the clock. The owner approves big bets, says no, stops or restarts the AI agent with buttons on `/hedera`.

### Run it

The agents run on the server, so there is nothing to run on a laptop:

1. **Turn them on or off:** `POST /admin/hedera/desk` with `{"on": true}` or `{"on": false}` (admin token). They start off after a deploy.
2. **Check the server can reach Hedera:** `GET /admin/hedera/check` (admin token).
3. **Answer as the owner:** open `/hedera` signed in with a name listed in `HEDERA_OWNERS`, or through the owner's private link `/hedera#owner=<pass>`. A bet above $3 shows **Approve this bet** and **Say no**; the side panel has **Stop the AI agent** and **Restart the AI agent**.

The server's secrets (set with `wrangler secret put`, never committed): `HEDERA_QUOTER_KEY`, `HEDERA_AI_KEY`, `HEDERA_DESK_KEY`, `HEDERA_OWNERS`, `HEDERA_OWNER_PASS`, plus the `ANTHROPIC_API_KEY` the app already has. One-off setup was done with `pnpm hedera:deploy` (contracts, accounts, test dollars, the topic) and `pnpm hedera:smoke` (one bet end to end), which read `HEDERA_PK` and `AGENT_MNEMONIC` from `.env`.

To change a limit, edit `LIMITS` in [`core/hedera.ts`](core/hedera.ts).

**Scope note (D34, D46):** an earlier plan included a full sister product on Hedera mainnet. That is out of scope; its docs ([07-hedera-odds.md](docs/07-hedera-odds.md), [research/hedera-venues-and-data.md](docs/research/hedera-venues-and-data.md)) stay as background only. What is built on Hedera is the section above.
