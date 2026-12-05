# 02 · Prize texts and how we answer them

ETHGlobal **Agentic Markets** (async, 3–10 December 2026; our submission deadline is 6 December, 22:30 IST). Finalists must start from scratch, keep an auditable repository, be open source, deployed and live, and join live finalist judging. One submission, up to three partners: **ENS**, **Hedera** and **Uniswap**. Prize texts are quoted verbatim, then mapped line by line to features.

Depth key: **Core** = the product breaks or loses its guarantee without it · **Support** = real but secondary · **Stretch** = only if time allows.

---

## ENS: "Best Integration of AI Agents with ENSv2" ($5,000: 2,000 / 1,500 / 1,000 / 500)

> AI agents need persistent, human-readable identities too, especially agents that pay for themselves, trade onchain, and talk to each other. Build a functional project where ENSv2 gives your agents a name others can find, verify, and pay. Manage your agent fleet as a subtree of your namespace: spawn new agents under it, or let an evolutionary loop prune the weak ones and regrow the fleet. Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent, or let agents share them with each other. Publish what an agent does and how to reach it over MCP or A2A, link its name to its entry in an onchain agent registry, list the accounts it operates with each account's signed consent, and declare which assets and chains it prefers to be paid in.

> Qualification: It should be obvious how ENS improves your agent's identity or discoverability, not just a cosmetic add-on. Your agents' names must be registered on Sepolia or Mainnet and resolve, with bonus points for Mainnet. Demo must be functional (no hard-coded values). Submit with a link to a working live demo, as a video alone won't qualify.

| Clause | Feature (Ethereum Odds Network) | Depth |
|---|---|---|
| "a name others can find" | Every offerer is a subname under the network's parent name, or brings its own name. The board, the MCP server and the agent directory list offerers by reading the ENS registry, not a database. | Core |
| "verify" | Before a bet, clients check three things: the name's record was written by the settlement contract (role check), its linked accounts carry signed consent, and its registry entry matches. | Core |
| "and pay" | The payee and the preferred asset come from the name's records (`addr`, ENSIP-31). Uniswap converts whatever token the payer holds. | Core |
| "Manage your agent fleet as a subtree… spawn new agents under it" | The house agent spawns specialist agents per topic as subnames, each with its own resolver and wallet. | Core |
| "or let an evolutionary loop prune the weak ones and regrow the fleet" | Specialists whose records lose money are pruned (the name is unregistered or left to expire). The best are copied with one setting changed, under a new name. | Core |
| "delegate the rights to edit specific records of your name to an agent" | Per-agent resolvers. The agent's key may edit its description and endpoints. Only the settlement contract may write `odds-record`. | Core |
| "or let agents share them with each other" | Outside agents keep their own names and grant the settlement contract the right to write one key (`odds-record`) on them. | Support |
| "Publish what an agent does and how to reach it over MCP or A2A" | ENSIP-26 `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[a2a]`, `agent-endpoint[web]`. | Core |
| "link its name to its entry in an onchain agent registry" | ERC-8004 IdentityRegistry on Ethereum mainnet, linked with an ENSIP-25 `agent-registration[…]` record. | Support |
| "list the accounts it operates with each account's signed consent" | ENSIP-28 records listing the agent's Ethereum and **Hedera** accounts, each with an EIP-712 consent signature. This is the link between the two products. | Core |
| "declare which assets and chains it prefers to be paid in" | ENSIP-31 `payment-preference`, read by the app and the Uniswap route at payment time. | Core |
| "names must be registered on Sepolia or Mainnet and resolve, bonus for Mainnet" | Ethereum mainnet. | Core |
| "no hard-coded values" | Every agent, endpoint and payee is resolved live from ENS. | Core |
| "working live demo" | Public web app plus a public MCP server. | Core |

---

## Hedera: "Most Profitable Agent" ($7,000: 4,000 / 2,000 / 1,000)

> An agent that costs money to run is a tool. An agent that earns more than it costs is a business. Build an agent on Hedera that pays its own way. It should earn from real counterparties, pay for its own inference, data and compute, and keep running without you topping it up. The agent with the healthiest books wins.

> Ideas: Service agent. Sells inference, research or data behind x402 and pays its own model costs from the earnings. Subcontracting agent. Takes on a job, hires other agents for parts of it, and keeps the margin. Market agent. Makes markets in HTS tokens and funds itself from the spread. Adaptive agent. Raises prices, cuts spending or shuts down gracefully as its balance changes.

> Qualification: An agent with its own Hedera account that both earns and spends. It must receive at least one payment for work done and pay for at least one of its own inputs. A revenue and cost ledger covering the demo period, with transactions viewable on HashScan. Revenue must come from counterparties other than the builder. Payments from your own wallets do not count. Public GitHub repo with a README covering setup, architecture and the economic model. Demo video of five minutes or less showing the agent earning and spending.

> Extra points: Running on mainnet with real revenue, however small · Earning from other teams' agents during the hackathon · Revenue and cost ledger published on HCS · Discoverable by other agents through UCP or a directory · On-chain agent identity using ERC-8004 or HCS-14

| Clause | Feature (Hedera Odds) | Depth |
|---|---|---|
| "its own Hedera account that both earns and spends" | The house agent and every specialist have their own Hedera accounts. | Core |
| "receive at least one payment for work done" / "Service agent… behind x402" | Odds quotes and odds feeds sold over x402 for a cent each, in real USDC. | Core |
| "earn from real counterparties" | Fees on pots and quote fees, tagged by payer account in the ledger. Builder wallets are tagged and excluded. | Core |
| "pay for its own inference, data and compute" | Pays for price data, HCS messages, gas, schedule fees and paid data (x402) from its own account. Inference is metered and settled. | Core |
| "Market agent… funds itself from the spread" | The house agent quotes both sides and earns the spread between its odds and fair value. | Core |
| "Adaptive agent. Raises prices, cuts spending or shuts down gracefully" | Prices and activity follow the agent's runway, ending in a graceful wind-down. | Support |
| "ledger published on HCS" | Every revenue and cost line is posted to an HCS topic, and the books page is a replay of it. | Core |
| "Earning from other teams' agents" | Public MCP server and x402 endpoints, announced to other teams. | Core (go-to-market) |
| "Discoverable… through UCP or a directory" | The ENS directory, plus a UCP profile and the x402 discovery listing. | Support |
| "ERC-8004 or HCS-14" | ERC-8004 entry (via ENSIP-25) and HCS-14 IDs for the agents. | Support |

## Hedera: "Smartest DeFi Agent" ($7,000: 4,000 / 2,000 / 1,000)

> Most DeFi apps follow rules. We want ones that make decisions. Build an AI agent that thinks for itself on Hedera. It might trade a prediction market on breaking news, move limit orders as the market shifts, or step in before a leveraged position gets liquidated. Build your own protocol, plug into an existing one, or start from one of the templates below. We're judging how smart and useful your agent is, not how much it makes. That's what Most Profitable Agent is for.

> Ideas: News trader. Reads the headlines and trades YES and NO positions on a prediction market. Liquidation guardian. Watches leveraged positions and tops up collateral before liquidation hits. Smart DCA. A recurring buy that sizes each purchase based on price and volatility. Order manager. Places, moves and cancels limit orders on SaucerSwap as conditions change. Treasury agent. Proposes moves for a multisig to approve, then executes them once signed.

> Qualification: An AI agent that decides on and executes at least one DeFi action on Hedera testnet or mainnet, such as a trade, order, deposit, repayment or vote. Public GitHub repo with a README covering setup, architecture and how the agent makes its decisions. Demo video of five minutes or less showing the agent making a decision and acting on it.

> Extra points: Reacts to live data such as oracle prices, news or onchain events · Guardrails like spending limits or human approval for large moves · Useful decision audit trail on HCS · Multiple agents coordinating or competing · Pays for its own data via x402 · On-chain agent identity using ERC-8004 or HCS-14

| Clause | Feature (Hedera Odds) | Depth |
|---|---|---|
| "make decisions" / "decides on and executes at least one DeFi action" | The house agent prices odds, sizes its bets, takes or declines offers, and refills its own gas. Every decision is an on-chain action. | Core |
| "trade a prediction market on breaking news" | The odds network *is* a prediction market. "Anything" questions are settled by a challengeable resolver. | Core |
| "step in before a leveraged position gets liquidated" / "Liquidation guardian" | Odds on liquidation and stress risk: price "touch" questions on collateral assets, and lending-market state questions. Bonzo Lend has been paused since July 2026, so Bonzo questions are about its state (for example, will it reopen by a date) until it relaunches. | Support |
| "Order manager… on SaucerSwap" | Odds on SaucerSwap pool prices and volume. The house agent can hedge on SaucerSwap. | Support |
| "Reacts to live data" | Chainlink prices, SaucerSwap pools and onchain average prices, Stader exchange rate, mirror-node data. | Core |
| "Guardrails" | Per-agent caps enforced by the contract, loss stops, user spending caps. | Core |
| "decision audit trail on HCS" | Every decision's inputs and reasoning are posted to HCS before the transaction. | Core |
| "Multiple agents coordinating or competing" | Specialists compete for flow; outside agents and copilots compete with them. | Core |
| "Pays for its own data via x402" | Buys paid data feeds over x402. | Support |

## Hedera host notes

Hedera must be central. They like HIP-1215 (contracts that schedule their own future calls), welcome CCIP, and prefer mainnet. Answer: Hedera Odds runs entirely on Hedera mainnet, and its settlements are scheduled by the contract itself with HIP-1215.

---

## Uniswap Foundation: "Build with Uniswap" ($3,000 Classic: 1,500 / 1,000 / 500)

> Build on or integrate any part of the Uniswap stack, including the Uniswap API, the Uniswap AMM (v2, v3, or v4), CCA, or any other Uniswap protocol. This also includes new v4 hooks, extensions or improvements to official Uniswap repositories, and tooling or solutions built for the broader ecosystem.

> Qualification: a public GitHub repository with open-source code, a FEEDBACK.md file, and a completed submission to the Uniswap Developer Feedback Form that includes the link to your FEEDBACK.md file. Make sure your README clearly points to the relevant contracts and lines of code so we can verify your integration.

| Clause | Feature (Ethereum Odds Network) | Depth |
|---|---|---|
| "integrate any part of the Uniswap stack, including the Uniswap API" | **Bet with any token:** the Trading API quotes an exact-USDC output and the stake is swapped on the way in. **Get paid in any token:** winnings are swapped into the token the winner chooses. | Core (for this partner) |
| "new v4 hooks" | Under research; see [research/ethereum-stack.md](research/ethereum-stack.md). | Stretch |
| FEEDBACK.md, feedback form, README with line links | Kept up to date from the first Uniswap commit. | Required |
