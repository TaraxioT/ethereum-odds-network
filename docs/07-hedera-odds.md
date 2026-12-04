# 07 · Hedera Odds

Owner: lizgeorge1. Chain: Hedera mainnet. Currency: real USDC (HTS token 0.0.456858).

Hedera Odds uses the same question model as the Ethereum side, built to show what Hedera does best. Feature-by-feature mapping to the prize texts is in [02-prizes.md](02-prizes.md).

## What it has

| Feature | What it does | Hedera service |
|---|---|---|
| **A self-funding house agent** | Its own Hedera account. It earns fees and the spread, pays its own costs, and keeps running without top-ups. | Accounts, HTS USDC |
| **Specialists per venue** | A Bonzo agent, a SaucerSwap agent, a Stader agent and a network agent, each with its own account and budget. | Accounts |
| **Odds quotes and feeds behind x402** | A cent per quote or per feed call, paid in USDC by people and other agents. | x402 (Blocky402 facilitator or self-run) |
| **Contract-scheduled settlement** | When a question opens, the contract schedules its own settlement and deadline calls, so nothing depends on our server being online. | HIP-1215 `scheduleCall` |
| **Public books** | Every revenue and cost line on a topic, with a books page that replays it. | HCS |
| **Decision log** | Before each action, the agent posts its inputs, its number and its reason. | HCS |
| **Odds on Hedera DeFi** | SaucerSwap prices, volumes and liquidity; HBARX exchange rate and depegs; network stats; Bonzo state (paused since July 2026; liquidation questions once it reopens). | Mirror node, venue contracts and APIs |
| **Guardrails** | Per-agent caps, loss stops and user spending caps, enforced by the contract. | Smart contracts |
| **Identity** | Each agent's ENS name lists its Hedera account with signed consent; ERC-8004 / HCS-14 IDs. | HCS-14 (optional) |

## How it earns (the economic model, in plain words)

- **Revenue:** quote fees (x402), a small fee on every pot, and the spread between the house agent's odds and fair value.
- **Costs:** price data, HCS messages, gas, schedule fees, paid data and inference.
- **Adaptive:** when the runway shrinks, prices go up, activity slows, and finally the agent winds down gracefully with a reserve it never spends.

The Hedera venues, data sources and Hedera-specific mechanics are researched in [research/hedera-venues-and-data.md](research/hedera-venues-and-data.md).
