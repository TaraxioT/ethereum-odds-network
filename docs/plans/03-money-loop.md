# Plan 03 · The money loop on Sepolia

S3 makes the Worker run on real chain data (`DATA=live`). It has three parts: A, the indexer and live REST reads; B, the keeper, `/admin/status` and the smoke test; C, sign-in, names and write endpoints. This file starts with part B. Parts A and C add their own sections.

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

Local keeper against real Sepolia, 5 December 2026: `pnpm build && pnpm exec wrangler dev --var DATA:live --port 8787` (secrets in `.dev.vars`), then `pnpm smoke` twice in a row. Both passed; each bet was settled by the keeper about 15 s after its deadline, with the Hermes update at exactly the deadline second, and `odds-record` on `maya.odds-zzcvgh.eth` went from unset to `v1 bets=1 won=0 lost=1 net=-1.00` to `v1 bets=2 won=0 lost=2 net=-2.00`. The same keeper also settled bet 4, which another session had opened (maya vs leo), 23 s after its deadline (tx `0xb07ae3…1415`, gas 306,131; the first `odds-record` write on a name costs more, 707,691 in run 1). `pnpm typecheck && pnpm test && pnpm build` pass (62 tests, 18 of them for the keeper in `test/keeper.test.ts`), and `pnpm e2e` passes in fixtures mode (28 tests).

Run 1:

```
Smoke test: Sepolia OddsBook 0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363, keeper at http://localhost:8787
  offerer maya 0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000
  taker   leo  0xC156f3A10a8cBe139c21FaDa3Bc311110999f078
  side    priya 0xcE4DEf7d440CAC1180Be5ad731A99578C6F8aD49

[   1 s] PASS keeper is live (DATA=live)
[   1 s]     keeper relayer 0x09a6f8C0194246c365bB42122E872626460F8a71
[   1 s]     maya.odds-zzcvgh.eth odds-record before: null
[   2 s]     balances: maya 3 USDC, leo 3 USDC, priya 3 USDC
[   2 s] 1.  ETH/USD now 1394.15 (Hermes publish_time 1796441508); line = that price
[  16 s] tx  maya: approve 1 USDC         https://sepolia.etherscan.io/tx/0x7b55aeb2827ae1d13ee217b920b3be8dc24335f5bf5a1ce8171f6272713ce943  gas 137757
[  31 s] tx  maya: postOffer              https://sepolia.etherscan.io/tx/0xbfa2fb8963c48804de851734b0daa616af26b468febdb58a2f3b2534c70184d7  gas 968929
[  31 s]     offer 2: maya says ETH > 1394.15 at 2026-12-05T03:34:48.000Z (expires 2026-12-05T03:34:08.000Z)
[  54 s] tx  leo: approve 1 USDC          https://sepolia.etherscan.io/tx/0xd7c7cd4538231aec5585f9f5930f206d53a8adfee83f1ff3ab50ecff27976293  gas 137757
[  64 s] tx  leo: take                    https://sepolia.etherscan.io/tx/0x62391d1cc99af68c31cedb00549fc699ff8d55dad9420be5bdc350228d1ddf16  gas 563202
[  64 s] 2.  bet 2: startAt 1796441583, deadline 1796441688, side bets close 1796441635
[  78 s] tx  priya: approve 0.5 USDC      https://sepolia.etherscan.io/tx/0x7ee0e6990ff662e75b6bc91a195dc5f31c7ecbab399d09e4c3625bb6de8ddb80  gas 137757
[  88 s] tx  priya: sideBet yes 0.5       https://sepolia.etherscan.io/tx/0x95ab9fb0014219b85c6a9c187c3584a18d3ad3019f91b1507af4bf75771785e6  gas 399527
[  88 s] 3.  priya backs maya with 0.5 USDC
[  88 s] 4.  waiting 94 s for the deadline
[ 181 s] 5.  waiting for the keeper to settle bet 2 (timeout deadline + 5 min)
[ 199 s]     settled: No (leo wins)  https://sepolia.etherscan.io/tx/0x988e38c464a334df6c3192658ea54f7d7b9101ee70724ec143210f95c7484d4b  gas 707691
[ 199 s] PASS settle tx sent by the keeper relayer (0x09a6f8c0194246c365bb42122e872626460f8a71)
[ 199 s] PASS settle tx not sent by a smoke wallet
[ 199 s] PASS settled with real Hermes data (not a no-data refund)
[ 199 s] PASS RecordWritten emitted in the settle tx
[ 199 s] PASS keeper logged the attempt (settle, ok=true)
[ 199 s] 6.  maya: nothing claimable (payouts were pushed)
[ 199 s] 6.  leo: nothing claimable (payouts were pushed)
[ 200 s] 6.  priya: nothing claimable (payouts were pushed)
[ 210 s] tx  priya: claimSide             https://sepolia.etherscan.io/tx/0xcf836ca5a2a59b7c862110c4174a679dd2f737fedbfe1467121ea2b687c4b601  gas 73380
[ 210 s]     priya side claim paid 0.5 USDC (one-sided pool refunds the stake)
[ 210 s] 7.  maya.odds-zzcvgh.eth odds-record after: "v1 bets=1 won=0 lost=1 net=-1.00"
[ 210 s] PASS odds-record changed after settlement
[ 210 s]     /admin/status settlement: {"betId":"2","template":"above-below","outcome":"no","offerer":"0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000","winner":"0xC156f3A10a8cBe139c21FaDa3Bc311110999f078","payout":"1980000","txHash":"0x988e38c464a334df6c3192658ea54f7d7b9101ee70724ec143210f95c7484d4b","block":12273576,"byKeeper":true,"recordWritten":true,"ensName":"maya.odds-zzcvgh.eth","recordAfter":"v1 bets=1 won=0 lost=1 net=-1.00"}
[ 211 s] PASS offer 2 closed with 0 remaining
[ 211 s] PASS bet 2 is settled/refunded (status 2)
[ 211 s] PASS bet 2 side pool fully claimed (sideLeft 0)
[ 211 s] PASS priya has no side stake left on the bet
[ 212 s] 8.  book holds 11 USDC; expected 11 USDC = open offers 3 USDC + bets/side pools 8 USDC + claimable 0 USDC (6 offers, 4 bets)
[ 212 s] PASS USDC.balanceOf(OddsBook) equals the escrow the open items need
[ 212 s]     net: maya -2, leo -1.02, priya -1 USDC

SMOKE PASSED in 212 s: offer 2, bet 2, No (leo wins), settled by the keeper in 0x988e38c464a334df6c3192658ea54f7d7b9101ee70724ec143210f95c7484d4b
exit 0
```

Run 2:

```
Smoke test: Sepolia OddsBook 0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363, keeper at http://localhost:8787
  offerer maya 0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000
  taker   leo  0xC156f3A10a8cBe139c21FaDa3Bc311110999f078
  side    priya 0xcE4DEf7d440CAC1180Be5ad731A99578C6F8aD49

[   1 s] PASS keeper is live (DATA=live)
[   1 s]     keeper relayer 0x09a6f8C0194246c365bB42122E872626460F8a71
[   1 s]     maya.odds-zzcvgh.eth odds-record before: "v1 bets=1 won=0 lost=1 net=-1.00"
[   2 s]     balances: maya 1 USDC, leo 1.98 USDC, priya 2 USDC
[   2 s] 1.  ETH/USD now 1392.38 (Hermes publish_time 1796441735); line = that price
[   2 s]     maya allowance 115792089237316195423570985008687907853269984665640564039457584007913128.639935 USDC already covers 1 USDC
[  16 s] tx  maya: postOffer              https://sepolia.etherscan.io/tx/0x3d09abff017deddc1e0e0b63fefd39248cd7822d5f9a758786243f8b8ee3206d  gas 871009
[  16 s]     offer 7: maya says ETH > 1392.38 at 2026-12-05T03:38:20.000Z (expires 2026-12-05T03:37:40.000Z)
[  17 s]     leo allowance 115792089237316195423570985008687907853269984665640564039457584007913127.639935 USDC already covers 1 USDC
[  31 s] tx  leo: take                    https://sepolia.etherscan.io/tx/0x8a1cc13def60d45267b89e97128ae0843c3a376f6c883b226b7523df57b1f84f  gas 574818
[  31 s] 2.  bet 5: startAt 1796441775, deadline 1796441900, side bets close 1796441837
[  31 s]     priya allowance 115792089237316195423570985008687907853269984665640564039457584007913128.639935 USDC already covers 0.5 USDC
[  41 s] tx  priya: sideBet yes 0.5       https://sepolia.etherscan.io/tx/0x71dfad4f2ef7e77743451a9aba38dd1b7d5996d8eb8a9ce4cf78948eac91db85  gas 411143
[  41 s] 3.  priya backs maya with 0.5 USDC
[  41 s] 4.  waiting 126 s for the deadline
[ 167 s] 5.  waiting for the keeper to settle bet 5 (timeout deadline + 5 min)
[ 173 s]     settled: No (leo wins)  https://sepolia.etherscan.io/tx/0xda69ab440cf9c9f2f89b9e848e07fd4c9b852e51e016cc7878f8eaf2b5a6e491  gas 306173
[ 173 s] PASS settle tx sent by the keeper relayer (0x09a6f8c0194246c365bb42122e872626460f8a71)
[ 173 s] PASS settle tx not sent by a smoke wallet
[ 173 s] PASS settled with real Hermes data (not a no-data refund)
[ 173 s] PASS RecordWritten emitted in the settle tx
[ 174 s] PASS keeper logged the attempt (settle, ok=true)
[ 174 s] 6.  maya: nothing claimable (payouts were pushed)
[ 174 s] 6.  leo: nothing claimable (payouts were pushed)
[ 174 s] 6.  priya: nothing claimable (payouts were pushed)
[ 189 s] tx  priya: claimSide             https://sepolia.etherscan.io/tx/0x29647f06382c7eb78ec4233964fc7ac5a4475f2c72f01804a1a918461db44165  gas 73380
[ 189 s]     priya side claim paid 0.5 USDC (one-sided pool refunds the stake)
[ 189 s] 7.  maya.odds-zzcvgh.eth odds-record after: "v1 bets=2 won=0 lost=2 net=-2.00"
[ 189 s] PASS odds-record changed after settlement
[ 189 s]     /admin/status settlement: {"betId":"5","template":"above-below","outcome":"no","offerer":"0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000","winner":"0xC156f3A10a8cBe139c21FaDa3Bc311110999f078","payout":"1980000","txHash":"0xda69ab440cf9c9f2f89b9e848e07fd4c9b852e51e016cc7878f8eaf2b5a6e491","block":12273591,"byKeeper":true,"recordWritten":true,"ensName":"maya.odds-zzcvgh.eth","recordAfter":"v1 bets=2 won=0 lost=2 net=-2.00"}
[ 190 s] PASS offer 7 closed with 0 remaining
[ 190 s] PASS bet 5 is settled/refunded (status 2)
[ 190 s] PASS bet 5 side pool fully claimed (sideLeft 0)
[ 190 s] PASS priya has no side stake left on the bet
[ 191 s] 8.  book holds 11 USDC; expected 11 USDC = open offers 3 USDC + bets/side pools 8 USDC + claimable 0 USDC (7 offers, 5 bets)
[ 191 s] PASS USDC.balanceOf(OddsBook) equals the escrow the open items need
[ 191 s]     net: maya -1, leo +0.98, priya +0 USDC

SMOKE PASSED in 191 s: offer 7, bet 5, No (leo wins), settled by the keeper in 0xda69ab440cf9c9f2f89b9e848e07fd4c9b852e51e016cc7878f8eaf2b5a6e491
exit 0
```
