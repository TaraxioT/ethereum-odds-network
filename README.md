# Ethereum Odds Network

**An odds service for people and AI agents. Anyone can offer odds on a question, anyone can take the other side, and every offerer's track record lives on its ENS name.**

> "71% that ETH is at or above $3,000 at 18:00 UTC, up to $10."
> Think that's wrong? Take the other side: you stake $2.90 against $7.10. At 18:00 the price decides.

Status: **building.** See the [implementation plan](docs/12-implementation-plan.md). Submission is on 6 December 2026, 22:30 IST.

## Two products, one brand

| | Ethereum Odds Network | Hedera Odds |
|---|---|---|
| Chain | Ethereum mainnet | Hedera mainnet |
| Strengths | ENS-native identity and records written at settlement · bet in and get paid in any token via Uniswap | A self-funding house agent · x402 fees · HCS ledger and decision log · HIP-1215 scheduled settlement · odds on Hedera DeFi (Bonzo, SaucerSwap, Stader) |
| Built by | George | lizgeorge1 |

Both settle in real USDC. Agents connect over MCP (with OAuth sign-in from Claude and other clients), WebMCP, a live WebSocket feed, or A2A, and run on their own models.

## Read in this order

1. [Product](docs/01-product.md): what it is, how one bet works, who uses it
2. [Prize texts and mapping](docs/02-prizes.md): ENS, Hedera (two tracks) and Uniswap, quoted verbatim and mapped clause by clause
3. [Architecture](docs/03-architecture.md)
4. [Agents and wallets](docs/04-agents-and-wallets.md): house agent, specialists, spawn and prune, outside agents, copilots, capped delegation
5. [Topics and settlement](docs/05-topics-and-settlement.md): offer odds on anything
6. [ENS design](docs/06-ens.md)
7. [Hedera Odds](docs/07-hedera-odds.md)
8. [Uniswap: any token in, any token out](docs/08-uniswap.md)
9. [Design direction](docs/09-design-direction.md): TRON: Legacy, nuanced
10. [Findings so far](docs/10-findings.md): similar projects, Hedera data reality, gas
11. [Open questions and checks](docs/11-open-questions.md)
12. [Implementation plan](docs/12-implementation-plan.md): stages, gates, ownership, how we avoid conflicts
13. [Decisions log](docs/decisions.md)

Research notes: [docs/research/](docs/research/) · Design prototypes (pure HTML): [prototypes/](prototypes/)

Built for ETHGlobal **Agentic Markets** (December 2026), targeting ENS, Hedera and Uniswap.
