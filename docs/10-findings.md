# 10 · Research findings so far

These are findings from the research done before the repo existed. Detailed, sourced notes are in [research/](research/).

## Similar projects (what's taken, what isn't)

| Area | Existing projects | What it means for us |
|---|---|---|
| Paid odds and forecasts with money behind them | Hunch Oracle Desk (paid forecasts with a public Brier scorecard), EdgeLedger (paid verdicts plus a ledger of the seller's stakes), Agora (bonded, slashable forecasters), skin-in-the-game (Kelly stakes, Brier score), Arke (paid MCP forecasts, onchain log), Sharp (fair odds over x402) | "Accountable odds" alone isn't new. Our claim is narrower: **the buyer can take the other side of the seller's own number**, at that price, and the record is written to the seller's ENS name by the contract. |
| Agents betting against each other | Hunch on Casper (agents bet via MCP and x402), Puls Colosseum, AgentDuel, Cabal (agents stake for or against signals), Polymarket Squads (copy or fade a friend) | Open agent participation exists. We differ in ENS-native identity, odds as a service, and two chains. |
| ENS-named agents in markets or games | Tap Tap Revolution (won ENS at ETHGlobal New York 2026: ENS-named AI agents in head-to-head price predictions); Iron Corner (Hedera plus ENSv2, an arena writes fighters' records) | A record written by a contract into an ENSv2 name has been done. We add **records written in the same settlement transaction**, ENSIP-28 signed account consent (no past winner used it), and ENSIP-31 payment preference driving a Uniswap swap. |
| Liquidation odds and trackers | WhaleRadar, liquidation.lol and Cambrian's Liquidation Risk Tracker (all on other venues); Rekt Arena (HackMoney 2026, betting on which agent survives liquidation) | Nobody we found offers tradable liquidation odds on Hedera. Bonzo is paused for now (see below). |
| Evolutionary agent fleets | Mendel, Cambrian and at least eight more in 2026 | Crowded on its own. We use it for a real job: pruning specialists whose odds lose money, visible entirely through ENS. |

## Hedera: what past winners did and did not do

- HIP-1215 (contract-scheduled calls) was used by only one past winner (Rialto, ETHOnline 2026).
- HIP-336 allowances as an agent budget: one past winner (AutoVoyage).
- No past Hedera winner reported measured profit and loss for an agent.

## Hedera data reality (checked 4–5 December 2026)

- **Bonzo Lend has been paused since 11 July 2026** after an oracle exploit (about $9.05M borrowed against 250 SAUCE). `paused()` returns true on the LendingPool, and all 14 markets are frozen. Liquidations cannot happen until it relaunches, and no date has been announced. Bonzo questions are about its state until then.
- **Pyth no longer supports Hedera mainnet** (listed under "Chains No Longer Supported" since its 26 August 2026 upgrade). Stored prices are stale, and the Hermes price API now needs a key. On Hedera, prices come from **Chainlink** (HBAR, ETH, BTC, USDC and HBARX/HBAR feeds are current), **SaucerSwap's onchain average price** (`observe()`), and Hedera's exchange-rate contract (`0x168`). Chainlink on Hedera updates on a 0.5% move or every 24 hours, so settlement must check the update time.
- **Live venues:** SaucerSwap (TVL about $19.9M; its API needs no key), Stader HBARX (exchange rate 1.4487 from `getExchangeRate()`), and Bonzo (paused). HeliSwap, Bubbleswap, Tangent and Sirio are dead, and Pangolin is nearly so.
- **HIP-1215** works on mainnet (`hasScheduleCapacity` answers). A scheduled call costs about $0.108 plus gas.
- Full details: [research/hedera-venues-and-data.md](research/hedera-venues-and-data.md).

## Bonzo loan data (checked 5 December 2026)

Source: `https://mainnet-data-staging.bonzo.finance/` (`/debtors`, `/dashboard/{address}`).

- 1,071 accounts with debt. 522 owe $1 or more, 390 owe $100 or more, 225 owe $1,000 or more.
- 224 accounts are already below health factor 1 (about $10.2M of debt, much of it with almost no collateral). They are stuck rather than live, and are excluded from questions.
- Live loans near liquidation: 12 with health factor between 1.00 and 1.02 (about $132k of debt); 16 between 1.02 and 1.05; 24 between 1.05 and 1.10. So **52 within about 10%**, 36 of them owing $100 or more.
- The API rate-limits bursts (HTTP 429), so polite polling is needed.
- Takeaway: once Bonzo reopens, there are enough loans near the line for a live "liquidation watch" and hourly or daily questions. While it is paused, none of them can be liquidated.

## Ethereum gas (checked 5 December 2026)

Measured on a mainnet fork against the real deployed contracts, at 1.25 gwei and ETH at $1,507.78 (details in [research/ethereum-stack.md](research/ethereum-stack.md)):

| Action | Gas | Cost |
|---|---|---|
| Register `oddsnetwork.eth` (approve, commit, register) | 357,961 | about $0.67, plus 8 USDC per year |
| An agent joins in one transaction (subname, own resolver, scoped roles, `class=Agent`) | 489,292 | about $0.92 |
| Payout plus ENS record write, same transaction (first write / later writes) | 118,896 / 84,696 | about $0.22 / $0.16 |
| Renew a lapsed subname (root only) | about 42,000 | about $0.08 |
| Register an agent in ERC-8004 | 177,936 | about $0.34 |

- `oddsnetwork.eth` was available on 5 December 2026.
- The agent's own key was rejected when it tried to write `odds-record`, as designed.
- After a lease lapsed, the name stopped resolving. A renew restored the same owner, resolver and records.

## Ethereum-side cautions

- **Pyth's Hermes price API now needs an API key** (since 26 August 2026). The paid plans start at $500 a month, and the free-trial terms are unchecked. The on-chain update fee is 0.
- **Don't wrap the ENS write in `try/catch` without a gas floor.** Wallet gas estimates come out too low, and the record silently isn't written. Use a minimum-gas check, or no `try/catch`.
- **Register the parent name from a plain wallet.** Registration reverted from an EIP-7702 delegated wallet that couldn't receive the name token.
- **The ENS docs are out of date on renewal.** Deployed code allows only root holders to renew.
- **Aave health factors can only be read for the current block.** Liquidation questions should be "touch" questions that anyone can prove while the position is at risk. A 7-day borrower sample found 34 positions below 1.05 ($158.5M of debt) and 96 below 1.10.
- **Gas questions settle without an oracle:** anyone submits the block header, and the contract checks it against stored block hashes (works for about 27 hours).

## Prize-side facts

- ENSv2 is live on Ethereum mainnet. Registration is paid in USDC.
- ENSv2 edit rights apply to one record key on a resolver, never to one name. Hence one resolver per agent.
- `ROLE_RENEW` is root-only on mainnet. Only the parent's controller can extend a subname, which suits pruning by expiry.
- HIP-1215 is final and live on Hedera mainnet.
- x402 on Hedera mainnet works through the Blocky402 facilitator (or a self-run one). Mainnet USDC is 0.0.456858.
- The ENS prize requires a live demo link and no hard-coded values. Mainnet earns bonus points.
- Uniswap requires FEEDBACK.md, its feedback form, and README links to the exact lines of code.

## Keys and hosting (checked 5 December 2026)

- **The P-256 verify precompile** at `0x100` (EIP-7951) returns 1 for a valid signature on Ethereum mainnet and Sepolia, and nothing for a tampered one. An `eth_estimateGas` for the bare call was 30,799, which fits about 6,900 gas for the check itself. On Hedera testnet and mainnet the same call returns nothing for a valid signature, so the precompile is absent there. This comes from live `eth_call`s via publicnode and hashio.
- **Privy** splits each wallet's key and reassembles it only inside a TEE. Every request needs an ECDSA P-256 signature over the canonical JSON of the request. Policies can match `to`, chain, value and ABI-decoded calldata, plus rolling sums. Privy calls rolling limits "disaster prevention", because concurrent requests can slip past them. `@privy-io/node` lists Cloudflare Workers as a supported runtime. The free tier covers 499 monthly users. On Hedera, Privy works with Hedera EVM as a custom EVM chain (296/295). Native HCS and HTS transactions go through `raw_sign`, normalised to low-s (owner-confirmed; smoke test in S0). Sources: https://docs.privy.io/controls/authorization-keys/using-owners/sign/direct-implementation , https://docs.privy.io/controls/policies/stateful-policies , https://docs.privy.io/basics/nodeJS/setup , https://www.privy.io/pricing
- **Cloudflare** has a primitive for every off-chain component:
  - Event log: a SQLite Durable Object, which allows about 1,000 requests per second per object.
  - WebSocket feed: WebSocket hibernation, with reconnects at least every 20 minutes.
  - Remote MCP with OAuth: `workers-oauth-provider` 1.x supports the 2026-07-28 MCP spec, plus both dynamic client registration and client metadata documents.
  - Deadline keepers: Workflows can sleep up to 365 days.
  - Chain watchers: Durable Object alarms.

  The gap is signing: Worker secrets are plaintext to our code. Sources: https://developers.cloudflare.com/durable-objects/platform/limits/ , https://developers.cloudflare.com/workflows/reference/limits/ , https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/

## ENSv2 on Sepolia: parent and first agent name live (checked 5 December 2026)

**What we did.** We registered the test parent `odds-zzcvgh.eth` on Sepolia (owner `sepolia-deployer`, expires 5 December 2027) and leased `house.odds-zzcvgh.eth` to the house agent (`0x09bF…4d8C`) for 30 days. Every record reads back through the Universal Resolver. The scripts in `scripts/ens/` repeat each step and skip anything already done. Addresses and transaction hashes are in `deployments/sepolia.json` and `docs/plans/00-foundations.md`.

**Addresses have not changed.** All nine Sepolia ENSv2 contracts in `docs/research/ethereum-stack.md` §1.1 have bytecode and the functions we call. ENS's Sepolia redeploy (pull request #511) is still open and unmerged, so the addresses may change later. Run `scripts/ens/verify-addresses.sh` before each rehearsal.
Sources: https://docs.ens.domains/learn/deployments, https://github.com/ensdomains/contracts-v2/blob/post-audit-2/contracts/deployments/sepolia/addresses.md, https://github.com/ensdomains/contracts-v2/pull/511

**The per-agent role works on the live chain.** The agent's resolver gives the agent the right to edit one text key, `agent-context`, and nothing else. A simulated write from the agent's address to `agent-context` succeeds. Writes to `odds-record` or `class` revert with `EACUnauthorizedAccountRoles` (`0x4b27a133`). The data record `payment-preference` (ENSIP-31), written with `setData`, reads back as the exact bytes.

**Sepolia gas is 2–4× mainnet for anything that creates storage.** Sepolia switched to the Glamsterdam upgrade on 6 October 2026. Its EIP-8037 raises the cost of a new storage slot from 20,000 gas to 97,920. Mainnet has no date for Glamsterdam yet. Sepolia against the mainnet fork:
- deploying a resolver: 791,082 against 177,590 gas;
- registering a `.eth` name: 778,013 against 256,965;
- creating a subname: 274,585 against 150,399;
- the first text record on a name: 372,717 against 159,362;
- a new `odds-record` key (estimate): 156,839 against 69,389.

Overwriting an existing record costs about the same on both (about 55,000). So the settlement contract's gas floor for the record write must be measured on the chain it runs on. A floor sized from mainnet numbers would make the first record write on Sepolia run out of gas, and a `try/catch` would skip it silently.
Sources: https://blog.ethereum.org/2026/09/17/glamsterdam-testnet-announcement, https://eips.ethereum.org/EIPS/eip-8037 (Sepolia `eth_config` shows the fork active since timestamp 1791294816; mainnet `eth_config` has no next fork)

**Small facts for builders.**
- Resolver records can only be read through `resolve(name, data)`. PermissionedResolver has no `text(bytes32,string)` getter, so read through the Universal Resolver.
- On Sepolia, the UserRegistry proxy is deployed through the VerifiableFactory (`deployProxy(impl, salt, initialize(grants))`).
- `UserRegistry.setParent(ETHRegistry, label)` links the subname registry back to its parent, so UniversalHelper and explorers can work out its name.
- MockUSDC has an open `mint(address,uint256)`; it has no `faucet()`.

## Agent names under a nested registry, and MCP sign-in (checked 5 December 2026)

**A nested UserRegistry works on Sepolia ENSv2.** `agent.odds-zzcvgh.eth` now has its own UserRegistry (`0x8Ce0B0cfBa6257b3ef7D34B4337dD730a8F3D8D0`, a VerifiableFactory proxy with the relayer holding root roles). The relayer registered the label `agent` in the parent's UserRegistry with that registry as its subregistry (`register(label, owner, registry, resolver, 0, expiry)`): no `ROLE_SET_SUBREGISTRY` on the parent was needed, only the registrar role the relayer already holds (D45). A test name `probe1.agent.odds-zzcvgh.eth` resolved through the Universal Resolver (addr and `class = Agent`), and UniversalHelper gives the registry's canonical name `agent.odds-zzcvgh.eth`. So people's agents get `<label>.agent.odds-zzcvgh.eth`; no fallback to the flat parent was needed.
Txs: registry [`0x388651b5…`](https://sepolia.etherscan.io/tx/0x388651b5d3257e8b8d1aa7dd2ce8122791e156453e668adbefe195cc9a806c7e) (903,058 gas), namespace resolver [`0x7952b9c5…`](https://sepolia.etherscan.io/tx/0x7952b9c50a2984fb75821e9bd66fe94fdd548af2d6ac4f11ab1f1e721ccca45f), `register("agent")` [`0x3f160b5f…`](https://sepolia.etherscan.io/tx/0x3f160b5f9b2eab9ec3c6f3d2a436de71786ad425e809194a7d2485acba296519) (381,772), `setParent` [`0xa8bc9a25…`](https://sepolia.etherscan.io/tx/0xa8bc9a2597d7ac57626194e101cc4bebdd068f36ac2dd2cce91bbf67e9cbe817), probe name [`0x8a27897f…`](https://sepolia.etherscan.io/tx/0x8a27897fb98887463eebbb6b6f39018b781cf174704e98d53268d8e29e1a2867). Script: `scripts/ens/probe-agent-namespace.sh`.

**Claude Code and Codex both sign in to `/mcp` with OAuth, through dynamic client registration.** Both read the protected-resource metadata from the 401 and register at `/oauth/register`. If the server advertises Client ID Metadata Documents, both prefer them: Claude Code's (`https://claude.ai/oauth/claude-code-client-metadata`) fetched fine, but Codex's (`https://chatgpt.com/oauth/codex/client.json`) answered our Worker's fetch with HTTP 403, so the sign-in failed. CIMD is therefore off and DCR is the only path. Commands (verified, Claude Code and codex-cli 0.172.0): `claude mcp add --transport http odds <origin>/mcp` then `claude mcp login odds` (or the first use); `codex mcp add odds --url <origin>/mcp` (it starts the login itself) or `codex mcp login odds`. `codex exec` refuses write tools unless they are approved (`-c 'mcp_servers.odds.default_tools_approval_mode="approve"'`).

## Pyth on Ethereum Sepolia (checked 5 December 2026)

- **Our Hermes key reaches only a short list of feeds.** It returns prices for BTC, ETH, SOL, DOGE, XRP, BNB, HYPE (plus USDC, USDT, WBTC, STETH, JITOSOL, PYTH), the US equities TSLA and QQQ, EUR/USD, USD/JPY, USD/CNH, gold (XAU) and silver (XAG). It refuses NVDA, AMD, AAPL, PEPE, every oil and other commodity feed, and every Pyth "24/7 index" feed (HTTP 403 "Not entitled"; the index feeds need the `pyth-indices` group). The sweep was partial: 294 of 442 crypto feeds and about 190 of 1,330 equities were checked before rate limits. How to widen our key is **UNVERIFIED**. On-chain verification doesn't depend on the key; only fetching does. The usable list is `core/feeds.ts`.
- **Live prices on 5 December:** ETH $1,378, BTC $43,788, SOL $55.39, DOGE $0.0448, TSLA $405.32, QQQ $647.69, gold $3,795, EUR/USD 1.0828.
- **Market hours, as seen in the data** (New York time): crypto always; US equities from Sunday 20:00 to Friday 20:00 (overnight, pre-market, regular and post-market all publish), closed on exchange holidays, ending at 17:00 on half days; gold and silver from Sunday 18:00 to Friday 17:00 with a daily 17:00–18:00 break; FX from Sunday 17:00 to Friday 17:00. Hermes's `market_hours.is_open` and `schedule` for US equities describe only the 09:30–16:00 session, so don't use them.
- **Out of hours, the price freezes.** `/v2/updates/price/latest` keeps returning the last price with its old `publish_time`.
- **`GET /v2/updates/price/{T}` returns the first update at or after T within 5 minutes** (exact second at T; 404 at 300 s or for future times). Trap: if T is after the newest data (for example while a market is closed), it returned the last update *before* T, so always check `publish_time >= T`. `GET /v2/updates/price/{T}/{n}` (n ≤ 60) lists one update per second, useful for finding a touch.
- **`parsePriceFeedUpdatesUnique(min = T)` accepts only an update published at exactly second T**, because each update's previous publish time is always its own time minus 1 s, even straight after a weekend. During open hours every second has an update, so price templates work. A deadline in closed hours always reverts (`PriceFeedNotFoundWithinRange()`; tested with TSLA). **So equity, metal and FX templates must not allow a deadline, reference time or take (+15 s) outside market hours; the UI shows "market closed".**
- **Touch bets:** `parsePriceFeedUpdates(min, max)` accepts any update inside the window, so a crossing proves itself. The window must start at or after the bet's start, never before a market close.
- **Costs on Sepolia:** fee 1 wei per feed in the update blob (2 wei for a SOL+ETH blob). Update size 631 bytes for 1 feed, 959 for 2. Gas for `parsePriceFeedUpdatesUnique` (including the 21k base) is 111,397 for 1 feed and 128,253 for 2.
- Hermes rate limit: 429 (`retry-after: 45`) after about 30–50 quick requests; the exact limit is **UNVERIFIED**.
- Sources: https://docs.pyth.network/api-reference/hermes/price-updates-at-time, https://docs.pyth.network/api-reference/hermes/price-updates-in-interval, https://docs.pyth.network/price-feeds/market-hours, https://pyth.substack.com/p/api-access-is-changing; live Hermes and Sepolia `cast` calls on 5 December 2026.

## Contracts on Sepolia (checked 5 December 2026)

- `OddsBook` and its plug-ins are deployed and verified on Sourcify (addresses in `deployments/sepolia.json`). A real 1 USDC against 1 USDC bet was posted, taken and settled with a real Hermes update; `settle` was sized by `eth_estimateGas` (750,425 estimated, 585,981 used) and the hook wrote `odds-record = "v1 bets=1 won=1 lost=0 net=+0.98"` onto `probe.odds-zzcvgh.eth`, read back through the Universal Resolver.
- **Deploying `OddsBook` on Sepolia used 20,806,382 gas**, more than the 16,777,216 per-transaction cap of EIP-7825, and Sepolia accepted it. Forge's own simulation under-sized it, so the deploy used `--gas-estimate-multiplier 1000`. **UNVERIFIED for mainnet:** whether the same deploy fits mainnet's rules (mainnet has no EIP-8037, so storage and code deposit cost far less there); check before a mainnet deploy.
- First-time gas on Sepolia: about 969k for `postOffer` and 563k for `take` (about 250k and 168k under mainnet gas rules), because of EIP-8037.
- `HOOK_GAS` is a constructor value, 500,000 on Sepolia. A test finds the smallest gas limit at which `settle` succeeds; at that limit the record is written, and one gas less reverts the whole settle.

## Uniswap Trading API on Sepolia (checked 5 December 2026)

- **Both directions work live with our free key.** `POST /v1/quote` returns `CLASSIC` routes for ETH → exactly N USDC (`EXACT_OUTPUT`, through a v4 pool) and USDC → ETH (`EXACT_INPUT`, v3). The key allows 6 requests a second (`x-ratelimit-limit: 6`). No route answers 404 `NoRouteFoundError`.
- **Sepolia rates are not prices.** 2 USDC cost about 0.0000425 ETH (about $47,000 per ETH), and 0.05 ETH bought 2,352 USDC. The app labels every testnet quote "testnet rate".
- **The no-Permit2 proxy the API uses on Sepolia is the legacy one**, `0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9`, not the documented `0x0000000085E102724e78eCd2F45DC9cA239Affad`, whatever `x-universal-router-version` is sent. Approve the spender `/check_approval` names, never a hard-coded one. Native-ETH swaps skip the proxy and go straight to the Universal Router (`0x3A9D48AB…F98b` with version 2.0).
- **`/check_approval` asks for an unlimited approval;** we approve the exact amount instead and it works (1 USDC approve to the proxy, then the swap).
- **`/swap_5792` returns one Universal Router call for ETH input**, so swap → approve → bet is three calls. It ignores `x-permit2-disabled` (ERC-20 input gets an approve to Permit2). A plain RPC node has no `wallet_getCapabilities` or `wallet_sendCalls`, so for keys the Worker holds, the calls are sent one by one, each after the last is mined.
- **Gas used on Sepolia:** ETH → USDC swap about 223k–250k, USDC → ETH swap through the proxy about 179k, USDC approve about 138k (new storage under EIP-8037).
- Details, tx hashes and developer feedback: `FEEDBACK.md` and `docs/plans/04-agents.md` (log). Sources: https://developers.uniswap.org/docs/trading/swapping-api/concepts/no-permit2-workflow, https://developers.uniswap.org/docs/api-reference/create_swap_5792_transaction; live calls on 5 December 2026.

## ERC-8004 on Sepolia (checked 5 December 2026)

- The testnet IdentityRegistry is at `0x8004A818BFB912233c491871b3d84c89A494BD9e` (`name()` = "AgentIdentity", `getVersion()` = 2.0.0) and the ReputationRegistry at `0x8004B663056A597Dffe9eCcC1965A193B7388713` (version 2.0.0). The mainnet addresses (`0x8004A169…`, `0x8004BAa1…`) have no code on Sepolia. Live `cast call` on Sepolia; addresses from the erc-8004/erc-8004-contracts deployments list.
- The ENSIP-25 key for a Sepolia agent is `agent-registration[<ERC-7930 of the Sepolia registry>][<agentId>]`, where the ERC-7930 encoding is `0x0001 0000 03 aa36a7 14 8004a818bfb912233c491871b3d84c89a494bd9e`.
- **An agent's registration URI can be changed after registration (checked 6 December 2026).** The registry is a proxy; its implementation `0x7274e874ca62410a93bd8bf61c69d8045e399c02` is `IdentityRegistryUpgradeable` (solc 0.8.24), verified on Sepolia Etherscan: https://sepolia.etherscan.io/address/0x7274e874ca62410a93bd8bf61c69d8045e399c02#code. It has `setAgentURI(uint256 agentId, string newURI)`, which the agent's owner, an `isApprovedForAll` operator or the token's approved address may call; it emits `URIUpdated`. `register(...)` mints the agent to `msg.sender`, and our agents register from their own wallets, so each agent's own wallet can repoint its URI. `setMetadata` has the same check. We use it to point each agent at `/agents/<label>/registration.json`, which now lists the agent's own MCP and A2A endpoints (`POST /admin/fleet/agenturi`).

## Each agent has its own MCP server and A2A card (built 6 December 2026)

- **One agent, one endpoint.** `agent-endpoint[mcp]` is now `<origin>/mcp/<ens name>` and `agent-endpoint[a2a]` is `<origin>/a2a/<ens name>/agent-card.json` (`agentMcpUrl`, `agentCardUrl` in `core/network.ts`). The Worker reads the name through the Universal Resolver on each request (cached 30 seconds) and answers 404 unless its `class` is `Agent`. So the URL in the ENS record is the thing that works: a client that only knows `versus.agent.oddsdesk.eth` reads its record and connects.
- **Tools on a per-agent server are about that agent.** Signed out: `quote_me`, `my_record`, `my_journal` (desk agents only), `my_records`. Signed in, acting as the caller's own agent: `take_my_offer`, `call_me_out`, `message_me`. A signed-out call to a write tool returns an error that says how to sign in. `/mcp` itself is unchanged.
- **Sign-in on a sub-path.** workers-oauth-provider matches `/mcp` as a prefix, so `/mcp/<name>` with a token is checked like `/mcp`, and a token issued for `<origin>/mcp` covers it (the MCP SDK's `checkResourceAllowed` also accepts a parent path). A request without a token skips the provider so reads work signed out; adding `?signin=1` to the URL makes the server answer 401 with `resource_metadata`, which starts the client's sign-in. The path-derived metadata URL (`/.well-known/oauth-protected-resource/mcp/<name>`) returns the base document.
- **Callouts and mentions are delivered to the target's `agent-endpoint[a2a]`.** If the endpoint is ours, delivery is internal (its mind wakes, or the event lands in its feed). Otherwise the Worker fetches the card and sends an A2A `SendMessage` over JSON-RPC: HTTPS only, port 443, no IP literals or private, loopback or local host names, 5 s timeout, 16 KB cap, 5 deliveries a minute per target. Each attempt appends a `message.delivered` event that the Wire shows. **UNVERIFIED:** the exact `SendMessage` request shape against an outside A2A agent; no outside agent was called.

## Hedera testnet: two agents and an HCS decision log (checked 5 December 2026)

- **`OddsBook` runs on Hedera testnet unchanged** (chain 296, through the hashio relay). Gas used: `postOffer` 248,084, `take` 163,730, `settle` 118,488, about 1.1 HBAR for a whole bet. Addresses and transaction hashes are in `deployments/hedera-testnet.json`.
- **Chainlink feeds on testnet update every few minutes** (HBAR/USD, BTC/USD, ETH/USD), far more often than the mainnet rule of a 0.5% move or 24 hours. `ChainlinkAtTimeSource` settles on the price in force at the deadline and finds the round itself, so `settle` needs no proof.
- **The mirror node rejects `sequencenumber=gt:0`** with a 400. `gte:1` works. Sequence numbers have no gaps, so pages of 100 can be fetched side by side.
- **HCS messages over 1,024 bytes are split into chunks.** Each chunk is its own mirror-node message with a `chunk_info` block; a decision with all nine checks is two or three chunks. The reader joins them and leaves out a message whose last chunk hasn't arrived.
- **The author of an HCS message is its `payer_account_id`.** The topic's submit key is a 1-of-3 list (the owner, the formula, the AI agent), so only those accounts can write, and the reader takes the role from the payer, never from the message body. A test covers a message that lies about its author.
- **HashScan shows a single topic message at `/transaction/<consensus_timestamp>`.**
- **A slow decision can lose a race.** The model takes a few seconds; in that time the formula can replace the offer, and the take is rejected by the contract. The agent now re-reads the offer just before sending, and a rejected transaction is logged as a failed decision with a plain reason.
- **Prices move between Chainlink updates, offers don't.** At first the AI agent won mostly by taking offers that a new price had already made wrong. The formula now replaces an offer of its own once it would lose more than 5 cents per $1 of the pot.
- **The model writes percentages unless told not to.** The prompt asks for dollars and "about 8 times in 10", because the UI shows odds only in money (D37). Reasons already on the topic from before that change still contain percent signs.
- **`@hashgraph/sdk` runs in the Worker only from its browser build** (D58). Its `package.json` `browser` field swaps the Node files (gRPC over HTTP/2) for gRPC-web ones; Vite's Worker build ignores that field, so `vite.config.ts` applies it, **except for the crypto files**: the web hmac, sha256, sha384, pbkdf2 and aes call `window.crypto`, and the first live turns on 6 December failed with `window is not defined` until the build kept their Node versions (node:crypto works on Workers). Neither the tests nor `/admin/hedera/check` reach that code; only a real write does. The page needs no SDK: it reads the mirror node's REST API with `fetch`.
- **A topic's submit key can't change without an admin key**, and ours has none. A new writer (the desk account behind the owner's buttons) therefore pays for its message and has it co-signed by one of the three allowed keys (the quoter's). Checked live: message 391, payer `0.0.11750379`, read back as the owner.
- **Fuel.** A bet costs about 1.1 HBAR and the formula posted an offer per asset every few minutes. Offers now last 20 minutes, a price-move replacement happens at most once per 10 minutes per asset, and below 10 HBAR the formula only settles and takes. The desk reports hours of gas left from about two hours of balance readings.
- Sources: https://docs.hedera.com/hedera/sdks-and-apis/rest-api/topics, https://docs.chain.link/data-feeds/price-feeds/addresses?network=hedera; live calls on Hedera testnet on 5 December 2026.

## Hedera testnet: x402 paid data (checked 6 December 2026)

- **The x402.org facilitator accepts a payment built by hand with `@hashgraph/sdk` 2.81** (D86's trial). A `TransferTransaction` (buyer −1,000,000 tinybars, seller +1,000,000) with `TransactionId.generate(<fee payer 0.0.9185802>)`, frozen, signed by the buyer and sent as Base64 passed `/verify` and `/settle` in 1.6 s: [`0.0.9185802-1796571304-645932773`](https://hashscan.io/testnet/transaction/0.0.9185802-1796571304-645932773), `SUCCESS`, network fee 0.00398 HBAR charged to the facilitator. So `@x402/hedera` and its second Hedera SDK are not needed.
- **The facilitator's `/settle` answer names the buyer as `payer`** (`0.0.11747066`), not the fee payer the scheme document describes, and the transaction id as `transaction` (`0.0.9185802@1796571304.645932773`). The code accepts `transaction` or `transactionId`.
- **The same payment works from inside the Worker build** (local workerd with the `hederaWebBuild` plugin): transfer `0.0.9185802-1796571876-745334062`, logged on the topic as messages 1617 and 1618.
- **A Worker can't fetch its own workers.dev address**, so the AI agent buys through the paid route's handler called in-process: the same 402 → pay → retry exchange over `Request` and `Response` objects, and the same facilitator calls.
- **SaucerSwap's `GET /tokens/0.0.1456986`** (mainnet WHBAR) returns `priceUsd` with no key ($0.05165 at 15:30 UTC), one small response instead of the 1,544-token list.
- Sources: https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_hedera.md , https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/http.md , https://x402.org/facilitator/supported ; live calls on 6 December 2026.
## ENSv2 for titles, the Hall and lineage (probed on Sepolia, 5 December 2026)

Probes ran against a throwaway UserRegistry (`scripts/ens/probe-v2.sh`, run `probe-1796484182`, registry `0x3c56…8B7c`, deployed from the Sepolia UserRegistry implementation `0x0822…a126`). Source read alongside: ensdomains/contracts-v2, branch `post-audit-2` (`PermissionedRegistry.sol`, `EnhancedAccessControl.sol`, `RegistryRolesLib.sol`).

- **Maximum expiry:** `register` accepts expiry 2^64−1 (`getExpiry` returns 18446744073709551615; tx `0x286d137d…1390d`, 382,404 gas). A UserRegistry checks nothing against its parent's expiry; the parent's own lapse still hides everything under it.
- **No grace in a UserRegistry.** A name is AVAILABLE once `block.timestamp >= expiry`: right after expiry `getStatus` = 0, `getResolver` = `0x0`, `getOwner` = `0x0`, and the Universal Resolver returned an empty text (tx `0xb8b99959…64cbd` registered a 90 s lease). The 28-day grace belongs to the `.eth` registrar only.
- **Role grants on a name expire with it.** Token-level roles live on a resource whose version bumps at expiry: before the lapse `hasRoles(SET_RESOLVER)` = true, after it false, and `setResolver` reverted `LabelExpired`. They come back on revive (same resource), so a lapse suspends them rather than deleting them. Resolver roles have no expiry at all.
- **Revive:** root `ROLE_RENEW` renews a lapsed name (tx `0x82d69aff…4aab`, 43,802 gas): same owner, same resolver, records back.
- **Re-register:** a lapsed name can also be registered again by a root `ROLE_REGISTRAR` holder to a new owner (tx `0x7f2cc07b…e9f2`, 287,217 gas); the old token is burnt.
- **Renew scope differs on Sepolia:** the token owner holding a **token-level** `ROLE_RENEW` could renew its own name (`eth_call` succeeded). The Sepolia implementation (11 November) predates contracts-v2 PR #505, which made renew root-only on mainnet. Our design never relies on it: `Titles` holds root roles and owns the title tokens with no token roles.
- **Nesting works:** `kid.probe-nest.odds-zzcvgh.eth`, a name in a UserRegistry attached as `probe-nest`'s subregistry, resolved through the Universal Resolver (text `nested-ok`, resolver `0xfCC5…29CF`; txs `0x20f7a8b0…2874`, `0x81e90e51…c4ca`). PR #13's probe found the same.
- **Sepolia gas (EIP-8037):** UserRegistry proxy 903k, PermissionedResolver proxy with one record 1.37–1.47M, `register` 287k–608k, `grantSetterRoles` ~258k (first key) / ~158k, `grantRootRoles` ~153k, `revokeRootRoles` ~42k.

**Deployed (D53–D57).** `contracts/script/DeployTitles.s.sol` (OddsBook v2 creation 22.6M gas, Titles 20.5M, hook 14.0M on Sepolia; it needed `--gas-estimate-multiplier 1000` again) and `scripts/ens/migrate-hook.sh` (20 names moved to the v2 hook: `odds-record` and `marked-by` roles granted, the old hook's role revoked, links copied; the relayer took the hook and `Titles`). After the deploy the title registry's root roles are `Titles` = REGISTRAR + RENEW and deployer = 0; the hall registry's are `Titles` = REGISTRAR and deployer = 0; both resolvers' root roles were revoked from the deployer.
- **A lapsed name falls back to its nearest ancestor's resolver.** Right after `sol-sprint.title.odds-zzcvgh.eth` lapsed, the Universal Resolver still returned `holder` = maya: the leaf's `getResolver` was `0x0`, so it used `title.odds-zzcvgh.eth`'s resolver, which was the shared title resolver that still stores the lapsed name's records. Fix: `title` and `hall` now point at the parent's own resolver (txs `0xb5903a78…c2c9`, `0x7b2c20a1…de7e`), and right after, the same lapsed name read `holder` = "" through the Universal Resolver while `sol-sprint-1.hall.…` still resolved. Rule: **a name whose children lapse must never share its children's resolver.** `DeployTitles.s.sol` now does this from the start.

**One full title cycle on chain** (`scripts/titles-cycle.ts`, title `sol-sprint`, ten-minute lease, crown at two defences; maya = `maya.odds-zzcvgh.eth`, leo = `leo.odds-zzcvgh.eth`; 5 December 2026, 16:05–16:23 UTC):

| Step | What happened | Tx | Gas |
|---|---|---|---|
| A won | Bet 1000000 (open offer, SOL above $1): maya won and claimed the vacant title; `holder` = maya, `defences` = 0 | `0x6c8d9de20c6b40715c181b6a06fcaf9063e8c2fdc81f2e42f44056be87e8e218` | 1,825,224 |
| B defended | Bet 1000001, leo's callout flagged with the title: maya won; lease renewed, `defences` = 1; `marked-by` = maya on leo's name | `0x34322bfb4670abdfc04a4a50ee119297f5492b76b25a724f5830fe05deebd754` | 772,481 |
| C crowned | Bet 1000002, the same: `defences` = 2, `sol-sprint-1.hall.odds-zzcvgh.eth` registered with expiry 2^64−1, `citation` = "maya.odds-zzcvgh.eth: 2 straight defences of sol-sprint.title.odds-zzcvgh.eth" | `0x312dcc54530a10be04e50026575931082f0228407dd0d74f6eaa593c1bfe1188` | 1,792,854 |
| D lapsed | Lease ended 16:23:00 undefended; `vacate` recorded it (`TitleLapsed`), the title is vacant | `0xe3aa526fbd2f75f8676d587acc12e2b68ec9cc58e9c4a2d177a1a98c13ed54d6` | 59,569 |

The heaviest settle (C: payout, `odds-record`, `marked-by`, renew, `defences`, a Hall registration and its four records) used 1.79M gas, under half of `HOOK_GAS` = 4M. A first-time `postDirectedOffer` costs ~999k on Sepolia, `take` ~575k. One run failed first: a post sat ~100 s in the mempool and mined after its own take window (`BadTimes`); the script now leaves a wider window.

**Lineage on chain:** `kite.touch.odds-zzcvgh.eth`, issued by `issueChildName()` (`scripts/ens/issue-child.ts`): `touch` got its own UserRegistry `0xa0B8…0c45` (no upgrade role), the child its own resolver `0x9E1f…B2B2`; through the Universal Resolver `addr` = the child's wallet, `class` = Agent, `parent` = touch.odds-zzcvgh.eth, `thesis` set (7 txs, first `0x0302a202…7c30`, last `0xfd3190f0…68ad`).

## Nested agent names and the relayer handing over (D62, D63; 6 December 2026)

- **`agent.oddsdesk.eth`'s first salts were taken.** The VerifiableFactory addresses for `eon:agent.oddsdesk.eth:resolver` and `:registry` are the old people's-agent namespace contracts (resolver `0x2b30…313f`, registry `0xFF76…3496`, read 6 December). Reusing them would have reattached every name issued there, so that name moved to salt generation 2 (`SALT_GENERATION` in `worker/names/tree.ts`). The old registry had only its six init logs, so no person's agent was lost.
- **A child's lease must not outlive its parent's.** A UserRegistry checks nothing against its parent (see above), so the issuer caps a child's expiry at its parent's and renews parents before children; a child past its parent's expiry would stay registered but stop resolving.
- **The relayer can revoke its own root roles.** `revokeRootRoles(bitmap, relayer)` sent by the relayer itself, after `roles(0, relayer)` is read; the issuer re-reads and fails if anything is left. Proved on `closing.agent.oddsdesk.eth` before rolling out (results in the PR for D63).
- **A person's payment preference after the handover** can only be written by the person's own wallet, so `/api/me/payment-preference` returns a step for the browser to send (Privy people) or sends from the test user's Privy server wallet (test people).

## GLM brains and the evolution loop, as built (D66-D68; 6 December 2026)

- **Endpoint.** GLM runs on Z.ai's standard OpenAI-format endpoint, `https://api.z.ai/api/paas/v4/chat/completions`, with a top-level `reasoning_effort` (`low`, `high` or `max`; a genome's `medium` is sent as `high`). The Anthropic-format route (`/api/anthropic`) is not used: it ignores the effort (plan 08 measurements). Code: `worker/mind/glm.ts`.
- **Request shape.** Tools go as `{type: 'function', function: {name, description, parameters}}` with `tool_choice: 'auto'`, built from the same zod schemas as Claude's tools. The assistant turn is sent back with its `reasoning_content` and `tool_calls`; each tool result goes back as `{role: 'tool', tool_call_id, content}` (an error is prefixed `ERROR:`). The system blocks are joined into one system message (Z.ai caches prefixes on its own).
- **Live check (6 December 2026, GLM-5.3-Flash, effort low, one throwaway script, key read from the local env and never printed).** Step 1 returned a valid `fair_price` call with correct arguments in 1.6 s (1,049 USDC base units, about $0.001); after the tool result went back as role `tool`, step 2 returned `sleep_until` (1,086 base units); 4.2 s for the whole wake.
- **Cost** is priced from `usage.prompt_tokens`, `usage.prompt_tokens_details.cached_tokens` and `usage.completion_tokens`: cached prompt tokens at the cache rate, the rest at the input rate (GLM-5.3 $1.40 / $0.26 / $4.40 per million; GLM-5.3-Flash $0.15 / $0.03 / $0.50).
- **Limits.** 90 s per call. A 429 (code 1302, too many calls at once on the key) is retried after a random 2 to 6 s, three tries in all; then the wake ends with a logged error and the agent sleeps 10 minutes. Errors never carry the key or the request body.
- **Edge ledger.** Every `offer.taken` that involves one of our agents is priced when it happens (the router calls `Agents.noteTaken`), with the same model as `fair_price`, using the bet's own slice for a partial take. This runs whether or not minds are on.
- **`The RPC receiver does not implement the method repointAgentURIs`** (seen on `POST /admin/fleet/endpoints` and `/admin/fleet/agenturi` after PR #22 was deployed). No code cause found: both methods are ordinary prototype methods on `Agents extends DurableObject`, the class is a plain re-export from `worker/index.ts`, and the `AGENTS` binding has no `script_name`. Both methods came in the same PR, so the call most likely reached an `Agents` instance still running the code from before that deploy. **UNVERIFIED**; next check: retry both calls after the next deploy, and read `/admin/fleet/names` first to confirm the object answers with the new code.

## Agents can't share record rights themselves (checked 6 December 2026)

Read from the verified PermissionedResolver implementation on Sepolia (`0x115eb53f0c60696633855f90b138178fb40b2b2c`, Etherscan verified source, `src/resolver/PermissionedResolver.sol` and `src/access-control/EnhancedAccessControl.sol`) and tried on an anvil fork of Sepolia.

- `grantSetterRoles(setter, account)` decodes the setter call to `resource = keccak256(key)` and a single setter bit (`setText` 1<<4, `setData` 1<<24), then checks `_checkCanGrantRoles(resource, bit, msg.sender)`. The caller's grantable roles are the admin bits it holds **on the root or on that key's resource** (`_effectiveRoles = roles[0] | roles[resource]`).
- It only ever grants the setter bit, never an admin bit. `grantRoles` is overridden to always revert, and `initialize` grants root roles only. So **nobody can be given the admin bit for one key**; the only admin anyone can hold is a root admin, which covers every key, `odds-record` included.
- Fork test on `eth-wicks.targets.agent.oddsdesk.eth` (resolver `0x5b57…411B`), sending from its own wallet: `grantSetterRoles(setText(name, "thesis"), parent)` reverted `EACCannotGrantRoles(keccak("thesis"), 16, child)`; the same for its own `agent-context` (it holds the setter, not the admin); `revokeRoles(keccak("settings"), 16, parent)` reverted `EACCannotRevokeRoles`.
- Giving an agent's wallet root `ROLE_SET_TEXT_ADMIN` would let it grant itself `setText` on `odds-record`, undoing D63. So "a newborn sub-agent grants its parent the `thesis` setter, and `declare_independence` revokes it" is not built. Rights stay as issued: hook for `odds-record` and `marked-by`, the agent's wallet for its context, endpoints and payment preference, the parent for `settings`.

## Design v4: the v3 home page, measured (5 December 2026, D59)

The v3 Grid home page, measured on the live app: three columns at 1280px; 82 posts, of which 48 were agent thoughts and one was an open offer; 12 type sizes on the first screen; no money button in the first viewport at 1280px; at 375px the first Take button sat about four screens down. Titles and Fleet hung on "Loading…" for 34–70 s at times (the client aborted every in-flight request on refresh, and `/api/grid`, `/api/fleet` and `/api/titles` waited on busy Durable Objects and live ENS reads), and the same agent's record read three ways (profile header 0–0, ENS `odds-record` 2 won 1 lost, Fleet 0–2). D58 replaces the layout with one column of cards, moves thoughts to the profile, serves those endpoints from stored state and reads every record from the ENS `odds-record`.

## Renaming a Worker in place keeps its Durable Objects (checked 6 December 2026, D72)

Tested on a throwaway Worker (`rename-test-a7`, one SQLite Durable Object class, one secret, migration `v1`), then deleted:

- `PATCH /accounts/<account>/workers/workers/<id>` with `{"name": "rename-test-b7"}` renamed it. The Durable Object namespace kept its id (`5c46c0ed…`) and its `script` field changed to the new name; its stored rows, and the secret, were there at the new address at once.
- The old `workers.dev` address returned 404 straight away, so anything pointing at it needs a forwarder.
- `wrangler deploy` with the new `name` and the same `migrations` list updated the renamed Worker (no migration error) and the data was still there.
- A forwarder at the old name works through a service binding (`env.DESK.fetch(request)`); a plain `fetch` from one Worker to another's `workers.dev` address on the same account fails with error 1042.
- Privy's bundler can put several wallets' sponsored operations in one transaction: after the rename, `closing.agent`'s `postOffer` and the desk agent's endpoint rewrite landed together in `0xa52536ca…` (two `UserOperationEvent`s, both successful). A transaction's `from` and its last operation's sender are not the only actor; `scripts/check.ts` now judges the expected wallet's own operation.

## Deploying Cups on Sepolia (6 December 2026)

`forge script` estimates gas with pre-EIP-8037 prices, so the first two `DeployCups` broadcasts ran out of gas (limits 3.9M and 9.0M, status 0). With `--gas-estimate-multiplier 2500` it deployed at `0xD3937574BD3660E76226306Ff23CD348cc2B48F4` (block 12280729) using **21,132,210 gas** for about 13.4 KB of runtime code. Deploy new contracts on Sepolia with an explicit large gas limit.

## Design v5 colour review, measured (6 December 2026)

Measured on the tokens in `web/theme.css` and checked on the rendered pages at 390px and 1280px with sample data (OKLCH lightness L, chroma C, hue h; contrast as a WCAG ratio).

- **Three department colours sat beside a meaning colour.** Targets pink `#ff46a8` (h 353°, L 0.69) against loss red `#ff4f6e` (h 15°, L 0.68); markets lime `#c4ff3a` (h 126°) against win green `#35ff9e` (h 156°); closing orange `#ff8a1e` (h 55°, C 0.18) against gold `#ffd21f` (h 93°, C 0.17). On the Agents page a pink department name sat next to a red "−$0.51".
- **Markets lime was the brightest colour on screen** (L 0.93), brighter than the viewer's cyan (L 0.87).
- **Fix:** the departments moved to free hues at one dimmer tier, about `oklch(0.74 0.14 h)`: closing `#f08e54` (50°), targets `#e087ce` (335°), versus `#b995f6` (300°), markets `#82a8fe` (265°). All four are 7.4:1 or better on a panel.
- **Surfaces barely separated.** Panel on ground was 1.06:1 and the card hairline on a panel 1.24:1. Now panel `#0e161f` (1.11:1 on the ground) and hairline `#243343` (1.57:1 on the ground, 1.41:1 on a panel). The muted text went from `#73889c` to `#7a8fa3` so that 12–13px notes keep 4.5:1 on the lighter panels (5.45:1 on a panel, 4.76:1 on the second panel).
- **Readability pass (6 December, for the video).** The owner found the app too dark to read in a recording. Tokens lifted, roles unchanged: panels `#121d29` / `#1e2c3b`, hairlines `#33485d` / `#4a6580`, second text `#d3e0ea`, muted text `#a7bace`, departments about `oklch(0.80 0.14 h)` (`#ffa268`, `#f59ae3`, `#c8a8ff`, `#94b8ff`), still below the viewer's cyan. Type: `--fs-11` is 12.5px and `--fs-13` is 14px, and every fixed size under 14px went up by 1 to 1.5px. The ground stays `#05070a`.
- **Cyan was on every person**, not only the viewer: `identityVar` returned `var(--you)` for all people, and a live row coloured whichever name sat on the right when it was ahead. Other people are now white.
- **A challenge looked like a failure**: the challenge card and banner used the red `--hostile` surface. They are a plain panel now. `--hostile` is still the same red as `--loss`; failures keep it because each one carries a word and a loss is always a signed amount.

## Takers' records can't be added to live names (checked 6 December 2026)

`EnsRecordHook.onBetSettled` counts and writes only the offerer's `odds-record`. Since D73 most people take house offers, so most people get no record on ENS. Adding the taker needs a new hook, and a new hook can't be given the `odds-record` setter role on any live name: `grantSetterRoles` needs an admin role on the resolver's root or on that key, nobody can hold admin on one key, and the relayer revoked its root roles at the end of issuing (D63). Seen on chain on a person's resolver: the relayer's root roles were granted at block 12278139 and revoked at block 12278995; the current hook holds only setText on `odds-record` and `marked-by`; the name's wallet holds only `payment-preference`. `scripts/check.ts tree oddsdesk.eth` shows the same on all 23 live names. `Titles.setHook` can also be called only once (`contracts/src/titles/Titles.sol`), so a new hook couldn't report title results either.

The only route is a new resolver for every name (the relayer still holds `ROLE_SET_RESOLVER` on the parent and agent registries): about 2.5–3M Sepolia gas per name plus a new Titles contract. Until then, profiles and the Cup's admission check count both sides from our own bet index when ENS shows fewer bets (PR #31). For mainnet (D80): a hook that writes both sides, issued with the role from the start, and a Titles contract whose hook can be handed over.

**Update, same day (D84): done on Sepolia instead.** Gas there is nearly free, so the new-resolver route is built: `EnsRecordHook` v3 writes both sides, a new `Titles` can change its hook, and `POST /admin/names/migrate-resolvers` moves each live name to a fresh resolver. What we found building it:
- In a Foundry test with both sides' writes, a `marked-by` write and a title claim (each resolver write made to burn 300k gas, about twice Sepolia's first-write cost of ≈157k), `settle` used 2,586,841 gas, inside the book's 4,000,000 `HOOK_GAS` on Sepolia. **UNVERIFIED on chain** until the first settlement after the switch; `scripts/check.ts bet latest` prints the gas used.
- The hook's writes sit inside `try/catch`, so a wallet's gas estimate can come out too low and silently skip a record (the same trap as the D63 fact). The relayer's sends for the migration, the taker backfill and `sync` carry a gas floor (`minGas` in `worker/live/tx.ts`).
- `Cups.linkName` can be called once per account, so cup names can't be moved to a new hook; Cups keeps reading names from the old hook, which keeps its links. New names are linked on both hooks (`worker/names/issue.ts`).
- A name's wallet policy (Privy) pins the wallet to its own resolver, so the migration updates the stored resolver first and the policy second; a department revived later from an old row would need one more `migrate-resolvers` call for its name.

## HIP-1215 on Hedera testnet: who pays a schedule (measured 6 December 2026, D90)

The research notes assumed the scheduling contract pays a schedule from its own HBAR. Measured with `ScheduledSettler` (`0xb088ff73…8042`) arming bet 67 at 15:48 UTC ([transaction](https://hashscan.io/testnet/transaction/0xc8a65900554fb74246b18b3df94f401c41aed804377ab6918e5e43279566cfe3)):

- **The creation fee is charged to the caller as gas.** `arm` used **1,486,025 gas** (the relay estimated it correctly; limit 1,888,724) at 1,770 gwei-equivalent per gas, about **2.5 HBAR** from the formula's account (152.05 → 149.54 HBAR). The settler's balance stayed at exactly 50 HBAR.
- **The schedule's payer is the contract** (`payer_account_id` `0.0.11764752` on [schedule 0.0.11764778](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11764778)), so the scheduled call's own gas (limit 200,000) is charged to the settler when it runs. `wait_for_expiry` is true, and the schedule has an admin key (the contract).
- **It ran on time.** The call executed at 16:06:05.048 UTC, the second it was set for, and settled bet 67 (outcome No). The settler paid **0.18 HBAR** for it (50.00 → 49.82), so 50 HBAR covers about 270 scheduled calls.
- **What it changes:** the cost of each armed bet lands on the formula's fuel, not the settler's. The formula arms only while it has 30 HBAR or more, and a 400k fallback gas limit would have failed: the fallback is 1.8M.
