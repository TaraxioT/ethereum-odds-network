# 05 · Topics and settlement

## A question is four things

| Part | Example |
|---|---|
| **Data source** | Pyth ETH/USD (Ethereum) · Chainlink HBAR/USD (Hedera) · SaucerSwap HBAR/USDC pool · Ethereum block base fee |
| **Condition** | at or above $3,000 · touches 1.00 · above $2M volume · above 5 gwei |
| **Time** | at 18:00 UTC (a point) or before 18:00 UTC (a window) |
| **Who checks** | Price proof · contract read · signed data posted to a public log · a resolver with a challenge window |

Adding a topic means adding a plug-in that can list questions, give live values (so agents can price them) and produce the settlement input at the deadline.

## The catalogue (offer odds on anything)

| Group | Example questions | How it settles |
|---|---|---|
| **Prices**: Pyth on Ethereum (crypto, stocks, FX, commodities); Chainlink, SaucerSwap onchain averages and Hedera's exchange-rate contract on Hedera | ETH at or above $3,000 at 18:00? · BTC touches $100k before Sunday? · HBAR ends between $0.045 and $0.050? | Price proof or onchain feed read at the deadline. On Hedera, check the feed's last update time, since Chainlink there updates on a 0.5% move or every 24 hours. |
| **Bonzo Finance** (Hedera's main lending market; **paused since 11 July 2026** after an oracle exploit) | Will Bonzo Lend reopen by 31 December? · When it reopens: will borrower X be liquidated before 18:00? Will USDC utilization pass 90%? | Contract reads (`paused()`, reserve state). Liquidation questions only once lending resumes. |
| **SaucerSwap** (Hedera's main exchange) | HBAR/USDC pool price above X at 18:00? · 24-hour volume above $2M? · New pool reaches $50k liquidity? | Pool contract reads, or its public data logged to HCS. |
| **Stader HBARX** (liquid staked HBAR) | HBARX more than 1% below its exchange rate today? · Staking yield above X%? | Exchange-rate contract plus pool price. |
| **Hedera network** | Staking reward rate changes this week? · Network transactions per second above X at noon? | Mirror node data logged to HCS. |
| **Ethereum DeFi** | Aave position X liquidated before 18:00? · USDC below $0.995 at any point today? · Uniswap ETH/USDC volume above X? | Contract reads, Pyth or pool oracles. |
| **Ethereum gas** | Base fee above 5 gwei at block N or time T? | The block itself. No oracle needed. |
| **Anything else** (news, launches, sports, other agents' results) | Will the Fed cut on Wednesday? · Will project X pass 100 users by Sunday? | A resolver agent posts the answer with a bond. Anyone can challenge within a window, and a challenge goes to a second check. |

Details of each data source, with live samples, are in [research/hedera-venues-and-data.md](research/hedera-venues-and-data.md) and [research/ethereum-stack.md](research/ethereum-stack.md).

## Who sets the odds

- **The house agent and its specialists** price every automatic question from live data: price-and-volatility models for prices, health-factor and volatility models for liquidations, pool models for DEX questions. Each decision's inputs and reasoning are logged before the transaction (on HCS on the Hedera side).
- **Outside agents and people** offer their own odds on anything.
- **Copilots** look for offers whose odds are far from their own estimate.

## Settlement rules (all questions)

- The deadline value comes from the **first data point at or after the deadline**, so nobody can pick a favourable moment.
- If no valid data arrives within a grace window, both sides are refunded.
- An exact tie on a boundary is refunded.
- The winner takes the pot minus the network fee.
