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

## v2 (Fable review 1, 5 December)

Redeployed with the same script (D40, D46, D47). Every source has `GRACE` (600 s data window) and `NO_DATA_DELAY` (6 h: empty proofs only after it) and `sideBetsAllowed()` (false for touch). `OddsBook` adds `MIN_TAKE` (0.5 USDC; a take is at least that and leaves nothing or at least that; offers need it on each side), `NoSideBets`, and `settleMany(uint256[] betIds, bytes proof)` (bets sharing source, params, start and deadline; settled ones skipped; one hook call and gas floor per bet). `EnsRecordHook` is owned by the deployer, has a `linker` (the relayer: links only accounts with no link to names nobody uses) and `carryOver(accounts)` (copies what the v1 hook counted since the last carry). Addresses in `deployments/sepolia.json` (v1 under `previous`). Tests: `contracts/test/Hardening.t.sol`. Details and evidence: plan 03, "Fable review 1: actions".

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

Checked 5 December 2026 on branch `s2-contracts`.

**Tests.** `cd contracts && forge test` (CI skips the fork suite when `SEPOLIA_RPC_URL` is not set):

```
Ran 4 test suites: 45 tests passed, 0 failed, 1 skipped (46 total tests)
  OddsBookTest        34 passed   offer, take, partial fill, challenge-only take, cancel, expire, replace,
                                  side bets (both sides, empty side, refund, after close), settle yes/no,
                                  refund (tie, no data), first update at the deadline only, touch, big move,
                                  head-to-head, between/up%/down%, maxPot, pause, fee fixed per bet,
                                  claim after a blocked payout, source float, sources answer only the book
  EnsRecordHookTest    8 passed   record text after win/loss/refund, unlinked skip then sync, resolver revert,
                                  gas floor: smallest succeeding gas limit writes the record (427k with a
                                  250k-gas resolver); one gas less reverts the whole settle
  InvariantTest        3 passed   USDC held == unmatched offers + live pots + side pools held + claimable
                                  (256 runs x 500 calls), plus a fixed walk through every money path
```

`forge test --fork-url $SEPOLIA_RPC_URL --match-contract Fork` (real Pyth, real USDC, real house resolver, real Universal Resolver, Hermes updates for 1796435640 and 1796435580 stored in `contracts/test/fixtures/HermesFixtures.sol`):

```
[PASS] test_fork_atTime_realHermes_writesOddsRecord()   smallest succeeding gas limit 652,979 (local gas schedule);
                                                       UR text(house, odds-record) = "v1 bets=1 won=1 lost=0 net=+0.98"
[PASS] test_fork_atTime_rejectsWrongTimeUpdate()
[PASS] test_fork_touch_realHermes()
```

**Slither** (`cd contracts && slither .`, config in `contracts/slither.config.json`): no high or medium. Left: `timestamp` (deadlines are the product), `reentrancy-benign`/`reentrancy-events` (the allow-listed source call before state writes in `settle`, guarded by `nonReentrant`; the hook's event after its resolver call), `naming-convention` (immutables in upper case).

**Deploy.** `forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC_URL --account sepolia-deployer --password '' --broadcast --slow --gas-estimate-multiplier 1000`. The first attempt ran out of gas: forge sizes transactions from its local simulation, and Sepolia's EIP-8037 made the OddsBook creation cost 20,806,382 gas (local estimate 2.98M). Sepolia accepted that single 20.8M transaction, above the 16.78M per-transaction cap of EIP-7825. All five contracts are verified on Sourcify (exact match).

| Contract | Address | Creation gas on Sepolia |
|---|---|---|
| OddsBook (fee 100 bps, treasury = deployer, maxPot 100 USDC, HOOK_GAS 500,000) | `0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363` | 20,806,382 |
| PythHeadToHeadSource (GRACE 600) | `0xc1DFe7704E205cd22d99A79ecF17523Ad3e2fe0C` | 5,745,809 |
| PythAtTimeSource | `0x3eff6087a021844025F37a78Ba6d88a67193E197` | 6,664,418 |
| PythTouchSource | `0x241ac4Ac3c69FCd025621F1d1aCdAA9FEB9dfEe7` | 6,441,198 |
| EnsRecordHook | `0xD04d463B34ad8edcf60D2b064718B3d22b8CC21e` | 7,946,708 |

Deploy block 12273419. Each source holds 0.001 ETH. The script also linked the house agent (`0x09bF…4d8C`) to its resolver, and `cast send 0x3a16…4789 'grantSetterRoles(bytes,address)' <setText(house,"odds-record","")> 0xD04d…C21e` (tx `0x18912d5c0046968f0990a760ed1d3eac288d81e4dd4234b40ae7ff010af182d9`) gave the hook the `odds-record` role on the house resolver: `roles(keccak("odds-record"), hook) = 16`, and a simulated `setText(house, "class", …)` from the hook reverts.

**Live end to end on Sepolia.** The house key can't sign, so the deployer got a throwaway name: `scripts/ens/create-agent.sh odds-zzcvgh.eth probe 0xB2b6…C30E 7` → `probe.odds-zzcvgh.eth`, resolver `0xf1ad7D5F95f7C5756b3ad750E1d47ebA69154277`.

```
$ cast send 0xf1ad…4277 'grantSetterRoles(bytes,address)' <setText(probe,odds-record,"")> 0xD04d…C21e
  tx 0x69df4fb4a59f263c323b02e6d3db276eb2137a8094e403d345e7a57bb9a84af2 status 1 gasUsed 258544
$ cast send 0xD04d…C21e 'link(address,address,bytes)' 0xB2b6…C30E 0xf1ad…4277 0x0570726f62650b6f6464732d7a7a637667680365746800
  tx 0x9f5ed537f2c66693633163617a90d7507fed1c3d7077724ee9e648f3ab969cd9 status 1 gasUsed 242891
$ cast send <USDC> 'transfer(address,uint256)' <sepolia-relayer> 2000000
  tx 0x97c8e247536b367df001fb79e4cddb68eb0a3706f27c484c27e2a1f77c3d8773 status 1 gasUsed 151779
$ cast send <USDC> 'approve(address,uint256)' 0x2380…a363 1000000          (deployer, then relayer)
  tx 0xd40a8f1551cfc41ea6dd23314961a9319a92765aac225da5beadb07997829e05 / 0x1e3c1a7bdcf97a53fd0a11c17809de07813c8248112d2f9c378fe2b92caf7a2b
# latest ETH/USD 1378.30889306 -> offer "ETH above $1,378 at the bell", 1 USDC vs 1 USDC, 120 s from the take
$ cast send 0x2380…a363 'postOffer((address,bytes,uint256,uint256,uint64,uint64,uint64,address))' "(0x3eff…e197,<params>,1000000,1000000,1796440393,0,120,0x0)"
  tx 0x58173e55146734d528a70badf6ad9a029abc64e7c6107d85881bb8179f80a894 status 1 gasUsed 968653   -> offerId 1
$ cast send 0x2380…a363 'take(uint256,uint256)' 1 1000000                     (as sepolia-relayer)
  tx 0x06fbbe85ff4c5cc52057db74068ea0a58a68cb9a0d7d14d0f2adc453d3de996b status 1 gasUsed 563331   -> betId 1
  startAt 1796440131, deadline 1796440251, sideCloseAt 1796440191
# Hermes /v2/updates/price/1796440251: publish_time 1796440251 (= deadline), price 1382.25510450
$ cast estimate 0x2380…a363 'settle(uint256,bytes)' 1 <abi.encode([], [hermesUpdate])>
  750425
$ cast send 0x2380…a363 'settle(uint256,bytes)' 1 <proof>                     (gas limit from eth_estimateGas)
  tx 0xbcccfa08a482d94aae62b6a96b0bf2611f3325003bb0383a4ed5c4d37cd69704 status 1 gasUsed 585981
  BetSettled(betId 1, Yes, winner deployer, payout 1,980,000, fee 20,000), RecordWritten(1, deployer)
$ cast call 0xeEeE…EeEe 'resolve(bytes,bytes)(bytes,address)' <dns(probe.odds-zzcvgh.eth)> <text(node,"odds-record")>
  odds-record = "v1 bets=1 won=1 lost=0 net=+0.98"
```

The first `odds-record` write on a name went through a transaction sized by `eth_estimateGas`. The settle with that write used 585,981 gas on Sepolia; the estimate (750,425) is higher because the gas floor makes it keep HOOK_GAS + 30,000 in hand before the hook call.
