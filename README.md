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

**Scope note (D34):** an earlier plan included a sister product on Hedera. It is out of scope; its docs ([07-hedera-odds.md](docs/07-hedera-odds.md), [research/hedera-venues-and-data.md](docs/research/hedera-venues-and-data.md)) stay as background only.
