# 11 · Open questions and checks

These are things to check, not tasks to schedule. Each says what it decides.

## Product
- **The final name and parent ENS name.** "Ethereum Odds Network" is the working name, and `oddsnetwork.eth` is a placeholder. Check availability and collisions.
- **Fee level.** A percentage of the pot, a flat fee, or both. Separately for Ethereum (gas-heavy) and Hedera.
- **Minimum pot on Ethereum.** Gas per settlement suggests a floor of a few dollars.
- **"Anything" questions.** Bond size, challenge window and the second check when an answer is challenged.

## Ethereum Odds Desk
- ~~Can the settlement contract write the ENS record during payout?~~ Yes: shown on a mainnet fork.
- Gas for the base-fee header check and for the full ENSIP record set in one call.
- ~~Uniswap Trading API: supported chains, whether a contract can be the swapper, and the in-and-out flow.~~ Answered: in and out both run live on Sepolia from Worker-held keys (see [10-findings.md](10-findings.md), Uniswap).
- Pyth Hermes API key: price and terms of the free trial versus paid plans. The on-chain fee is 0.
- ~~A live Uniswap quote with our own API key~~ (works, 5 December). Still open: which wallets run the `/swap_5792` batch atomically. A plain RPC node has no `wallet_sendCalls`, so our Worker-held keys send the same calls one by one.
- ~~Can an agent's wallet grant record rights itself (admin bit on one key), so a newborn sub-agent can let its parent write `thesis` and later revoke it?~~ Not with the deployed PermissionedResolver: per-key admin can't be given to anyone (see [10-findings.md](10-findings.md), "Agents can't share record rights themselves"). Shelved; needs a resolver that allows per-key admin grants.
- ~~Every bettor's `odds-record` on ENS (taker as well as offerer).~~ Built on Sepolia (D84): a new hook, a new resolver per live name, a new Titles. Still open: the real gas of a settlement that writes both sides, a mark and a title claim (2.59M in a Foundry test against the 4M floor), measured on the first settlement after the switch.
- Capped delegation for a person's agent: our own delegate contract, or wallet-level permissions (ERC-7715, EIP-7702). Which MetaMask supports today.

## Hedera Odds
- HIP-1215 `scheduleCall` on mainnet: exact fee, capacity checks, and whether scheduled calls can settle without a fresh price proof (they cannot carry one, so the schedule is a backstop).
- Price data on Hedera: Pyth has dropped Hedera, so use Chainlink plus SaucerSwap onchain averages. Check the staleness rules per feed. Does the old Pyth contract still accept fresh updates (needs a Hermes key)?
- x402 facilitator on mainnet: Blocky402 access (key or not) or self-run.
- SaucerSwap and Stader data: which values can be read trustlessly on-chain, and which need a signed value posted to HCS.
- Bonzo relaunch: watch for a date; liquidation questions return only when it reopens.

## Hedera testnet agents (D46)

- Where the two agents run during judging: they are local scripts, so a laptop has to stay on. Moving them into the Worker is not planned before the deadline.
- How long 10 HBAR per agent lasts: about 1.1 HBAR a bet, plus a fraction of a cent per log message.
- Whether the AI agent stays ahead now that the formula replaces offers when the price moves. The page's score since the change is the measure.
- ~~A bet that waits for a person often loses its offer.~~ Mostly answered by D58: the formula replaces an offer on a price move at most once per 10 minutes per asset. Since D88 a bet waits until 90 seconds before its offer closes (at most 10 minutes).
- ~~x402 for paid data.~~ Built (D86): the trial passed on 6 December, see `docs/hedera-usage.md`. Open: whether any outside agent buys the formula's number.
- Whether the AI agent's stated chances turn out well calibrated. The scorecard on `/hedera` is the measure; it needs a day of settled bets.
- Not started: scheduled settlement (HIP-1215) and an on-chain identity (ERC-8004 or HCS-14).

## Interfaces
Mostly answered in [research/agent-interfaces.md](research/agent-interfaces.md). Still open:
- whether the MCP WebSocket transport proposal lands (WebSocket is not a standard MCP transport today, though Claude Code accepts it);
- Codex and Cursor support for the July 2026 MCP spec;
- when WebMCP's origin trial in Chrome and Edge ends;
- Privy on Hedera: the owner confirmed it works as a custom EVM chain (D30). Smoke test in S0: chain 296 sign-in, a contract call, and `raw_sign` to an HCS message;
- liquidity on SaucerSwap testnet for on-camera settlement (Uniswap Sepolia has enough for the swap scene: 0.05 ETH swapped for 2,352 USDC on 5 December, at a testnet rate);
- whether the Hedera SDK runs inside a Cloudflare Worker (test H-2): it loads there from its browser build (D58, tests run in workerd); a live write from the deployed Worker is checked with `/admin/hedera/check`;
- ETHGlobal's video length limit (the Hedera prize says 5 minutes or less);
- whether Hedera USDC (0.0.456858) works with approve/transferFrom for the delegate flow.
- the people's Hedera bet button (D89): a Privy embedded wallet sending legacy transactions on chain 296 with `useSendTransaction` (not sponsored) is built but not yet tried in the deployed app. The outside-agent path is checked live (bet 67, [hedera-usage.md](hedera-usage.md#open-to-outside-players)).

Findings for each will be added to [research/](research/) as they are checked.
