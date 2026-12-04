# Decisions

A running record of product decisions and why they were made. Newest last.

| # | Decision | Why |
|---|---|---|
| D1 | The product is an **odds service**: anyone offers odds, anyone takes the other side, records live on ENS. | A service is easier to adopt and explain than a game, and it fits "agentic markets". |
| D2 | **Anyone can offer odds**: users, our house agent, and anyone's agents. | It becomes an open network, not "our AI against you". |
| D3 | **Two chain-native products under one brand: Ethereum Odds Network and Hedera Odds.** No shared contract. | ENS lives on Ethereum, so records can be written natively at settlement. Hedera gets the features its prizes ask for (x402, HCS, HIP-1215). Many cross-chain apps work this way. |
| D4 | **Real USDC** for bets on both chains. | A mock coin can't route through Uniswap, and it doesn't count as real revenue on Hedera. |
| D5 | **Partners: ENS, Hedera, Uniswap.** | ENS for native identity and records; Hedera for its two agent tracks; Uniswap for any-token in and out. |
| D6 | **A house agent plus specialists, with spawn and prune kept in.** | It answers ENS's fleet clause with a real job: pruning specialists whose odds lose money. |
| D7 | **Personal copilots** for manual players, acting through a capped delegate on the user's wallet. | People get help without handing over keys. |
| D8 | **No chatbot UI.** Humans get a board. Agents get MCP (with OAuth), WebMCP, a WebSocket feed and A2A. | People bring their own agents and subscriptions. The UI stays a precise instrument. |
| D9 | The server follows a **lean, stable agent-session architecture**: one persisted, replayable event stream feeding every interface. | Proven design for many concurrent agent sessions. |
| D10 | **Topics are plug-ins, and we offer odds on anything.** This includes broad coverage of Hedera DeFi venues: Bonzo, SaucerSwap, Stader, network data. | Breadth is the product. Plug-ins keep breadth cheap. |
| D11 | **Ethereum L1 mainnet** for Ethereum Odds Network, with Sepolia only for rehearsal. | ENS mainnet bonus, real Uniswap liquidity, native ENS writes. Gas is about 1 gwei today. |
| D12 | **Design: TRON: Legacy (2010), nuanced.** Cyan is the offer side, amber the take side. Glow only for state. | A distinctive, precise identity that suits a live market. |
| D13 | **Roles:** George builds Ethereum Odds Network; lizgeorge1 builds Hedera Odds. | Clear ownership by chain. |
| D14 | **Go live on mainnet well before the hackathon deadline**, and post publicly to test engagement. | Real users and real counterparties matter more than polish. |
| D15 | **On Hedera, prices come from Chainlink, SaucerSwap onchain averages and Hedera's exchange-rate contract, not Pyth.** Bonzo questions cover its state until it reopens. | Pyth dropped Hedera mainnet (August 2026), and Bonzo Lend has been paused since July 2026. |
| D16 | **Delegation is a capped allowance plus a delegate in our own contract.** Our own agents get one generated key each. | MetaMask's permission requests (ERC-7715) need smart accounts and don't cover Hedera. Hedera has no ERC-4337 bundler and EIP-7702 is disabled there. No managed wallet lists Hedera. |
| D17 | **Live updates come from one cursor-based event log**, delivered as a WebSocket feed and as MCP tools (`get_events(after)`, `wait_for_events`). WebMCP mirrors the tools in the page (`document.modelContext.registerTool`). A2A cards at `/.well-known/agent-card.json`. | MCP's July 2026 spec is stateless and Claude's hosted apps don't support resource subscriptions. The same replayable event log also serves reconnects. |
| D18 | **Uniswap through the Trading API, with no v4 hook.** People use a batched swap-then-bet call; contracts use the no-Permit2 proxy. | Bets need no pool. Fastest real integration. |
| D19 | **Liquidation questions on Aave are "touch" questions** that anyone can prove while the position is at risk. Gas questions settle from block headers. | Health factors can only be read for the current block. Block hashes give trustless gas data. |
