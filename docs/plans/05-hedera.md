# Plan 05 · Hedera: the formula versus the AI agent (S5)

Stage window: Saturday 5 December, 17:00–23:00 IST. Decision: D46.

## Goal

Answer Hedera's "Smartest DeFi Agent" prize with something a judge can watch: two agents bet against each other on Hedera testnet. One prices with a formula. The other is an AI model that reads live data and decides for itself. Every decision is written to a public Hedera log **before** any money moves, and code-enforced limits can overrule the model.

Nothing in the Ethereum product changes: same Worker, same Sepolia contracts, same demo scenes.

## Prize text this answers

From `docs/02-prizes.md` (verbatim clauses on the left):

| Clause | What we built | Where |
|---|---|---|
| "An AI agent that decides on and executes at least one DeFi action on Hedera testnet or mainnet, such as a trade, order…" | The AI agent takes the formula's offers, or posts its own, on the `OddsBook` contract on Hedera testnet. Each is a real transaction paid by the agent's own account. | `worker/hedera/ai.ts` |
| "Reacts to live data such as oracle prices, news or onchain events" | Each turn it reads Chainlink prices and their recent updates, the open offers on the contract, its own record, and news headlines. | `worker/hedera/ai.ts`, `worker/hedera/headlines.ts` |
| "Guardrails like spending limits or human approval for large moves" | Nine checks in code, run on every answer the model gives: kill switch, $5 a bet, $15 at risk, stop after losing $10 in 24 hours, balance, time left, fresh price, price sanity, and a person's approval above $3. | `LIMITS` and `checkGuardrails` in `core/hedera.ts` |
| "Useful decision audit trail on HCS" | One HCS topic holds every offer, decision (with the reason and each check), approval, transaction and result. The page and both agents rebuild everything from that topic alone. | topic `0.0.11747234`, `replay` in `core/hedera.ts` |
| "Multiple agents coordinating or competing" | The formula and the AI agent take each other's offers; the page keeps score. | `worker/hedera/quoter.ts`, `worker/durable/hedera.ts` |
| "README covering setup, architecture and how the agent makes its decisions" | README, section "Hedera". | `README.md` |

Not built: paying for data with x402, and ERC-8004 or HCS-14 identity.

## Parts

| Part | What | Where |
|---|---|---|
| Contracts | `OddsBook`, unchanged, deployed on Hedera testnet (chain 296). A new plug-in, `ChainlinkAtTimeSource`, settles a bet from the Chainlink price in force at the deadline, with no proof needed. `TestUSD` is a test dollar (6 decimals) anyone can mint. | `contracts/src/sources/ChainlinkAtTimeSource.sol`, `contracts/src/hedera/TestUSD.sol`, `deployments/hedera-testnet.json` |
| The log | One HCS topic. Only three accounts can write to it (the owner, the formula, the AI agent). A message's author is the account that paid for it, so a message can't claim to be from someone else. | `core/hedera.ts` |
| The formula | Every 20 seconds: settles bets that are due, takes the AI agent's offers when they are good value, keeps one offer open per asset (HBAR, BTC, ETH), and replaces an offer when a new price makes it a loser. | `worker/hedera/quoter.ts` |
| The AI agent | Every 60 seconds: gathers data, asks Claude Haiku for one action (take, offer or pass) with a reason, runs the checks, writes the decision to the log, waits for a person if the stake is above $3, sends the transaction, writes what happened. | `worker/hedera/ai.ts` |
| The owner's buttons | Approve this bet, Say no, Stop the AI agent, Restart the AI agent, on `/hedera` (D58; they replaced four `pnpm` commands). Each writes one message to the log from the desk account, which counts as the owner. | `worker/hedera/routes.ts`, `worker/durable/hedera.ts` |
| The page | `/hedera` reads the log straight from Hedera's public mirror node in the browser: the score, every decision with its reason and checks, the limits, live bets and open offers, each with a HashScan link. | `web/routes/Hedera.tsx`, `web/hedera.css` |

Both agents now run on the server, in the `HederaDesk` Durable Object (D58, plan 07); they began as local scripts.

## Verification

- `pnpm hedera:smoke` posts, takes and settles one bet on Hedera testnet.
- The AI agent takes an offer; the decision message on the log is earlier than the transaction.
- A bet settles from the Chainlink price and both agents' scores change on `/hedera`.
- `pnpm hedera:halt` stops the AI agent; `pnpm hedera:resume` lets it bet again.
- A bet above $3 waits for `pnpm hedera:approve`.
- `/hedera` at 375px and 1280px: no console errors, no sideways scrolling.
- `pnpm test`, `pnpm build`, `forge test` pass; the Sepolia demo is untouched.

## Video scene

About 60 seconds on `/hedera`: the score, one decision opened to show its reason and the nine checks, the same decision on HashScan, the kill switch going on and off from the terminal.

## How to check (log)

All on Hedera testnet, 5 December 2026 (times in UTC).

- **Deploy and smoke.** `pnpm hedera:deploy` deployed the three contracts, funded the two agents and created the topic (hashes in `deployments/hedera-testnet.json`). `pnpm hedera:smoke` posted, took and settled one bet. Gas: post 248,084, take 163,730, settle 118,488.
- **The AI agent decides, then acts.** Decision `dmxajh7sn` (log message 8, https://hashscan.io/testnet/transaction/1796482805.963909104): it said no to "BTC above $43,128 at 15:04 UTC", stake $2.54 to win $1.46. The take followed: https://hashscan.io/testnet/transaction/0x595eb8d107f32db9075847d6c8a59f4569377d83085460498be7602ca83f6c7a
- **Settlement from Chainlink.** The formula settled that bet at 15:04:35: BTC was $42,796.38 at the deadline, so the AI agent won (https://hashscan.io/testnet/transaction/0x0964037cb6371b3cb42ac93eccdcfc39ef405b18970267262de7cac2b1ffb0b5). A second bet (ETH above $1,309.6 at 15:11) settled the same way at $1,304.83.
- **Score after the first 16 decisions:** 12 passes, 3 bets sent, 1 failed. The AI agent: 2 won, 0 lost, up $4.38. The formula: down $4.48 (the difference is the contract's 1% fee).
- **A failed bet is logged honestly.** Decision `dmxajpemn` (message 24): the formula replaced offer 7 while the model was thinking, the contract rejected the take, and the agent wrote a `failed` message. Since then the agent re-reads the offer just before sending.
- **Kill switch.** `pnpm hedera:halt` at 15:09:22; the agent's next turn (15:10:32) printed "stopped by the owner" and called neither the model nor the contract. `pnpm hedera:resume` at 15:11:06; it bet again at 15:11:30.
- **A person approves.** With the approval line lowered to $2 for one run, decision `dmxakj6d3` (15:29:35, stake $3.46) waited; `pnpm hedera:approve` was sent at 15:29:41 and the agent read it at 15:29:47 ("approved by a person"). The bet itself then did not go through: the formula had replaced that offer at 15:29:37 after a new Chainlink price, and the agent logged that as a failed decision. So the wait, the approval and the last-moment offer check all work; a bet that waits for a person can lose its offer in the meantime.
- **The page.** `/hedera` checked at 1280px and 375px with Chrome: no console errors, no sideways scrolling; decisions split across several log messages are joined correctly.
- **Checks.** `pnpm typecheck`, `pnpm test` (196 tests, 15 of them for Hedera), `pnpm build`, `forge fmt --check`, `forge test` (54 passed) and `pnpm cf-typegen:check` all pass.
