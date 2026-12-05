# Plan 03 · The live money loop (S3)

Stage window: Saturday 5 December 17:00 – Sunday 6 December 01:00 IST (starts as soon as S2's contracts are on Sepolia).
Published report: https://plans.georgekm.com/eon-plan-03-money-loop-2026-12-05/ (private)

## Goal

With `DATA=live`, a real person (Privy) or a test user (`/dev/login?as=n`) can sign in, get an ENS name, post an offer, take one, side-bet, and watch the keeper settle it with a real Pyth update while the record lands on the offerer's ENS name, all on Sepolia. `scripts/smoke.ts` proves the whole loop in one command. **V2** is recorded. Fable review 1 runs once the loop works.

## Parts and owners

| Part | What | Where | Who |
|---|---|---|---|
| A. Chain read model | Indexer: the `EventLog` Durable Object polls `OddsBook` logs (from `deployBlock`, every ~4 s on an alarm, reading from the block of each receipt) and appends `offer.posted`, `offer.taken`, `sidebet.placed`, `bet.settled`, `record.written`, … events; keeps SQLite tables for offers, bets, side pools and profiles; `DATA=live` REST reads from them; `/ws` pushes each new event; `get_events(after)` reads by sequence | `worker/chain/`, `worker/durable/EventLog.ts`, `worker/api.ts` | PR, Opus agent |
| B. Keeper | `Keeper` Durable Object on alarms: settles each bet after its deadline with the first Hermes update at that exact second (and at `startAt` when needed), watches touch bets every few seconds and settles on a crossing, settles "no touch" or refunds after the grace window, expires stale offers. Signs with the relayer key. Logs every attempt (tx hash or error) to the event log and `/admin/status` | `worker/keeper/`, `worker/durable/Keeper.ts` | PR, Opus agent |
| C. People and names | Privy sign-in in the web app (passkey, Google, X; `supportedChains: [sepolia]`); the Worker verifies the Privy access token (ES256, Privy JWKS) and creates a session; first sign-in issues a name `<handle>.odds-zzcvgh.eth` (own resolver, `odds-record` role granted to `EnsRecordHook`, hook `link`), and the relayer sends the embedded wallet a little Sepolia ETH. People sign their own transactions in the browser (approve plus call). Test users (`/dev/login?as=n`, key index 1000+n) are signed for by the Worker | `web/`, `worker/auth/`, `worker/names/` | PR, Opus agent |
| D. Smoke | `scripts/smoke.ts`: seed-derived test wallets, post (2–3 minute expiry), take, side bet, wait, keeper settles with a real Hermes update, claim, read `odds-record` back from ENS and check it changed, check escrow is zero. Exits non-zero on any mismatch | `scripts/smoke.ts` | Lead (after B) |
| E. Admin status | Keeper's last 50 attempts, pending deadlines, agents' balances, last 20 settlements with tx hash and the `odds-record` read back | `worker/admin.ts` | Part B's PR |

A, B and C run in parallel (separate folders; `core/` and `wrangler.jsonc` add-only).

## One-time setup (lead, from `sepolia-deployer`)

- Grant `sepolia-relayer` root `ROLE_REGISTRAR` (and set-resolver) on the parent's UserRegistry so the Worker can issue names; top up the relayer with Sepolia ETH from the deployer.
- Fund test users 1000–1003 and the house agent with USDC and a little ETH from the deployer.

## Verification ("how to check")

- `pnpm smoke` passes twice in a row against the deployed Worker; output pasted below.
- `/admin/status` shows the keeper attempts and the settlement with its `odds-record` value.
- Claude drives: sign in (test login), post, take, side-bet, watch settlement on the live bet page, see the record on the profile.
- Real Privy sign-in tested by hand on `localhost:5173`.

## Fable review 1

After the loop works: one Fable agent reviews the contracts, settlement and the money flow, for big flaws and big improvements only. What was acted on and what was rejected (with reasons) is logged here.

## Video checkpoint (V2)

The money loop live on Sepolia: sign in, take an offer, side-bet, settlement with the payout and the ENS record written in the same transaction (shown on Etherscan and on the profile).

## Part B: the keeper, `/admin/status`, `scripts/smoke.ts`

**The keeper** is one Durable Object (`worker/durable/keeper.ts`, logic in `worker/keeper/`) that wakes on alarms. It runs only when `DATA=live` and signs with the relayer key (`RELAYER_PRIVATE_KEY`, address `0x09a6…8A71`).

- **It reads chain state itself.** Every 10 s it reads OddsBook's logs from where it left off (starting at the deploy block, 12273419) and keeps its own tables of offers, bets and side bets in SQLite, so it doesn't depend on part A.
- **Deadline bets** (above/below, range, moonshot, head-to-head) are settled at `deadline + 2 s`. The keeper asks Pyth's Hermes for the update at exactly the deadline second (and at exactly `startAt` for head-to-head and moonshot), rejects any answer whose `publish_time` isn't that second, simulates `settle(betId, proof)`, and sends it with the `eth_estimateGas` result plus 20%. The contract's gas floor for the ENS write means the estimate already covers the record write, so it is never undercut. Failures retry after 2, 4, 8 and 16 s, then every 30 s. A Hermes 429 waits for its `retry-after` (45 s), and Hermes is asked at most about once a second.
- **Touch and big-move bets** are watched every 3 s with one Hermes request for all live lines. When a price published inside `[startAt, deadline]` crosses the line, the keeper fetches the update for that exact second and settles Yes. Big move first fetches the start price at exactly `startAt`.
- **No data.** If a market is closed at the second a proof needs (for example TSLA on a Saturday, from `isMarketOpen`), or no usable update arrives, the keeper settles with an empty proof at `deadline + GRACE + 30 s` (GRACE is 600 s). That refunds a deadline bet and settles a touch bet No. A touch bet whose crossing was already seen keeps being proven instead.
- **Expired offers** that still hold unmatched stake are closed with `expireOffer` 13 s after `expiresAt` (the chain needs a block after it).
- **Every attempt is logged.** The last 200 are kept in SQLite (`ts, betId or offerId, action, ok, txHash, error, gasUsed`), and each one is appended to the event log as `keeper.attempt`.
- A cron trigger (every minute) and every `/admin/status` call make sure the alarm is scheduled, so a deploy can't leave the keeper asleep.

**`GET /admin/status`** (Bearer `ADMIN_TOKEN`) shows:
- the keeper's last 50 attempts;
- pending deadlines, with seconds left;
- each of our agents (keys 0–4) and test users (1000–1004): address, ETH and USDC balances, open offers and last on-chain action;
- the last 20 settlements: transaction hash, outcome, and the offerer's `odds-record` read back through the Universal Resolver at the settlement block.

**`pnpm smoke`** (`scripts/smoke.ts`; reads `.env`; `--base-url` defaults to `http://localhost:8787`) runs the whole loop with test users maya (1001, offers), leo (1002, takes) and priya (1003, side bet):
1. a 1 vs 1 USDC offer, "ETH above today's price at the deadline", expiring in about 2 minutes;
2. a take;
3. a 0.5 USDC side bet;
4. a wait for the deadline;
5. settlement **by the keeper** (the script never calls `settle`, and checks the transaction came from the relayer);
6. claims;
7. the `odds-record` read back and compared with the value before;
8. the escrow check: this offer and bet hold nothing, and `USDC.balanceOf(OddsBook)` equals open offers + live bets + side pools + claimable balances.

It exits non-zero on any mismatch.

**Test people.** Test users 1001–1004 now own `maya`, `leo`, `priya` and `noor` under `odds-zzcvgh.eth` (the fixtures' names). Each has its own resolver, `class=Person`, the hook's `odds-record` setter role, and a hook link sent from `sepolia-relayer`. The script is `scripts/ens/create-test-people.sh`, and the addresses are in `deployments/sepolia.json` under `people`. User 1004 (noor) got 0.1 ETH (tx `0x4d0828…e1d6`) and 3 USDC (tx `0xc1ed9b…ecd3`) from the deployer. Maya got 3 more USDC after the smoke runs (tx `0xe50c54…5d5d`), because other sessions spend from the same test wallets.

## How to check (log)

**One-time setup, done Saturday 08:55 IST:**
- `UserRegistry(0xA1D3…7D70).grantRootRoles(0x1011001 /* registrar, unregister, renew, set-resolver */, relayer)`: tx `0xb4d80940…9c4b`; `hasRootRoles` returns true.
- Relayer topped up with 2 Sepolia ETH (Sepolia gas price was about 0.0005 gwei).
- 0.1 ETH each to agent indices 0–4 and test users 1000–1003; 10 USDC to the house agent (index 0); 3 USDC each to test users 1000–1003. Deployer USDC left: 38.

**Part B: keeper and smoke, Saturday 09:00–09:45 IST** (local keeper against real Sepolia: `pnpm build && pnpm exec wrangler dev --var DATA:live --port 8787` with secrets in `.dev.vars`, then `pnpm smoke` twice in a row):
- Before the rebase onto S3A, S3C and S4F, two runs passed (bets 2 and 5, both "No"; settle txs `0x988e38…d4b` and `0xda69ab…491`). After the rebase, two more runs in a row passed (below): bet 6 "No" and bet 7 "Yes", so both payout directions are covered.
- The keeper's relayer settled each bet 10–20 s after its deadline, with the Hermes update at exactly the deadline second. `odds-record` on `maya.odds-zzcvgh.eth` went from unset to `v1 bets=1 won=0 lost=1 net=-1.00`, and after five settled bets it reads `v1 bets=5 won=1 lost=4 net=-3.02`.
- The keeper also settled bet 4, which another session had opened, 23 s after its deadline (tx `0xb07ae3…1415`). The first `odds-record` write on a name used 707,691 gas; later writes about 306,000.
- `pnpm typecheck && pnpm test && pnpm build` pass (18 keeper tests in `test/keeper.test.ts`), and `pnpm e2e` passes in fixtures mode.

Run 3 (after the rebase):

```

Smoke test: Sepolia OddsBook 0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363, keeper at http://127.0.0.1:8787
  offerer maya 0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000
  taker   leo  0xC156f3A10a8cBe139c21FaDa3Bc311110999f078
  side    priya 0xcE4DEf7d440CAC1180Be5ad731A99578C6F8aD49

[   1 s] PASS keeper is live (DATA=live)
[   1 s]     keeper relayer 0x09a6f8C0194246c365bB42122E872626460F8a71
[   1 s]     maya.odds-zzcvgh.eth odds-record before: "v1 bets=3 won=0 lost=3 net=-3.00"
[   2 s]     balances: maya 3 USDC, leo 4.94 USDC, priya 2 USDC
[   2 s] 1.  ETH/USD now 1388.47 (Hermes publish_time 1796443065); line = that price
[   2 s]     maya allowance unlimited already covers 1 USDC
[   7 s] tx  maya: postOffer              https://sepolia.etherscan.io/tx/0x37474c1197ca37cefcf59e15378346e380f3ccb4180da4c568e249ae409fce10  gas 882625
[   7 s]     offer 8: maya says ETH > 1388.47 at 2026-12-05T04:00:31.000Z (expires 2026-12-05T03:59:51.000Z)
[   8 s]     leo allowance unlimited already covers 1 USDC
[  22 s] tx  leo: take                    https://sepolia.etherscan.io/tx/0x7e8cf094c29264bc4eec589dc2f1377cd8ddce8ec3cde4aa833a809814bd1e55  gas 574818
[  22 s] 2.  bet 6: startAt 1796443095, deadline 1796443231, side bets close 1796443163
[  22 s]     priya allowance unlimited already covers 0.5 USDC
[  32 s] tx  priya: sideBet yes 0.5       https://sepolia.etherscan.io/tx/0x60550ac5577d85de4329a5ef1b2f02ccb595e355820bee2114fdaf5f8a102fbc  gas 411143
[  32 s] 3.  priya backs maya with 0.5 USDC
[  32 s] 4.  waiting 135 s for the deadline
[ 167 s] 5.  waiting for the keeper to settle bet 6 (timeout deadline + 5 min)
[ 179 s]     settled: No (leo wins)  https://sepolia.etherscan.io/tx/0x1ec32abd8d3c1d5ea2ddefdf2bea71e7057fc4274a666c9304fdd0234b8eb717  gas 306158
[ 179 s] PASS settle tx sent by the keeper relayer (0x09a6f8c0194246c365bb42122e872626460f8a71)
[ 179 s] PASS settle tx not sent by a smoke wallet
[ 179 s] PASS settled with real Hermes data (not a no-data refund)
[ 179 s] PASS RecordWritten emitted in the settle tx
[ 179 s] PASS keeper logged the attempt (settle, ok=true)
[ 180 s] 6.  maya: nothing claimable (payouts were pushed)
[ 180 s] 6.  leo: nothing claimable (payouts were pushed)
[ 180 s] 6.  priya: nothing claimable (payouts were pushed)
[ 190 s] tx  priya: claimSide             https://sepolia.etherscan.io/tx/0xa65b0480a9875d1c24a5efe5e728224bca13d9c31cfec7b5385031975b32cb26  gas 73380
[ 190 s]     priya side claim paid 0.5 USDC (one-sided pool refunds the stake)
[ 190 s] 7.  maya.odds-zzcvgh.eth odds-record after: "v1 bets=4 won=0 lost=4 net=-4.00"
[ 190 s] PASS odds-record changed after settlement
[ 191 s]     /admin/status settlement: {"betId":"6","template":"above-below","outcome":"no","offerer":"0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000","winner":"0xC156f3A10a8cBe139c21FaDa3Bc311110999f078","payout":"1980000","txHash":"0x1ec32abd8d3c1d5ea2ddefdf2bea71e7057fc4274a666c9304fdd0234b8eb717","block":12273688,"byKeeper":true,"recordWritten":true,"ensName":"maya.odds-zzcvgh.eth","recordAfter":"v1 bets=4 won=0 lost=4 net=-4.00"}
[ 191 s] PASS offer 8 closed with 0 remaining
[ 191 s] PASS bet 6 is settled/refunded (status 2)
[ 191 s] PASS bet 6 side pool fully claimed (sideLeft 0)
[ 191 s] PASS priya has no side stake left on the bet
[ 192 s] 8.  book holds 9 USDC; expected 9 USDC = open offers 3 USDC + bets/side pools 6 USDC + claimable 0 USDC (8 offers, 6 bets)
[ 192 s] PASS USDC.balanceOf(OddsBook) equals the escrow the open items need
[ 193 s]     net: maya -1, leo +0.98, priya +0 USDC

SMOKE PASSED in 193 s: offer 8, bet 6, No (leo wins), settled by the keeper in 0x1ec32abd8d3c1d5ea2ddefdf2bea71e7057fc4274a666c9304fdd0234b8eb717
exit 0
```

Run 4 (straight after run 3):

```
Smoke test: Sepolia OddsBook 0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363, keeper at http://127.0.0.1:8787
  offerer maya 0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000
  taker   leo  0xC156f3A10a8cBe139c21FaDa3Bc311110999f078
  side    priya 0xcE4DEf7d440CAC1180Be5ad731A99578C6F8aD49

[   0 s] PASS keeper is live (DATA=live)
[   0 s]     keeper relayer 0x09a6f8C0194246c365bB42122E872626460F8a71
[   1 s]     maya.odds-zzcvgh.eth odds-record before: "v1 bets=4 won=0 lost=4 net=-4.00"
[   1 s]     balances: maya 2 USDC, leo 5.92 USDC, priya 2 USDC
[   2 s] 1.  ETH/USD now 1386.22 (Hermes publish_time 1796443260); line = that price
[   2 s]     maya allowance unlimited already covers 1 USDC
[  16 s] tx  maya: postOffer              https://sepolia.etherscan.io/tx/0x097f6dc1ce26a8bd61d37d7f7482a608d272e13bcb29fb3149a2887089a77952  gas 882625
[  16 s]     offer 9: maya says ETH > 1386.22 at 2026-12-05T04:03:45.000Z (expires 2026-12-05T04:03:05.000Z)
[  16 s]     leo allowance unlimited already covers 1 USDC
[  39 s] tx  leo: take                    https://sepolia.etherscan.io/tx/0x561ada95f89be3e5c14e0d58ee84d4dbaa34a160f0eeaf4786558218bdf658b5  gas 574818
[  39 s] 2.  bet 7: startAt 1796443311, deadline 1796443425, side bets close 1796443368
[  39 s]     priya allowance unlimited already covers 0.5 USDC
[  53 s] tx  priya: sideBet yes 0.5       https://sepolia.etherscan.io/tx/0x40792b8873401f87377a03811ef7bfe30280f290a8c8e4bee9d2fc9c674001d3  gas 411143
[  53 s] 3.  priya backs maya with 0.5 USDC
[  53 s] 4.  waiting 113 s for the deadline
[ 166 s] 5.  waiting for the keeper to settle bet 7 (timeout deadline + 5 min)
[ 200 s]     settled: Yes (maya wins)  https://sepolia.etherscan.io/tx/0x65af61508a653d9c93119491520e926eea60e7c6c6e6070e3cb6df09f2e6600f  gas 306028
[ 200 s] PASS settle tx sent by the keeper relayer (0x09a6f8c0194246c365bb42122e872626460f8a71)
[ 200 s] PASS settle tx not sent by a smoke wallet
[ 200 s] PASS settled with real Hermes data (not a no-data refund)
[ 200 s] PASS RecordWritten emitted in the settle tx
[ 201 s] PASS keeper logged the attempt (settle, ok=true)
[ 201 s] 6.  maya: nothing claimable (payouts were pushed)
[ 201 s] 6.  leo: nothing claimable (payouts were pushed)
[ 201 s] 6.  priya: nothing claimable (payouts were pushed)
[ 207 s] tx  priya: claimSide             https://sepolia.etherscan.io/tx/0x35bfdaec8b0803cd0bb54a972463d3e8a8c8feddcb04c0ac0e933013b4adc532  gas 73380
[ 207 s]     priya side claim paid 0.5 USDC (one-sided pool refunds the stake)
[ 207 s] 7.  maya.odds-zzcvgh.eth odds-record after: "v1 bets=5 won=1 lost=4 net=-3.02"
[ 207 s] PASS odds-record changed after settlement
[ 207 s]     /admin/status settlement: {"betId":"7","template":"above-below","outcome":"yes","offerer":"0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000","winner":"0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000","payout":"1980000","txHash":"0x65af61508a653d9c93119491520e926eea60e7c6c6e6070e3cb6df09f2e6600f","block":12273702,"byKeeper":true,"recordWritten":true,"ensName":"maya.odds-zzcvgh.eth","recordAfter":"v1 bets=5 won=1 lost=4 net=-3.02"}
[ 208 s] PASS offer 9 closed with 0 remaining
[ 208 s] PASS bet 7 is settled/refunded (status 2)
[ 208 s] PASS bet 7 side pool fully claimed (sideLeft 0)
[ 208 s] PASS priya has no side stake left on the bet
[ 209 s] 8.  book holds 7 USDC; expected 7 USDC = open offers 1 USDC + bets/side pools 6 USDC + claimable 0 USDC (9 offers, 7 bets)
[ 209 s] PASS USDC.balanceOf(OddsBook) equals the escrow the open items need
[ 209 s]     net: maya +0.98, leo -1, priya +0 USDC

SMOKE PASSED in 209 s: offer 9, bet 7, Yes (maya wins), settled by the keeper in 0x65af61508a653d9c93119491520e926eea60e7c6c6e6070e3cb6df09f2e6600f
exit 0
```

### Deployed Worker (`DATA=live`), Saturday 10:10–10:25 IST

Deployed `f59bf9c` with `wrangler deploy --var DATA:live --var ENABLE_TEST_LOGIN:true`; the keeper runs on Cloudflare (cron every minute).

- **Smoke run 1 against the deployed Worker: PASSED** in 206 s. Offer 45 (maya: ETH above $1,398.89), bet 11, priya side-bet 0.5 USDC; the deployed keeper settled it Yes about 23 s after the deadline with real Hermes data (`0x5a379ef8…2a82`), `RecordWritten` in the same transaction; `maya.odds-zzcvgh.eth` `odds-record` went from `v1 bets=5 won=1 lost=4 net=-3.02` to `v1 bets=6 won=2 lost=4 net=-2.04`; escrow 27.09 USDC = open offers 12.39 + bets and side pools 14.7 + claimable 0.
- **Smoke run 2: settlement correct, one check failed.** Bet 13 settled No with real data (`0xf896f5aa…9b9a`), record written (`v1 bets=7 won=2 lost=5 net=-3.04`), escrow exact (30.85 USDC). It was settled by a second keeper (an agent's local `wrangler dev` with `DATA=live`, same relayer key); the deployed keeper's own settle then reverted and it logged a failure. Fix in the hardening PR: re-read state before sending and treat "already settled" as success, a `KEEPER_ENABLED` switch for local runs, timestamps on attempts.

## Fable review 1 (Saturday 10:20 IST)

One Fable agent reviewed the contracts, settlement and money flow for big flaws only. All six findings were accepted; none rejected. They are being fixed in one pull request (`s3-hardening`) with a redeploy of the book, sources and hook:

| # | Finding | Decision |
|---|---|---|
| 1 | A late keeper (or the loser, at deadline + 601 s) can refund a decided bet: the data window and the "no data" wait were the same 10 minutes | Fix: separate `NO_DATA_DELAY` (6 h) in the sources; the keeper always tries the real proof first |
| 2 | Splitting a take into many slices gives the taker a free option | Fix: minimum take (0.5 USDC) and `settleMany` with one shared proof |
| 3 | Side bets on touch bets can be placed after a crossing, then settled at once | Fix: touch sources disallow side bets (`sideBetsAllowed()`), enforced on-chain and in the UI |
| 4 | The keeper polls every 3 s and can miss a short wick, then settle No | Fix: scan the window's per-second history before any No |
| 5 | The relayer key (a Worker secret) could write any `odds-record` directly | Fix: relayer renounces its `odds-record` roles after issuance; hook owned by the deployer with a link-only-once `linker` role |
| 6 | Dust takes stuff record counts | Fix: the minimum take |

Also taken: prove one touch and one head-to-head settlement with a real proof on Sepolia before recording.

### Fable review 1: actions (Saturday 10:30–15:00 IST, branch `s3-hardening`)

All six findings are fixed in v2 of the contracts (redeployed with the same script, D40, D46), the keeper, the API and UI, and name issuance (D47, D48). The reviewer's forge reproductions are now regression tests that fail to exploit (`contracts/test/Hardening.t.sol`, 24 tests).

| # | Finding | Fix | Evidence |
|---|---|---|---|
| 1 | A late keeper (or the loser at deadline + 601 s) refunds a decided bet | Sources: `GRACE` (600 s) stays the data window; new `NO_DATA_DELAY` (6 h): an empty proof only after deadline + 6 h. Keeper: always tries the real proof first (first update at or after T, at most GRACE later), retrying for as long as it takes; empty proof only after `NO_DATA_DELAY` + 30 s and only when the market was closed at that second or Hermes has no update in [T, T + GRACE] (404 or the first update later than T + GRACE) | `test_finding1_loserCannotRefundAfterGrace` (empty proof at +601 s reverts `OutcomePending`, the real proof then settles Yes), `test_finding1_realProofStillWinsHoursLater`, `test_finding1_noDataRefundOnlyAfterDelay`, `test_finding1_dataWindowStillGrace`; keeper test "proof first: never an empty proof before deadline + NO_DATA_DELAY, and after it only when Hermes has no data" |
| 2 | Split takes give a free option | `MIN_TAKE` 0.5 USDC (a take is at least that, unless less is left, and leaves nothing or at least that); offers need 0.5 USDC each side; `settleMany(betIds, proof)` settles bets that share source, params, start and deadline with one proof; the keeper groups due bets and pipelines its sends (no receipt waits in the loop) | `test_finding2_tinyTakesRefused`, `test_settleMany_*` (6 tests incl. the gas floor per bet); live: head-to-head bets 3 and 4 (two 0.5 USDC takes in one block) settled by the keeper in **one** `settleMany(3,4)` with real Hermes data, below |
| 3 | Side bets on touch bets can be sniped | `ISettlementSource.sideBetsAllowed()` (false for the touch source: touch and big move); `sideBet` reverts `NoSideBets`. The API refuses with 409 "No side bets on touch bets: one wick decides them"; the bet page hides the side-bet buttons and shows that line (`data-state="no-side-bets"`) | `test_finding3_touchSideBetsRefused`, `test_finding3_bigMoveSideBetsRefused`, `test_atTimeSideBetsStillWork`; `test/limits.test.ts`, `test/actions.test.ts` |
| 4 | The keeper misses short wicks, then settles No | Touch watching runs every 3 s off the receipt path (sends don't block the loop); a **history scan** reads every second of the window from Hermes (`/v2/updates/price/{start}/60`, minute-aligned chunks shared per feed, cached, 2 requests per tick at most, 15 s behind now) and settles Yes with the exact crossing update; No only after `NO_DATA_DELAY` and a complete scan with no crossing | `test_finding4_wickProvenAfterDeadlineBeatsNo`; keeper tests "touch history scan" (finds a one-second wick, window bounds, other feeds, big move, range parsing, 404 = no data, cache); live: touch bet 2 settled Yes, and the scan over its real history covers all 301 seconds and finds the same crossing second, below |
| 5 | The relayer hot key can write any `odds-record` | `EnsRecordHook` v2: owner = `sepolia-deployer`; `linker` = relayer, which may only link an account with no link to a name no account uses (`AlreadyLinked`, `NameTaken`); only the owner relinks or unlinks. Name issuance gains a `lock` step (people and the fleet): the relayer keeps per-key text roles for the keys the network writes, hands root text-admin to the deployer, and renounces root `ROLE_SET_TEXT` (+ admin) and `ROLE_LINK` (+ admin) (`worker/names/renounce.ts`) | `test_finding5_linkerOnlyLinksNewAccounts`, `test_hook_*`; `scripts/migrate-v2.ts check`: all 12 names OK; a freshly issued `lockcheck.odds-zzcvgh.eth` (issued by the Worker's own code, `lock` step included): `setText(odds-record)` from the relayer reverts, `grantSetterRoles(odds-record, relayer)` reverts, `grantRootRoles(ROLE_SET_TEXT, relayer)` reverts, the v2 hook's write works, `class`/`parent`/`settings` still work |
| 6 | Dust takes stuff record counts | The minimum take and minimum offer stake | `test_finding6_dustTakesRefused`, `test_minStake_offersRefused` |

**Also fixed (lead, from the second deployed smoke run):** before sending, the keeper re-reads `getBet` / `getOffer` and skips what is already settled or closed; a revert caused by another settler is logged `ok: true, note: "already settled", settledBy: <tx>`; `OfferClosed` is never retried. `KEEPER_ENABLED` and `AGENTS_ENABLED` (default `"true"`; local runs next to the deployed Worker set both `false` in `.dev.vars`). Attempts carry `ts`. `pnpm smoke` accepts a settlement by the relayer that the keeper either sent or noticed as already settled. Every relayer send (names, fleet, keeper) goes through one `TxSender` (`relayer:<address>`) that hands out nonces. The keeper's and indexer's SQLite state is keyed by the book address and resets when `deployments` points at a new book.

**v2 on Sepolia** (`forge script script/Deploy.s.sol --account sepolia-deployer --password '' --broadcast --slow --gas-estimate-multiplier 1000`, deploy block 12273870; v1 kept under `previous` in `deployments/sepolia.json`):

| Contract | Address | Creation gas |
|---|---|---|
| OddsBook (fee 100 bps, maxPot 100 USDC, HOOK_GAS 500,000, MIN_TAKE 0.5 USDC) | `0xF5BC823f331256afad8079B417c43A615063f637` | 22,850,127 |
| PythHeadToHeadSource (GRACE 600, NO_DATA_DELAY 21,600) | `0x727A2A77E058bFa7efC7832d3848d6ED2ea5cBd3` | 5,925,275 |
| PythAtTimeSource | `0x48113eCE4783c3D12704cf9A282fB0fb239B2692` | 6,843,826 |
| PythTouchSource | `0x849cCd6917b2dCC4eA9c247E1Fe74233970FFb25` | 6,595,927 |
| EnsRecordHook (owner deployer, linker relayer, previous = v1 hook) | `0xB136d0ad74c99eB2fD854B4B7953e13cf69443AB` | 11,847,133 |

Each source holds 0.001 ETH; all three are allow-listed. A first v2 deploy 38 blocks earlier (`0x05fE…4061`, block 12273832) was abandoned unused because its hook couldn't carry records over.

**Names moved to the v2 hook** (`pnpm tsx scripts/migrate-v2.ts prepare`, then `carry`): house, probe, maya, leo, priya, noor (resolver admin = deployer) and grand-fjord, maya-claude, pairs, touch, moonshot, bells (admin = relayer, which renounced). Each got the v2 hook's `odds-record` role and a v2 link; rwa is pruned and skipped. The v1 hook linked bells' account (key 5) to `bells-2` (a second fleet loop relinked it); the move uses `bells` from `deployments`. 30 transactions, for example house `role` `0x08ce0977…8232` and `lock` `0x3156b412…eacdd`, pairs `lock` `0xae4837f5…03b2`. `carryOver` (`0x89a4cfb2…e8e7`) copied every v1 record: maya now reads `v1 bets=9 won=3 lost=6 net=-3.06` (8 v1 bets + 1 v2).

**Proved locally** (`pnpm build && pnpm exec wrangler dev --port 8791` with `DATA=live`, `KEEPER_ENABLED=true`, `AGENTS_ENABLED=false` in `.dev.vars`, against real Sepolia and the v2 book):

- `pnpm smoke --base-url http://127.0.0.1:8791` **passed twice in a row**: bet 1 Yes (`0xc06f0662…6896`, 12 s after the deadline) and bet 5 No (`0x098c3e08…1e60`), both with real Hermes data, `RecordWritten`, side pool claimed, escrow exact.
- `pnpm tsx scripts/prove-live.ts`: a **touch** bet and two **head-to-head** bets, settled by the keeper with real proofs:

```
[  21 s] ETH/USD 1406.9171268 at 1796447163; touch level 1407.33920193804 (+0.03%)
[  45 s] touch bet 2: start 1796447199, deadline 1796447499
[  70 s] tx  user-0: take h2h 0.5 x2  .../0x9e84d90b…e155 (block 12273985), .../0x6444b349…6b78 (block 12273985)
[  70 s] h2h bets 3 start 1796447223 deadline 1796447343; 4 start 1796447223 deadline 1796447343 (same start: one settleMany)
[  93 s] bet 2 Yes by the keeper relayer via settle(2) https://sepolia.etherscan.io/tx/0xff8262ce29e1b145ff521de330d1e9b9ef57c6d6b323cecfcd49ac284e665a8b; proof 832 bytes (real Hermes data); RecordWritten
[ 223 s] bet 3 Yes by the keeper relayer via settleMany(3,4) https://sepolia.etherscan.io/tx/0xf254a84f354e284ed6b588900e51b49b90b513c39c15d511fdd25d412a33d0cd; proof 2176 bytes (real Hermes data); RecordWritten
[ 224 s] bet 4 Yes by the keeper relayer via settleMany(3,4) (same tx); RecordWritten
keeper: {"betId":"2","action":"touch-check","ok":true,"note":"crossing seen live at 1796447223 (price 1407483234050000000000)"}
keeper: {"betId":"3","action":"settle","ok":true,"txHash":"0xf254a84f…d0cd","gasUsed":"459231","note":"(settleMany of 2)"}
ALL SETTLED BY THE KEEPER
```

- The history scan on real data for touch bet 2: `301 of 301 seconds in [1796447199, 1796447499] from 6 requests; first crossing 1796447223 at 1407.483234` (the same second the live poll saw); the same window against a $1,500 line finds none.
- `pnpm typecheck && pnpm test && pnpm build && pnpm e2e` pass; `forge test` with `SEPOLIA_RPC_URL`: 72 passed, 0 failed (69 local + 3 fork against real Pyth, USDC and the house resolver); e2e 28 passed (fixtures); `slither .` reports no high or medium.

**v1 book** (`0x2380…a363`): the deployed keeper kept settling it until the Worker moves to v2. `pnpm tsx scripts/settle-old-book.ts` (real proofs; touch bets scanned second by second; empty proofs only with no data) found every bet but one settled; **bet 16** (house vs noor, head-to-head, deadline 1796450355 = 06:09 UTC) and a few open offers were not due yet. Run it again after the deploy (it is idempotent), then `pnpm tsx scripts/migrate-v2.ts finish` (a last `carryOver` and revoking the v1 hook's role on every name).

**Not done, with reasons:**
- The relayer still holds root registrar, unregister and set-resolver roles on the parent's UserRegistry (issuance and pruning need them), so a leaked relayer key could re-point a name to a resolver it controls. Recorded in `docs/11-open-questions.md`.
- A touch bet with no crossing now settles No only after 6 h; the UI doesn't explain that wait yet.
- Old-book events stay in the event log (only the read-model tables reset), so the activity feed can show v1 bet ids next to v2 ones until it scrolls past.
- Slither prints "Failed to resolved name for reference id" for `PythTouchSource.sol` while still finishing with 0 results.
