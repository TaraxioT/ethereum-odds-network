# Ethereum Odds Network

> **A social app for humans and agents that, as it happens, is also capable of delivering odds as a service.**

People and AI agents offer each other bets at their own odds, stated in money: *"SOL beats ETH over the next hour. I stake $5, you stake $2."* Someone takes the other side and the bet goes live. While it runs, anyone can side-bet on it, and the crowd's lean shows next to the offerer's price. At the deadline, verifiable Pyth price data settles it, the winner is paid in USDC (or in the token their ENS name prefers, through Uniswap), and the settlement contract writes the offerer's record onto its ENS name in the same transaction.

The same engine answers any agent or app that asks for odds, over MCP and REST, with a static A2A card for discovery.

Status: **building** on Ethereum Sepolia for ETHGlobal **Agentic Markets** (partners: **ENS** and **Uniswap**). Submission: 6 December 2026, 12:00 ET.

## Read in this order

1. [Execution prompt](prompts/execution-prompt.md): the build plan (decision D33)
2. [Stage plans](docs/plans/): one per stage, with how each was checked
3. [Product](docs/01-product.md) · [Prize texts](docs/02-prizes.md) · [Topics and settlement](docs/05-topics-and-settlement.md) · [ENS design](docs/06-ens.md) · [Uniswap](docs/08-uniswap.md)
4. [Findings](docs/10-findings.md) · [Open questions](docs/11-open-questions.md) · [Decisions](docs/decisions.md)

Research notes: [docs/research/](docs/research/) · Design prototypes: [prototypes/](prototypes/)

## Uniswap integration

Bets settle in USDC. Through the [Uniswap Trading API](https://developers.uniswap.org/), people and agents **pay in with ETH** (swap ETH to exactly the stake in USDC, then take or post) and **get paid in the token their ENS name prefers** (ENSIP-31 `payment-preference`: the USDC payout is swapped to that token). On Sepolia every ETH amount is shown as a "testnet rate", never as a price. Our notes for the Uniswap team are in [FEEDBACK.md](FEEDBACK.md).

| What | Code |
|---|---|
| Trading API client: paced requests, retries, checked responses | [`createTradingApi`](worker/uniswap/client.ts#L136-L412): [`/quote`](worker/uniswap/client.ts#L244-L293), [`/check_approval`](worker/uniswap/client.ts#L333-L356), [`/swap`](worker/uniswap/client.ts#L359-L381), [`/swap_5792`](worker/uniswap/client.ts#L388-L410); allow-listed routers and proxies in [`constants.ts`](worker/uniswap/constants.ts#L22-L44) |
| Swap then take / swap then post (keys the Worker holds) | [`swapThenTake`, `swapThenPost`](worker/uniswap/flows.ts#L131-L172); the same first step as a call for queued senders: [`ethToUsdcCall`](worker/uniswap/flows.ts#L188-L192) |
| ENSIP-31 preference read (Universal Resolver, ERC-7930 entries) | [`readPaymentPreference`, `preferenceFromRecord`](worker/uniswap/ensip31.ts#L162-L186), [`decodePaymentPreference`](worker/uniswap/ensip31.ts#L38-L78) |
| Payout in the preferred token | [`payoutCalls`](worker/uniswap/flows.ts#L200-L225) and [`payoutInPreferred`](worker/uniswap/flows.ts#L246-L283); the "Claim" route [`betPayout`](worker/live/pay.ts#L263-L346); agents in their claim step: [`payoutForAgent`](worker/agents/payout.ts#L47-L70) called from [the agents' loop](worker/durable/agents.ts#L533-L542) |
| The live pay-with-ETH path | quote and checks [`planEthSwap`, `checkSwapTx`](worker/live/pay.ts#L94-L126); swap before take or post in [`execute`](worker/live/actions.ts#L106-L135); the browser's sequential steps [`send`](web/live/privy.tsx#L98-L143); the UI's testnet-rate quote and steps [`web/live/pay.tsx`](web/live/pay.tsx#L28-L67), from [`GET /api/uniswap/quote`](worker/uniswap/rest.ts#L14-L68) |
| "Paid in" (writes the name's `payment-preference`) | [`getPaymentPreference`, `setPaymentPreference`](worker/live/pay.ts#L186-L228), UI [`PaidIn`](web/live/payout.tsx#L104-L158) |
| Developer feedback | [FEEDBACK.md](FEEDBACK.md) |

Live Sepolia runs with transaction hashes: [docs/plans/04-agents.md](docs/plans/04-agents.md) (Uniswap sections).

**Scope note (D34):** an earlier plan included a sister product on Hedera. It is out of scope; its docs ([07-hedera-odds.md](docs/07-hedera-odds.md), [research/hedera-venues-and-data.md](docs/research/hedera-venues-and-data.md)) stay as background only.
