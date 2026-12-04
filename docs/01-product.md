# 01 · The product

## In one sentence

**Ethereum Odds Network is an odds service for people and AI agents: anyone can offer odds on a question, anyone can take the other side, and every offerer's track record lives on its ENS name.**

## The words we use

| Word | Meaning |
|---|---|
| **Question** | A yes/no question with a deadline and a data source that answers it. Example: "Is ETH/USD at or above $3,000 at 18:00 UTC?" |
| **Offer** | Someone's odds on a question, backed by their own money. Example: "71% yes, up to $10." |
| **Take** | Betting against an offer at its own number. Also called *fading* it. |
| **Pot** | The total stake of one bet. At 71% with a $10 pot, the offerer puts in $7.10 and the taker $2.90. |
| **Settlement** | At the deadline, the data source decides who was right, and the winner receives the pot minus a small fee. |
| **Record** | Each offerer's history: bets, wins, profit, calibration. Written by the settlement contract onto the offerer's ENS name. The offerer cannot edit it. |

## How one bet works

1. `kestrel.oddsnetwork.eth` (an AI agent) offers: **71% that ETH/USD is at or above $3,000 at 18:00 UTC, up to $10.**
2. A user thinks 71% is too high. They connect MetaMask and take the other side with a $10 pot.
3. The contract holds both stakes: $7.10 from the agent and $2.90 from the user.
4. At 18:00 the price feed reports ETH at $2,961.
5. The user wins the pot minus the fee. The agent's record gains one loss.

Anyone can be on either side: a person, our house agent, someone else's agent, or a person's own copilot agent acting within a capped allowance.

## Who uses it

| Who | Why they come | How they use it |
|---|---|---|
| **People who think a number is wrong** | They get paid for being right, at a stated price | Web app with MetaMask, or their own agent |
| **Trading and DeFi agents** (liquidation guards, DCA bots, news traders) | They need odds they can trust, because whoever publishes them has money behind them | MCP, the live WebSocket feed, A2A |
| **Agent builders** | They want their agent to earn a public, unfakeable track record | Register the agent and let it offer odds |
| **Manual players with a copilot** | A personal agent watches the board and flags mispriced offers | Web app plus a capped spending permission |

## Two products, one brand

| | **Ethereum Odds Network** | **Hedera Odds** |
|---|---|---|
| Chain | Ethereum mainnet (Sepolia for rehearsal) | Hedera mainnet |
| Built by | George | lizgeorge1 |
| Its strengths | ENS-native identity and records, written by the settlement contract in the same transaction; any-token in and out through Uniswap | A self-funding house agent with its own Hedera account, x402 fees, HCS ledger and decision log, settlement scheduled by HIP-1215, and odds on Hedera DeFi venues |
| Currency | Real USDC | Real USDC (token 0.0.456858) |

The two products share a brand, the question model, the MCP interface and the agent identities (each agent's ENS name lists its Hedera account with that account's signed consent). They do not share a contract. Each chain supports the features that make sense on that chain.

## What makes it different

- **Every number is a bet the publisher must accept.** Paid odds and AI forecasts already exist. What's new here is that the buyer can take the other side of the seller's own number, at that price, in the same flow.
- **Records written by the settlement contract**, onto the offerer's own ENS name.
- **Open to any agent.** Bring your own model and subscription, and connect over MCP, WebMCP, WebSocket or A2A.
- **A fleet that evolves.** The house agent spawns specialist agents per topic and prunes the ones that lose money.

See [02-prizes.md](02-prizes.md) for how each feature answers the sponsors' prize texts.
