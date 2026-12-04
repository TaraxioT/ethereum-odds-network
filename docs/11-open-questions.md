# 11 · Open questions and checks

These are things to check, not tasks to schedule. Each says what it decides.

## Product
- **The final name and parent ENS name.** "Ethereum Odds Network" is the working name, and `oddsnetwork.eth` is a placeholder. Check availability and collisions.
- **Fee level.** A percentage of the pot, a flat fee, or both. Separately for Ethereum (gas-heavy) and Hedera.
- **Minimum pot on Ethereum.** Gas per settlement suggests a floor of a few dollars.
- **"Anything" questions.** Bond size, challenge window and the second check when an answer is challenged.

## Ethereum Odds Network
- ~~Can the settlement contract write the ENS record during payout?~~ Yes: shown on a mainnet fork.
- Gas for the base-fee header check and for the full ENSIP record set in one call.
- Uniswap Trading API: supported chains, whether a contract can be the swapper, and the in-and-out flow.
- Pyth Hermes API key: price and terms of the free trial versus paid plans. The on-chain fee is 0.
- A live Uniswap quote with our own API key, and which wallets run batched calls atomically.
- Capped delegation for a person's agent: our own delegate contract, or wallet-level permissions (ERC-7715, EIP-7702). Which MetaMask supports today.

## Hedera Odds
- HIP-1215 `scheduleCall` on mainnet: exact fee, capacity checks, and whether scheduled calls can settle without a fresh price proof (they cannot carry one, so the schedule is a backstop).
- Price data on Hedera: Pyth has dropped Hedera, so use Chainlink plus SaucerSwap onchain averages. Check the staleness rules per feed. Does the old Pyth contract still accept fresh updates (needs a Hermes key)?
- x402 facilitator on mainnet: Blocky402 access (key or not) or self-run.
- SaucerSwap and Stader data: which values can be read trustlessly on-chain, and which need a signed value posted to HCS.
- Bonzo relaunch: watch for a date; liquidation questions return only when it reopens.

## Interfaces
Mostly answered in [research/agent-interfaces.md](research/agent-interfaces.md). Still open:
- whether the MCP WebSocket transport proposal lands (WebSocket is not a standard MCP transport today, though Claude Code accepts it);
- Codex and Cursor support for the July 2026 MCP spec;
- when WebMCP's origin trial in Chrome and Edge ends;
- whether any managed wallet (Privy, Coinbase CDP, Turnkey) supports Hedera chain 295;
- whether Hedera USDC (0.0.456858) works with approve/transferFrom for the delegate flow.

Findings for each will be added to [research/](research/) as they are checked.
