# Plan 02 · Contracts (S2)

Stage window: Saturday 5 December, 09:30–17:00 IST, in parallel with S1.
Published report: https://plans.georgekm.com/eon-plan-02-contracts-2026-12-05/ (private)

## Goal

`OddsBook` and its plug-ins are written, tested on every money path, checked with Slither, and deployed to Sepolia, with addresses in `deployments/sepolia.json`. S3 can wire the keeper and the UI to them without changing the interface below.

## The design (settled here)

### `OddsBook` (one core, plain, no proxy, never `payable`)

- **Token:** USDC (6 decimals), immutable. All stakes, pools and payouts are in USDC.
- **Offer:** `postOffer(OfferInput)` escrows the offerer's stake. Fields: `source` (allow-listed plug-in), `params` (bytes, decoded by the source), `offererStake`, `takerStake` (both totals; the ratio is the price, shown in money), `expiresAt`, `deadline` (absolute, or 0) and `duration` (used when `deadline` is 0: bet runs `duration` seconds from its start), `challengeTo` (0 = open to anyone; otherwise only that address may take). Returns `offerId`.
- **Take:** `take(offerId, takerAmount)` allows **partial fills**: it creates a bet with `takerAmount` and the proportional slice of the offerer's remaining stake (rounding in the offerer's favour, never leaving dust escrowed without an owner). The bet's `startAt = block.timestamp + 15` (latency guard), `deadline` = the offer's absolute deadline or `startAt + duration`, `sideCloseAt = startAt + (deadline - startAt) / 2`. Reverts after `expiresAt`, when paused, when the pot exceeds `maxPot`, or when `challengeTo` is set and the caller differs.
- **Cancel / replace / expire:** `cancelOffer(offerId)` (offerer, any time) returns the unmatched stake. `replaceOffer(offerId, OfferInput)` does cancel plus post in one transaction (agents re-price every couple of minutes). After expiry anyone may call `expireOffer(offerId)` to return the stake to the offerer.
- **Side bets:** `sideBet(betId, bool onYes, amount)` while `block.timestamp < sideCloseAt` and the bet is live. Pari-mutuel pool per bet: winners share the losing side's pool pro rata, minus the fee. If either side of the pool is empty at settlement, or the bet refunds, side bettors get their stake back. Side bets are **claimed** (`claimSide(betId)`), never pushed, so settlement gas is bounded.
- **Settle:** `settle(betId, bytes proof)` (anyone). Calls `ISettlementSource(source).resolve(params, startAt, deadline, proof)` which returns `Pending | Yes | No | Refund`. `Yes` means the offerer's proposition held (the offerer wins). On `Yes`/`No`: winner gets the pot minus `feeBps` (fee to `treasury`), pushed with a non-reverting transfer; if the transfer fails the amount is credited to `claimable[winner]` (`claim()` withdraws it). On `Refund`: both sides get their stakes back the same way. Then the **record hook** is called (below). `Pending` reverts.
- **Refund path:** `Refund` comes from the source (no valid data inside the grace window, or an exact tie).
- **Owner (deployer) powers, and only these:** `setSource(source, allowed)`, `setPaused(bool)` (blocks new offers, takes and side bets; never settlement or claims), `setMaxPot`, `setFee(feeBps ≤ 300, treasury)`, `setRecordHook`. No function moves escrow or changes a result.
- **Events** (the indexer and event log depend on these): `OfferPosted(offerId, offerer, source, params, offererStake, takerStake, expiresAt, deadline, duration, challengeTo)`, `OfferCancelled(offerId, refund)`, `OfferExpired(offerId, refund)`, `OfferTaken(offerId, betId, taker, offererStake, takerStake, startAt, deadline, sideCloseAt)`, `SideBet(betId, bettor, onYes, amount)`, `BetSettled(betId, outcome, winner, payout, fee)`, `BetRefunded(betId)`, `PayoutClaimable(account, amount)`, `Claimed(account, amount)`, `SideClaimed(betId, bettor, amount)`, `RecordWritten(betId, account)`, `RecordWriteFailed(betId, account)`.
- **Invariant:** USDC held = unmatched offer stakes + live bet pots + unsettled side pools + unclaimed side winnings + `claimable` totals.

### Settlement sources (plug-ins on the allow-list)

Interface: `resolve(bytes params, uint64 startAt, uint64 deadline, bytes proof) returns (Outcome)`. Sources hold no user money. The Pyth fee (1 wei on Sepolia) is paid from a small ETH float each source keeps (`fund()` is payable on the plug-in only; `OddsBook` never takes ETH). Grace window `GRACE` (10 minutes) is a constructor value.

| Source | Templates | Params | Proof | Rule |
|---|---|---|---|---|
| `PythHeadToHeadSource` | head-to-head | `feedA, feedB` | `abi.encode(startUpdate, endUpdate)` | Each update parsed with `parsePriceFeedUpdatesUnique` (start window `[startAt, startAt+GRACE]`, end window `[deadline, deadline+GRACE]`); `Yes` if A's percentage change > B's; equal → `Refund`; no valid end data after `deadline+GRACE` (empty proof) → `Refund`. |
| `PythAtTimeSource` | above/below at the bell, range, moonshot | `feed, kind (Above, Below, Between, UpPct, DownPct), a, b` | `endUpdate`, plus `startUpdate` for the percentage kinds | First update at or after `deadline` (`Unique`). Exactly on the line → `Refund`. No data in grace → `Refund`. |
| `PythTouchSource` | touch (wick), big move | `feed, kind (TouchAbove, TouchBelow, MoveEitherPct), level or bps` | YES: `abi.encode(startUpdate?, touchUpdate)`; NO: empty after `deadline+GRACE` | Touch: any update with `startAt ≤ publishTime ≤ deadline` that crosses the level (`parsePriceFeedUpdates`, not `Unique`). Big move: start price from the first update at or after `startAt`, then a touch on either band. No proof by `deadline+GRACE` → `No`. |

Feed ids and market-hours rules come from the S0 Pyth check (`core/feeds.ts`). Equity and FX templates show "market closed" outside their hours; the demo uses crypto.

### `EnsRecordHook`

- `OddsBook` calls `onSettled(betId, offerer, outcome, offererStake, takerStake)` after paying, inside the same transaction, with a **gas floor**: `require(gasleft() > HOOK_GAS + 30_000)` then `try hook.onSettled{gas: HOOK_GAS}(...)`, emitting `RecordWriteFailed` on failure. The floor makes `eth_estimateGas` size the transaction for a successful write (the trap in `docs/research/ethereum-stack.md` §1.6).
- The hook keeps `{bets, won, lost, refunded, netMicroUsdc}` per offerer address and writes text `odds-record` = `v1 bets=17 won=12 lost=5 net=+31.20` on the offerer's own resolver via `setText(dnsName, "odds-record", value)`. It holds only the `odds-record` setter role on each resolver.
- `link(account, resolver, dnsName)` is called by the network (hook owner) when a name is issued. Unlinked offerers are skipped with `RecordWriteFailed`.

## Steps

1. Pull request (Opus agent, worktree): `contracts/src/OddsBook.sol`, `contracts/src/sources/*.sol`, `contracts/src/hooks/EnsRecordHook.sol`, interfaces, `contracts/test/*`, `contracts/script/Deploy.s.sol`.
2. Tests: offer, take, partial fill, challenge-only take, cancel, expire, replace, side bet (both sides, empty side, after close), settle yes, settle no, refund (tie and no-data), touch proof, big move, head-to-head, `maxPot` cap, pause (settle still works), claim after a failed payout (a token that blocks a recipient), the ENS write under a gas floor (mock resolver that burns gas), invariant test (escrow equals the sum of open stakes), one Sepolia fork test with a real Hermes update and the real ENS resolver from S0.
3. Slither: fix high and medium.
4. Deploy to Sepolia from `sepolia-deployer`; allow-list the three sources; fund each with 0.001 ETH; set the hook; grant the hook the `odds-record` setter role on the house agent's resolver; write addresses to `deployments/sepolia.json`; verify on Etherscan.

## Verification

- `forge test` (all green, gas report), `slither .` (no high or medium).
- On Sepolia: post a 1 USDC offer, take it, settle with a real Hermes update via `cast`, read `odds-record` back through the Universal Resolver.

## Video checkpoint

No UI. The checkpoint is a settled bet on Sepolia Etherscan with the `odds-record` text visible on the ENS name.

## How to check (log)

_(filled in during the stage)_
