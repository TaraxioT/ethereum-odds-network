# Hedera venues and data sources for Hedera Odds

For: the Hedera Odds builder. Purpose: which Hedera data can decide a bet, where to read it, and how to settle it.
All live values were fetched on 4 Dec 2026 between 21:45 and 22:00 UTC, unless a line says otherwise. "UNVERIFIED" means I could not confirm it from a primary source or a live call.

Terms used below:
- **Mirror node**: Hedera's public read API for history and state (`https://mainnet-public.mirrornode.hedera.com/api/v1`). Free, no key.
- **Relay**: the JSON-RPC endpoint that lets Ethereum tools talk to Hedera (`https://mainnet.hashio.io/api`, chain id 295). Hashio is rate-limited and labelled "development" by Hedera; use a commercial relay in production.
- **HCS**: Hedera Consensus Service, an ordered, timestamped message log (a "topic").
- **Settlement methods** (used in every question list):
  - **A. Trustless read**: the settlement contract reads the value onchain at or after the deadline. No one can lie about it.
  - **B. Signed value on HCS**: the house agent fetches a public API value, signs it, posts it to an HCS topic with the URL and a hash of the raw response, and the contract accepts it from the resolver key after a short challenge window.
  - **C. Challengeable resolver**: a resolver posts the answer with a bond; anyone can dispute it within a window by posting a counter-bond.

## Three things that change the plan

1. **Bonzo Lend has been paused since 11 July 2026.** An oracle exploit let one wallet borrow about $9.05M against 250 SAUCE. The LendingPool was paused at 01:41 UTC that day and has stayed paused: no supply, withdraw, borrow, repay or liquidation. I confirmed `paused() == true` onchain today. So **liquidation questions cannot resolve "yes"**: a health factor below 1.0 no longer leads to a liquidation. Sources: https://bonzo.finance/blog/bonzo-lend-incident-report-oracle-provider-exploit , https://bonzo.finance/blog/recovery-and-relaunch-what-s-been-done-when-and-whats-next
2. **Pyth Core no longer supports Hedera mainnet.** Since the 26 Aug 2026 upgrade, Pyth lists "Hedera Mainnet 0xA2aa...5B5729" under "Chains No Longer Supported"; its contract "weren't upgraded". The last HBAR/USD price stored on that contract is from 22 Oct 2025. Hermes, Pyth's price API, now also needs a paid or trial API key. Source: https://docs.pyth.network/pro/no-longer-supported , https://docs.pyth.network/pro/pyth-core-upgrade
3. **Chainlink Data Feeds are live and fresh on Hedera mainnet**, including HBAR/USD, ETH/USD, BTC/USD, USDC/USD and an HBARX/HBAR exchange-rate feed. Together with Hedera's own exchange-rate system contract (`0x168`) and SaucerSwap's onchain price history (TWAP, the time-weighted average price), these cover price questions without Pyth.

---

## 1. Bonzo Finance (lending)

**What it is.** An Aave v2-style lending market on Hedera ("Bonzo Lend"), plus separate yield vaults ("Bonzo Vaults"). The lending market is paused (see above); the vaults were "not affected" by the exploit.

**Data sources.**
- API base (no key): `https://mainnet-data-staging.bonzo.finance/` (a non-staging host `https://mainnet-data.bonzo.finance/` returns the same data).
  - `GET /info`: addresses and reserve list.
  - `GET /market`: per reserve: LTV, liquidation threshold, liquidation bonus, `frozen`, utilization, supply/borrow APY, prices, caps.
  - `GET /debtors`: every account with debt (1,071 addresses today).
  - `GET /dashboard/{evm address}`: one account, including `user_credit.health_factor`.
  - `/protocol` returns 404; `/stats` returns 200 (not inspected).
- Contracts (from `/info`, chain 295):
  - LendingPool `0x236897c518996163E7b313aD21D1C9fCC7BA1afc`
  - Price oracle `0x2e78BedD7175dEC675949f50a2604bC835A47a03`
  - Protocol data provider `0x78feDC4D7010E409A0c0c7aF964cc517D3dCde18`
  - Configurator `0xf41332220e51Ca8dB22De683fB0157e644e7A963`
  - Recovery claims contract `0.0.10940273` (claims open until 10 Feb 2027, 23:59 UTC; https://bonzo.finance/blog/bonzo-lend-recovery-portal-launch)
- Onchain reads that work today through the relay: `paused()` on the LendingPool returns `true`; `getUserAccountData(address)` returns collateral, debt and health factor (values are in HBAR terms, 18 decimals). Example: account `0x12Ab...CaB6` reads health factor 74.28 onchain and 74.28 from the API.

**Live sample.**
- `/market`: total supplied $11.34M, total borrowed $11.47M, available liquidity $0. All 14 reserves have `frozen: true` and utilization 100%. Supply APYs are near 0% (Bonzo cut rates to about 0% during recovery).
- Health-factor recount over all 1,071 debtors (1,070 answered): 524 with debt of $1 or more; **256 below 1.0** (about $10.29M of debt, mostly exploit debt); **61 between 1.0 and 1.1** (about $286k of debt; 37 with $100+), of which **15 between 1.00 and 1.02** (about $158k), 16 between 1.02 and 1.05, and 30 between 1.05 and 1.10. Earlier today's count was 52 and 12. The counts drift because prices move, but none of these loans can be liquidated while the pool is paused.

**Liquidation rules (when the pool runs).** A loan is liquidatable when its health factor falls below 1.0. Health factor = (collateral × liquidation threshold) / debt. The liquidator repays part of the debt and receives collateral plus a bonus. Per-reserve values from `/market` today: USDC threshold 0.835, bonus 7.4%; WHBAR 0.6798, 1.98%; HBARX 0.6828, 1.18%; SAUCE 0.6804, 3.95%; WETH 0.75, 7%. The maximum share of debt repaid per liquidation (the "close factor", 50% in Aave v2) is UNVERIFIED for Bonzo.

**How often it changes.** Prices refresh continuously in the API, so health factors move. Reserve state has not changed since the last repayment on 6 Aug 2026 (the last reserve update timestamp onchain is 6 Aug 2026 10:35 UTC). Relaunch date: UNVERIFIED; I found no announcement.

**Questions (pick ones that still have uncertainty).**
1. "Will Bonzo Lend's LendingPool be unpaused by 31 Jan 2027?" Settle A: read `paused()` at the deadline.
2. "Will more than N USDC have been claimed from the recovery contract 0.0.10940273 by date D?" Settle B: mirror node token transfers out of that account, summed and posted to HCS. (Can be made trustless only if the contract exposes a counter; UNVERIFIED.)
3. "Will Bonzo Vaults TVL be above $200k on date D?" (DefiLlama shows $181k.) Settle B from `https://api.llama.fi/protocol/bonzo-vaults`.
4. "Will BONZO trade above $0.0025 on SaucerSwap at 18:00 UTC?" Settle A: TWAP of the BONZO/HBAR pool times Chainlink HBAR/USD (see section 2).
- Do not offer "Will account X be liquidated?" until the pool reopens.

---

## 2. SaucerSwap (DEX)

**What it is.** Hedera's main exchange. V1 is a constant-product AMM (Uniswap v2 style), V2 is a concentrated-liquidity AMM (Uniswap v3 style, positions are HTS NFTs), V3 is a new order book with offchain matching and onchain settlement.

**Data sources.**
- REST API `https://api.saucerswap.finance` (testnet `https://test-api.saucerswap.finance`). **No API key**: "The REST API needs no API key ... An `x-api-key` header from an older integration is ignored." Limits: 100 requests per 10 s and 590 per minute per IP. https://docs.saucerswap.finance/api-reference/authentication , https://docs.saucerswap.finance/api-reference/errors
- Useful endpoints: `/stats` (TVL, total volume), `/stats/platformData`, `/tokens` (USD prices), `/tokens/daily/{tokenId}`, `/tokens/prices/{tokenId}` (candles; needs an `interval`), `/pools`, `/pools/full`, `/v2/pools`, `/v2/pools/full`, `/v2/pools/{id}`, `/v2/pools/conversionRates/{poolId}?interval=HOUR&from=&to=` (hourly OHLC plus `volumeUsd` and `tvlUsd`). Full list: https://docs.saucerswap.finance/api-reference/overview
- Order book API: `https://orderbook-api.saucerswap.finance` (public market data; wallet JWT for account endpoints).
- Mainnet contracts (https://docs.saucerswap.finance/developers/contracts): V1 Factory `0.0.1062784`, V1 RouterV3 `0.0.3045981`; V2 Factory `0.0.3946833`, V2 SwapRouter `0.0.3949434`, V2 QuoterV2 `0.0.3949424`, V2 position manager `0.0.4053945`.
- Key V2 pools: USDC/HBAR id 9, contract `0.0.3964804` (EVM `0xc5b707348da504e9be1bd4e21525459830e7b11d`), fee 0.15%; HBARX/HBAR id 3, `0.0.3961531`; SAUCE/HBAR id 2, `0.0.3951117`.
- **Onchain TWAP works.** On the USDC/HBAR pool, `slot0()` and `observe([1800,0])` both answer through the relay, so a contract can compute a 30-minute average price without any API.

**Live sample.**
- `/stats`: TVL $19.88M; all-time volume $6.87B.
- USDC/HBAR V2 pool: 21.573 HBAR per USDC (HBAR = $0.04635). Last four hourly candles: volume $82k, $106k, $97k, $120k; pool TVL about $2.82M.
- Token prices from `/tokens`: SAUCE $0.00723, HBARX $0.0669, BONZO $0.00207, xSAUCE $0.00938, DAVINCI $0.000938.
- 24h volume (DefiLlama): V2 $2.69M, V1 plus V2 $3.73M.

**How often it changes.** Every swap (seconds). Candles are hourly or finer.

**Questions.**
1. "Will the USDC/HBAR pool's 30-minute TWAP at 18:00 UTC be above 21.5 HBAR per USDC?" Settle A: `observe()` on `0.0.3964804`, called by the settle transaction at or just after 18:00.
2. "Will SAUCE be above $0.0075 at 18:00 UTC?" Settle A: SAUCE/HBAR TWAP times Chainlink HBAR/USD.
3. "Will SaucerSwap's combined 24h volume on 6 Dec exceed $3.5M?" Settle B: `/stats/platformData` or DefiLlama, posted to HCS.
4. "Will USDC/HBAR pool TVL be above $3M at 00:00 UTC Monday?" Settle B: `tvlUsd` from the hourly candle.
5. "Will the hourly candle from 17:00 to 18:00 UTC have a high above 21.8?" Settle B (the API's candle high; onchain TWAP cannot give a high).

---

## 3. Stader HBARX (liquid staking)

**What it is.** Stake HBAR, receive HBARX, a token whose HBAR value rises as staking rewards arrive. Unstaking takes about 24 hours. Stader raised its commission on rewards to 12% in August 2026 (https://outposts.io/project/stader-sd/article/stader-increases-hbarx-commission-to-12-cmtct042q000104lcxotuzuyf, secondary). Stader has shut down three other tokens in 2026; HBARX is still listed as live (https://nutshellcrypto.com/stader-labs/, secondary).

**Data sources.**
- Contracts (https://stader.gitbook.io/stader/hedera/smart-contracts): HBARX token `0.0.834116` (EVM `0x...0cba44`, 8 decimals), staking contract `0.0.1412503` (EVM `0x0000000000000000000000000000000000158d97`), rewards `0.0.1412524`, undelegation `0.0.1412465`.
- `getExchangeRate()` on `0.0.1412503` returns the live rate (8 decimals). `isStakePaused()` returns `false`.
- Warning: a community Agent Kit plugin lists `0.0.1027588` as the staking contract and says `getExchangeRate()` "is deprecated and returns 1.0". That is the old contract; it holds 0 HBAR today. Use `0.0.1412503`.
- Chainlink also publishes "HBARx / HBAR Exchange Rate" at `0xA40687d48DdE2Be4B7c06FF2564E85D06de343b8` (heartbeat 24 h).
- Mirror node: HBAR balance of `0.0.1412503` and `total_supply` of token `0.0.834116`.

**Live sample.**
- Onchain `getExchangeRate()` = 144866155, so **1 HBARX = 1.44866155 HBAR**. Chainlink's feed shows the same number (updated 4 Dec 00:11 UTC).
- Staking contract balance 374,702,300 HBAR; HBARX supply 258,654,133. Their ratio (1.4487) matches the rate.
- SaucerSwap HBARX/HBAR pool price: 1.4457 HBAR per HBARX, about 0.2% below the redemption rate.

**How often it changes.** The rate steps up roughly once a day when rewards are added (UNVERIFIED cadence; Chainlink's feed updates daily). Market price moves with every swap.

**Questions.**
1. "Will the HBARX rate be at or above 1.4500 on 31 Dec 00:00 UTC?" Settle A: `getExchangeRate()`.
2. "Will HBARX trade more than 0.5% below its redemption rate at 18:00 UTC?" Settle A: pool TWAP divided by `getExchangeRate()`.
3. "Will Stader hold more than 380M HBAR on 1 Jan?" Settle A: a contract can read another account's HBAR balance with `address.balance` (UNVERIFIED for this account; mirror-node fallback, settle B).
4. "Will Stader pause staking (`isStakePaused()`) before 1 Feb?" Settle A.

---

## 4. Hedera network data

**Data sources (mirror node, no key).**
- `/network/exchangerate`: the HBAR/USD rate the network uses for fees (system file `0.0.112`), current and next, each valid for one hour.
- `/network/stake`: staking totals and reward rates; `/network/nodes`: per-node `reward_rate_start`.
- `/network/supply`, `/network/fees`, `/blocks`, `/transactions`.
- Onchain: the exchange-rate system contract at `0x168`, `tinycentsToTinybars(uint256)` and `tinybarsToTinycents(uint256)`, gives the same HBAR/USD rate inside a contract.

**Live sample.**
- Exchange rate: 140,486 cents per 30,000 HBAR, so **HBAR = $0.04683**; next hour's rate is $0.04722. Onchain `0x168`: $0.01 = 21,354,441 tinybars, which gives the same $0.04683.
- Chainlink HBAR/USD: $0.04632 (updated 21:46 UTC). The two differ by about 1%: the network rate is set hourly by the network, while the Chainlink rate is a market price. Do not mix them in one question.
- TPS: 1,144 transactions over 220 seconds of blocks = **5.2 TPS** (a 100-transaction sample: 88 crypto transfers, 9 HCS messages, 3 EVM transactions). Hedera dashboards may report other numbers; I only measured this.
- Staking: `reward_rate_start` = 4,961 tinybars per HBAR per day on most nodes, so about **1.81% per year**; 13.50B HBAR staked; released supply 44.33B of 50B.
- Release: blocks show services version 0.79.4.

**How often it changes.** Exchange rate hourly; staking rate per daily staking period; TPS every second.

**Questions.**
1. "Will the network's HBAR rate be at or above $0.05 at 00:00 UTC Monday?" Settle A: `0x168`.
2. "Will Chainlink HBAR/USD be above $0.048 at 18:00 UTC?" Settle A (see the Chainlink note in section 6).
3. "Will average TPS from 12:00 to 13:00 UTC exceed 6?" Settle B: sum `count` over `/blocks` in the window, post to HCS.
4. "Will the per-HBAR staking reward rate drop below 4,900 tinybars per day by 1 Jan?" Settle B.
5. "Will topic X receive more than N messages today?" Settle B: `/topics/{id}/messages` sequence numbers.

---

## 5. Other Hedera DeFi venues (December 2026)

TVL on Hedera from `https://api.llama.fi/protocols`, read today.

| Venue | Type | Hedera TVL | Status |
|---|---|---|---|
| Stader | Liquid staking | $17.49M | Live |
| SaucerSwap V2 / V1 | DEX | $10.50M / $5.17M | Live |
| Kea Credit | RWA | $2.98M | Live per DefiLlama; not inspected |
| HbarSuite | DEX | $2.00M | Live per DefiLlama; API host not found |
| ICHI | Liquidity manager | $1.66M | Live per DefiLlama |
| Byzanlink RWA, Isle Finance | RWA | $1.21M, $0.96M | Not inspected |
| Bonzo Vaults | Vaults | $181k | Live ("not affected" by the exploit) |
| DaVinciGraph | Token locker | $161k | Live; DAVINCI trades on SaucerSwap |
| HLiquity | CDP stablecoin | $90k | Small |
| MemeJob | Launchpad | $23k | Site up; no public API found |
| HeadStarter | Launchpad | $23k | Small |
| Pangolin V2 | DEX | $15k | Near dead |
| HeliSwap, Bubbleswap V1/V2, Tangent | DEX | $0 | **Dead** (HeliSwap's site still loads) |
| Bonzo Lend | Lending | $0 | **Paused** since 11 Jul 2026 |
| Sirio Finance | Lending | $0 | **Dead** |

Hashgraph Online's tools (HCS-10 agent messaging, HCS-14 identity) are standards and libraries, not markets; useful for agent identity, not for odds. I did not check them further. Only Stader, SaucerSwap and Bonzo are worth question templates now; the rest are too small to move.

---

## 6. Prices onchain: Pyth versus Chainlink

**Pyth (do not plan on it for Hedera).**
- Contract `0xA2aa501b19aff244D90cc15a4Cf739D2725B5729` exists on Hedera mainnet and answers `version()` = "1.4.3".
- Feed ids (from Hermes `/v2/price_feeds`, which still answers without a key): HBAR/USD `0x3728e591097635310e6341af53db8b7ee42da9b3a8d918f9463ce9cca886dfbd`, ETH/USD `0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace`, BTC/USD `0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43`, USDC/USD `0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a`. **No SAUCE or HBARX feed** (searches return empty).
- `parsePriceFeedUpdates` and `parsePriceFeedUpdatesUnique` both exist on the Hedera contract (called with empty arrays, both return an empty array; an unknown function reverts).
- Update fee: `singleUpdateFeeInWei()` returns 0. Pyth governance set fees to 0 on supported networks (OP-PIP-128, https://docs.pyth.network/llms-price-feeds-core.txt).
- Stored prices are stale: HBAR/USD 22 Oct 2025, ETH/USD March 2025, BTC/USD Oct 2025.
- The contract was not upgraded on 26 Aug 2026. Whether it still accepts today's Hermes updates is UNVERIFIED (I had no API key to fetch one). The docs call the chain unsupported, so assume it does not.
- The value gotcha, for any payable call through the relay: inside the EVM, `msg.value` is in tinybars (8 decimals); a client sending through the relay gives `value` in weibars (18 decimals). Multiply tinybars by 10^10 when you send. Hedera says this for HTS token creation ("Excess msg.value is not refunded"); https://docs.hedera.com/evm/hedera-services/hts-solidity/create-tokens . With a zero fee it does not matter for Pyth today.

**Chainlink (use this).** 26 Hedera mainnet feeds, all with a 24-hour heartbeat and 0.1 to 0.5% deviation triggers (https://reference-data-directory.vercel.app/feeds-hedera-mainnet.json). Read through `latestRoundData()` on the proxy:

| Feed | Proxy | Live value | Updated (UTC) |
|---|---|---|---|
| HBAR/USD | `0xAF685FB45C12b92b5054ccb9313e135525F9b5d5` | $0.04632 | 21:46 |
| ETH/USD | `0xd2D2CB0AEb29472C3008E291355757AD6225019e` | $1,502.37 | 21:47 |
| BTC/USD | `0xaD01E27668658Cc8c1Ce6Ed31503D75F31eEf480` | $48,054.29 | 21:38 |
| USDC/USD | `0x2b358642c7C37b6e400911e4FE41770424a7349F` | $0.99996 | 16:17 |
| HBARX/HBAR | `0xA40687d48DdE2Be4B7c06FF2564E85D06de343b8` | 1.44866155 | 00:11 |

Settlement rule for "price at time T": a feed only updates on a 0.5% move or after 24 hours, so "the latest answer at T" may be hours old. Have `settle` take a `roundId` and check `updatedAt(round) <= T < updatedAt(round + 1)`, or read `latestRoundData()` when the scheduled call fires and accept it only if `updatedAt` is within a stated tolerance. Phase changes in Chainlink round ids make `round + 1` unreliable at phase boundaries (UNVERIFIED on Hedera).

---

## 7. HIP-1215: a contract schedules its own settle call

**Interface** (Hedera Schedule Service system contract at `0x16b`; https://docs.hedera.com/evm/hedera-services/system-contracts/schedule-service):
- `scheduleCall(address to, uint256 expirySecond, uint256 gasLimit, uint64 value, bytes callData) returns (int64 responseCode, address scheduleAddress)`, selector `0x6f5bfde8`. The calling contract pays. `value` is in tinybars. The call runs at `expirySecond`.
- `scheduleCallWithPayer(...)` and `executeCallOnPayerSignature(...)` for another payer; `deleteSchedule(address)`.
- `hasScheduleCapacity(uint256 expirySecond, uint256 gasLimit) view returns (bool)`, selector `0xdfb4a999`.
- These calls **do not revert**: success is response code 22 plus a schedule address; failure is a zero address and another code. Check the code.

**Mainnet status.** Live. `hasScheduleCapacity(now + 1 h, 2,000,000)` and `(now + 1 h, 15,000,000)` returned `true` on mainnet today; `(now + 70 days, 2,000,000)` returned `false`, so there is a maximum horizon below 70 days (the exact limit, about 62 days, is UNVERIFIED). Introduced in release 0.68; mainnet runs 0.79.4.

**Fees.** `ScheduleCreateContractCallBase` $0.09 plus the 20% system-contract surcharge (https://docs.hedera.com/hedera/networks/mainnet/fees), so about $0.108, which is about 2.3 HBAR at today's rate (via `0x168`: 9 cents = 1.92 HBAR). The scheduled call's own gas is paid on execution at $0.0000000852 per gas (300,000 gas is about $0.026). The contract needs an HBAR balance.

**Minimal example** (compiles with solc 0.8.33; not deployed):

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IHederaScheduleService {
    function scheduleCall(address to, uint256 expirySecond, uint256 gasLimit, uint64 value, bytes memory callData)
        external returns (int64 responseCode, address scheduleAddress);
    function hasScheduleCapacity(uint256 expirySecond, uint256 gasLimit) external view returns (bool);
}

contract SelfSettlingMarket {
    IHederaScheduleService internal constant HSS = IHederaScheduleService(address(0x16b));
    int64 internal constant SUCCESS = 22;
    uint256 internal constant SETTLE_GAS = 300_000;

    struct Market { uint64 deadline; bool settled; address schedule; }
    mapping(uint256 => Market) public markets;
    uint256 public nextId;

    event Scheduled(uint256 indexed id, uint256 executeAt, address schedule);
    event Settled(uint256 indexed id, address caller);

    receive() external payable {} // the contract pays for its schedules

    function open(uint64 deadline) external returns (uint256 id) {
        require(deadline > block.timestamp, "deadline in past");
        id = nextId++;
        markets[id].deadline = deadline;
        uint256 executeAt = _findSecond(deadline, SETTLE_GAS);
        (int64 rc, address schedule) = HSS.scheduleCall(
            address(this), executeAt, SETTLE_GAS, 0, abi.encodeCall(this.settle, (id))
        );
        require(rc == SUCCESS, "scheduleCall failed"); // it returns a code, it does not revert
        markets[id].schedule = schedule;
        emit Scheduled(id, executeAt, schedule);
    }

    /// Anyone may call this after the deadline; the schedule is only the default caller.
    function settle(uint256 id) external {
        Market storage m = markets[id];
        require(!m.settled, "settled");
        require(block.timestamp >= m.deadline, "too early");
        m.settled = true;
        // read the data source (Chainlink round, 0x168, SaucerSwap observe, Stader rate) and pay the winner
        emit Settled(id, msg.sender);
    }

    function _findSecond(uint256 t, uint256 gasLimit) internal view returns (uint256) {
        for (uint256 i = 0; i < 10; i++) {
            if (HSS.hasScheduleCapacity(t + i, gasLimit)) return t + i;
        }
        revert("no schedule capacity");
    }
}
```

Design notes: keep `settle` public so a missed schedule never strands money; the scheduled call is for liveness, not for trust. Re-check `hasScheduleCapacity` at open time; a busy second returns `false`.

---

## 8. x402 on Hedera mainnet

x402 is an HTTP payment protocol: a server answers 402 with a price, the client signs a payment, and a "facilitator" checks and submits it. On Hedera the facilitator pays the network fee.

- **Blocky402** `https://api.blocky402.com`: live `/supported` returns `hedera:mainnet`, fee payer `0.0.10571514` (holds 49.24 HBAR today). Its docs still say mainnet is "coming soon" and needs an `X-Api-Key`, but `/verify` without a key answered 400 ("Payment requirements are required"), not 401. Whether `/settle` needs a key is UNVERIFIED. https://blocky402.com/docs/api-reference/
- **Amnt** `https://facilitator.amnt.io`: live `/supported` returns `hedera:mainnet`, fee payer `0.0.10774954`. Not listed in Hedera's docs.
- **Launa**: mainnet needs a free account (dedicated URL); 1,000 free settlements per month (from earlier research; not re-checked today).
- **x402.org**: `hedera:testnet` only (fee payer `0.0.9185802`).
- **Self-hosted**: documented by Hedera; needs one funded ECDSA account as fee payer. https://docs.hedera.com/solutions/ai/x402/facilitators
- **Package**: `@x402/hedera` latest 2.33.0 (published 1 Dec 2026), depends on `@x402/core ~2.33.0` and `@hiero-ledger/sdk 2.90.1`. https://registry.npmjs.org/@x402/hedera
- **USDC**: token `0.0.456858` verified on the mirror node: "USD Coin", 6 decimals, supply 450.01M, treasury `0.0.439909`, a freeze key is set (Circle can freeze accounts). The receiving account must be associated with the token or have free auto-association slots.

---

## 9. HCS (the ledger and decision log)

- Create a topic: `TopicCreateTransaction` ($0.01). Set a `submitKey` so only the house agent can write. Submit: `TopicMessageSubmitTransaction` ($0.0008 listed). One message is at most 1,024 bytes; the SDK splits larger ones into chunks, 20 by default; the whole transaction is capped at 6 KB. Source: Hedera docs via Context7 (`/hashgraph/hedera-docs`, native/consensus/submit-message).
- Observed fee: the latest message on topic `0.0.368908` was charged 589,551 tinybars (about $0.00028), below the listed $0.0008. Treat $0.0008 as the budget.
- Read: `GET /api/v1/topics/{topicId}/messages?limit=&order=` and `.../messages/{sequenceNumber}`. Each message comes back base64-encoded with `consensus_timestamp`, `sequence_number` and `running_hash`, so anyone can check order and completeness.
- For settle method B, post one message per resolution: question id, value, source URL, SHA-256 of the raw response, fetch time, resolver signature. Keep it under 1 KB so it is one message.

---

## 10. Summary table

| Question type | Data source | Settlement | Difficulty |
|---|---|---|---|
| HBAR/USD at time T (network rate) | `0x168` exchange-rate system contract | A | Easy |
| HBAR, ETH, BTC, USDC price at T (market) | Chainlink proxies on Hedera | A, with a round check | Easy to medium |
| HBAR/USD next hour's rate | Mirror `/network/exchangerate` `next_rate` | B | Easy |
| Token price at T (SAUCE, BONZO, HBARX) | SaucerSwap V2 `observe()` TWAP × Chainlink HBAR/USD | A | Medium |
| HBARX redemption rate | Stader `getExchangeRate()` on `0.0.1412503`, or Chainlink HBARX/HBAR | A | Easy |
| HBARX market discount | Pool TWAP ÷ Stader rate | A | Medium |
| DEX volume or pool TVL | SaucerSwap REST, DefiLlama | B | Easy |
| Candle high or low in a window | SaucerSwap REST candles | B | Easy |
| Bonzo pool reopens | LendingPool `paused()` | A | Easy |
| Bonzo liquidation of an account | (pool paused) | Not offered | Blocked |
| Network TPS, staking rate, topic counts | Mirror node | B | Easy |
| ETH or BTC price via Pyth on Hedera | Pyth contract (unsupported, stale) | Not usable | Blocked |
| Anything else (announcements, launches) | Public web | C | Hard |

---

## Sources

- Bonzo: https://bonzo.finance/blog/bonzo-lend-incident-report-oracle-provider-exploit , https://bonzo.finance/blog/recovery-and-relaunch-what-s-been-done-when-and-whats-next , https://bonzo.finance/blog/bonzo-lend-recovery-portal-launch , https://mainnet-data-staging.bonzo.finance/market (live)
- SaucerSwap: https://docs.saucerswap.finance/api-reference/overview , https://docs.saucerswap.finance/api-reference/authentication , https://docs.saucerswap.finance/api-reference/errors , https://docs.saucerswap.finance/developers/contracts , https://api.saucerswap.finance (live)
- Stader: https://stader.gitbook.io/stader/hedera/smart-contracts , https://stader.gitbook.io/stader/hedera/hbarx , https://github.com/jmgomezl/hak-stader-plugin (the outdated contract id)
- Pyth: https://docs.pyth.network/pro/no-longer-supported , https://docs.pyth.network/pro/pyth-core-upgrade , https://docs.pyth.network/llms-price-feeds-core.txt
- Chainlink: https://reference-data-directory.vercel.app/feeds-hedera-mainnet.json , https://data.chain.link/feeds/hedera/hedera/hbar-usd
- Hedera: https://docs.hedera.com/evm/hedera-services/system-contracts/schedule-service , https://docs.hedera.com/hedera/networks/mainnet/fees , https://docs.hedera.com/solutions/ai/x402/facilitators , https://docs.hedera.com/evm/hedera-services/hts-solidity/create-tokens , https://mainnet-public.mirrornode.hedera.com/api/v1 (live)
- DefiLlama: https://api.llama.fi/protocols , https://api.llama.fi/summary/dexs/saucerswap (live)
- x402: https://blocky402.com/docs/api-reference/ , https://registry.npmjs.org/@x402/hedera , https://api.blocky402.com/supported , https://facilitator.amnt.io/supported (live)

## Still UNVERIFIED

- Bonzo Lend relaunch date; Bonzo's close factor.
- Whether the old Pyth contract on Hedera accepts current Hermes updates.
- Blocky402 `/settle` on mainnet without an API key.
- How often Stader adds rewards to the HBARX rate.
- The exact maximum horizon for `scheduleCall` (between 1 hour and 70 days confirmed).
- Whether a Hedera contract can read Stader's HBAR balance with `address.balance`.
- APIs for HbarSuite, MemeJob, DaVinciGraph (none found).
