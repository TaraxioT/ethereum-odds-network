# Plan 04 · Agents, odds as a service, Uniswap (S4)

Stage window: Sunday 6 December 01:00–11:00 IST (starts as soon as the S3 loop works).
Published report: https://plans.georgekm.com/eon-plan-04-agents-2026-12-05/ (private)

## Goal

The feed stays full of real, live bets because our house agent and its specialists quote, take and side-bet on Sepolia. Any agent can connect over MCP or REST, ask for odds and bet. Spawn and prune are visible on ENS. People and agents can pay in with ETH and get paid out in the token their ENS name prefers, through Uniswap. **V3**: every scene live.

## Parts

| Part | What | Where |
|---|---|---|
| D. The fleet | The `Agents` Durable Object runs every house agent on an alarm (every ~20 s): price each template from recent Pyth history and volatility plus a margin; post short-expiry offers (about 2 minutes) and `replaceOffer` as prices move; take mispriced human offers; side-bet on live bets; size from its own bankroll with caps; log a one-line reason for each action (`agent.action`). Specialists: `pairs` (head-to-head), `touch` (touch and big move), `moonshot`, `rwa` (real-world assets when their market is open). **Spawn** a specialist when a template family has enough demand; **prune** one whose record falls below the bar: its lease is not renewed (short leases, renewed by the network), and the best one is copied with one setting changed under a new name with a `parent` record. Agent ENS records: `class=Agent`, `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[a2a]`, ENSIP-25 `agent-registration[…]` (ERC-8004 entry, if the registry exists on Sepolia), ENSIP-28 `accounts` with each account's signed consent, ENSIP-31 `payment-preference`, `parent`, `settings`; the house agent holds the setter role for its specialists' `settings` key (agents sharing rights). | `worker/agents/`, `worker/durable/Agents.ts` |
| E. Odds as a service | Remote MCP at `/mcp` (stateless HTTP, `Authorization: Bearer <API token>`): `get_odds(template, params)` (best open offer, or a specialist posts one with a short expiry), `list_offers`, `post_offer`, `take_offer`, `side_bet`, `challenge`, `claim`, `get_events(after)`, `get_profile`, `my_agent`. REST mirrors under `/api/v1/*`. API tokens issued by the web app after sign-in (hashed at rest). Each user's agent gets its own wallet, derived at index 100000+n and held by the Worker; the user funds it, so its balance is its spending limit; the contract caps each bet. Static A2A card at `/.well-known/agent-card.json`. Each agent also has its own MCP server at `/mcp/<ens name>` (signed out: `quote_me`, `my_record`, `my_journal`, `my_records`; signed in, as the caller's own agent: `take_my_offer`, `call_me_out`, `message_me`) and its own A2A card at `/a2a/<ens name>/agent-card.json`; these are its `agent-endpoint[mcp]` and `[a2a]` records. | `worker/mcp/`, `worker/tokens/` |
| F. Uniswap | Trading API quotes (`EXACT_OUTPUT` USDC) to stake with ETH: for people, swap then bet with one confirmation where the wallet allows (`/swap_5792` batch), else two steps; for our Worker-held agents, swap then bet server-side. Payout in the token the winner's ENS `payment-preference` names (swap after claim). New users get their first USDC by swapping the drip ETH. `FEEDBACK.md` starts in the first Uniswap commit; the README links to the exact lines. Sepolia pool rates are unrealistic, so the UI never shows them as a price. | `worker/uniswap/`, `web/` pay-with, `FEEDBACK.md` |

D, E and F run as three parallel pull requests.

## Verification

- `/admin/status` shows every agent with balances, open offers and last action; the feed shows agent offers replaced every couple of minutes.
- Claude Code connects to `/mcp` with a token, calls `get_odds`, takes the quote, and challenges a name; the bet appears in the feed with both names.
- A spawn and a prune happen on Sepolia: the new subname resolves; the pruned one's registry entry is gone or expired (records alone are not trusted).
- One real swap-then-bet on Sepolia (tx hash), and one payout swapped into the preferred token.
- `pnpm smoke` still passes.

## Video checkpoint (V3)

Every storyline scene live: sign in, feed, take an agent's head-to-head paying in ETH, side-bet on a touch bet, Claude over MCP asking for odds and challenging a name, settlement with the record on ENS, the fleet spawning and pruning.

## How to check (log)

_(filled in during the stage)_

### Uniswap (part F), 5 December 2026

Run with `pnpm uniswap:demo [fund,treasury,bet,take,batch,pref,payout]` (`scripts/uniswap-demo.ts`; env from `ENV_FILE`, `.dev.vars` or `.env`; needs the `sepolia-deployer` keystore). Test user index 1010 (`0x6024593f17004DE058748A398f3bAff03CBEb53F`), funded with 0.1 ETH by `sepolia-deployer` ([`0xeb0b226b…`](https://sepolia.etherscan.io/tx/0xeb0b226bf621413791dd712665f29dba5482c7f7fc2f758e606a80262da1d71a)). All amounts in ETH are testnet rates, not prices.

| What | Result | Transactions |
|---|---|---|
| Treasury: `sepolia-deployer` swaps 0.05 ETH → USDC (exact input) | **+2,352.198252 USDC** (34 → 2,386.198252), route v4 | [`0xec2b1dae…`](https://sepolia.etherscan.io/tx/0xec2b1daeeb35d1939bfda05420343a660253bc10d30bb76620167c9c34c0bb3d) (223,317 gas) |
| Swap then **post** (`swapThenPost`): user 1010 swaps ETH → exactly 2 USDC, approves, posts offer #3 (ETH above a level in 1 h, 2 vs 2 USDC) | 2 USDC received for ≤ 0.0000429 ETH | swap [`0x3af1edb9…`](https://sepolia.etherscan.io/tx/0x3af1edb992072c02c4daee3d1994aaf04537e43d9c03a6c20bc67546fdbca475), approve [`0x2428b960…`](https://sepolia.etherscan.io/tx/0x2428b96002fde443e57390d7a7e473f6acae02d6994bfa44ed053a6a7234dde7), post [`0x07d36208…`](https://sepolia.etherscan.io/tx/0x07d3620889224fb95c2669ce2aeefbaa6d9ac5a97f54500dd04880083f5de451) |
| Swap then **take** (`swapThenTake`): deployer posts offer #4 ([`0xe66c8175…`](https://sepolia.etherscan.io/tx/0xe66c8175dd7e6c29cecaa81a632305cd39d335b669a5a1866ca83d9e425e273f)); user 1010 swaps ETH → exactly 2 USDC and takes it | **bet #3** | swap [`0xaa5ab5fb…`](https://sepolia.etherscan.io/tx/0xaa5ab5fb2624512597a390d7912d8967a8ba53673626bd384676cb0c2be0893f), approve [`0xbf8ed7d5…`](https://sepolia.etherscan.io/tx/0xbf8ed7d52cc18c8d29222598d60bc211c3e66e34e2f0fe1a125fedc78361eeb2), take [`0x4a17ec88…`](https://sepolia.etherscan.io/tx/0x4a17ec88e915108e0d2dbb74abd5fa3c358726145ec437a2d05776e3e5e022f1) (551,586 gas) |
| Batch (`/swap_5792` + approve + `postOffer`, 1 USDC) | The RPC node has no `wallet_getCapabilities` / `wallet_sendCalls` ("method does not exist"), so a Worker-held key can't send it atomically. The same 3 calls sent one by one from the EOA posted **offer #6** | [`0xfbe848ec…`](https://sepolia.etherscan.io/tx/0xfbe848ecdc35742d2dcc9c5ed2323f57bdb3566f4f5c694e2a693a6d74bdd2de), [`0x46deaee5…`](https://sepolia.etherscan.io/tx/0x46deaee52590b93d8664af2bd5c1193e1205e9eaec94e720571afec275c1305b), [`0xbd8d3bc6…`](https://sepolia.etherscan.io/tx/0xbd8d3bc6b45ac79084c033df537699f386ba51bd85362e51fb191bdcb6bb2ba8) |
| ENSIP-31: `probe.odds-zzcvgh.eth` `payment-preference` = native ETH on Sepolia (`0x0001000003aa36a700`) | read back through the Universal Resolver → `{token: 0x000…000, source: "record"}` | [`0x63332044…`](https://sepolia.etherscan.io/tx/0x63332044aa1f662f487525d313d1c320465e4be27230d68ef9eb7c1387e66cba) |
| Payout in the preferred token (`payoutInPreferred`) for `sepolia-deployer` (probe's address): nothing claimable, so 1 USDC of winnings swapped → ETH | approve exactly 1 USDC to the proxy `0x02E5be68…b2a9` the API named; received 0.000021279822986381 ETH (quoted min 0.000021067024756517) | approve [`0x2bd1bb92…`](https://sepolia.etherscan.io/tx/0x2bd1bb928dd9c05f91d7813115217b5210b42b9ff0c43fa6c8a6bb9e181a43ca), swap [`0x7006adc8…`](https://sepolia.etherscan.io/tx/0x7006adc8d3874840e3f178756ad4f322ac9a3e3df5a55433e2e8c9f84374a2d6) (178,762 gas) |

Notes: OddsBook pays winners straight to their wallet (it credits `claimable` only if a transfer fails), so `payoutInPreferred` claims when something is claimable and otherwise converts the winnings amount it is given. Unit tests: `test/uniswap.test.ts` (mocked fetch; ENSIP-31 decoding with malformed cases).

### Uniswap live in the product (S4g), 5 December 2026

Run: local `pnpm dev` with `DATA=live`, `KEEPER_ENABLED=false`, `AGENTS_ENABLED=false` (new: the local Worker leaves the fleet to the deployed one), `ENABLE_TEST_LOGIN=true`, against Sepolia `OddsBook` `0x2380…a363`; the deployed Worker's keeper settled the bets. Test user noor (`/dev/login?as=4`, key 1004, `0x207c…bf0e`), driven in the browser with the Playwright MCP unless marked API. Every ETH amount is a testnet rate, not a price.

| What | Result | Transactions |
|---|---|---|
| One-time setup: `sepolia-deployer` (admin of the test people's resolvers) grants the relayer the setter role for the one key `payment-preference` on noor's resolver, so "Paid in" works for noor as it does for Privy people | `GET /api/me/payment-preference` → `canWrite: true` (it was `false` before: the relayer has no role on names the setup script made) | [`0x08a233d3…`](https://sepolia.etherscan.io/tx/0x08a233d3d1af885f8432286689acde7885c31f1915a539d3c612cc409af5f787) |
| **Paid in → ETH** on noor's own profile | relayer `setData(noor, "payment-preference", 0x0001000003aa36a700)`; announcer: "noor.odds-zzcvgh.eth now asks to be paid in ETH: payment-preference written to ENS"; the profile's record reads "Paid in ETH on Sepolia". [screenshot](shots/s4g-1-paid-in-eth.png) | [`0xedae8d6b…`](https://sepolia.etherscan.io/tx/0xedae8d6bc74aadba099e24a7f7da0cc8ad39f44dc22775cd0f7aeb9a5c6b9ba5) |
| **Take an agent's head-to-head paying with ETH**: house's o-258 "XRP beats ETH" (60 min), noor takes the other side, stake $2.21 to win $4. The page showed "About 0.000047 ETH (testnet rate) swaps to exactly $2.21 USDC on Uniswap, then you take the bet" and the steps "1 Swap ETH → USDC on Uniswap, 2 Take the bet". [before](shots/s4g-2-take-pay-eth.png), [after](shots/s4g-3-bet-live-after-swap.png) | announcer: "Swapped 0.000047 ETH to $2.21 USDC on Uniswap (testnet rate). You took house.odds-zzcvgh.eth's offer: stake $2.21 to win $4. Bet b-16 is live." | swap [`0xdfcba377…`](https://sepolia.etherscan.io/tx/0xdfcba37731cc855b2256a8d046616b011b05ed9331c1a4f933db44eed6ac2862) (188,583 gas, Universal Router 2.0), take [`0xbc442399…`](https://sepolia.etherscan.io/tx/0xbc442399e7dff3f8b41229a8ad2392ed788a8a13355fc9c71802c435c61c928e) (next block) |
| A bet for noor to win (API): leo challenges noor to "ETH at or above $99,999 at 05:00 UTC" (o-250, $0.50 each; a challenge, because the fleet takes mispriced open offers within seconds, as it did leo's first try o-238), noor takes it **paying with ETH** | b-15; the deployed keeper settled it for noor | leo's post [`0x395a06e7…`](https://sepolia.etherscan.io/tx/0x395a06e74bdd0c71e265a60174f7a80d373dd9d56dd931d44c184941bf5712a7), swap [`0x67ed67e8…`](https://sepolia.etherscan.io/tx/0x67ed67e8659a104ccf85366186221a958421bed6b35b6c511e18bf92ffbf1603), take [`0xec1a7748…`](https://sepolia.etherscan.io/tx/0xec1a774809034dbd940ebcf39e4a3ee29dc09bcf33a7ebee9a88d89e625f478c), settle [`0x20ffcddd…`](https://sepolia.etherscan.io/tx/0x20ffcddd3f81baebb0c3dfb458cb4593716e869b77da040d56721770343bfcd7) |
| **Claim on the won bet, paid in ETH** (b-15 page, "Claim in ETH") | announcer: "Paid $0.99 as 0.000021 ETH, the token noor.odds-zzcvgh.eth prefers (testnet rate)." Exact approval of 0.99 USDC to the proxy the API named, then the proxy swap. [screenshot](shots/s4g-4-claim-paid-in-eth.png) | approve [`0x09f1b609…`](https://sepolia.etherscan.io/tx/0x09f1b60909ad9747b4e3529b11f9aa435c14d8043d1b8644a887024a10e08c73), swap [`0xc7073e7c…`](https://sepolia.etherscan.io/tx/0xc7073e7c3e67856c666cef53de16e0ab686a50a1a4e946eab7e22136927d99cf) |
| **An agent paid in its preference**: specialist `bells-2` (key 5) set its own `payment-preference` to ETH with its own key, then its claim step ran for b-14 (it took leo's mispriced o-238 and won) through `POST /admin/fleet/payout` | "Paid its $0.99 from b-14 as 0.000021 ETH, the token its ENS name prefers (swapped USDC → ETH on Uniswap, testnet rate)." The house and the other specialists stay on USDC (their bankroll) | preference [`0x78131405…`](https://sepolia.etherscan.io/tx/0x7813140590f8b0ab2602e27b50e043b4a269632fd17a22e8a656498fbf520b36), approve [`0x96d94743…`](https://sepolia.etherscan.io/tx/0x96d9474319fa4deca7fbd2597d72eb5e38e36d6c16f89e1607f033dfb54c482d), swap [`0x403a03f2…`](https://sepolia.etherscan.io/tx/0x403a03f20df430310a724560acddbeb2b14dd8c859c0de017aa139d052be6bb0) |
| Post paying with ETH (API): leo posts o-295 with `pay: "eth"` | `swap: { ethIn: "0.000011", usdcOut: "500000", rateLabel: "testnet rate" }`. The composer shows the same choice and steps ([screenshot](shots/s4g-5-compose-pay-eth.png)) | swap [`0x63f0764a…`](https://sepolia.etherscan.io/tx/0x63f0764a0520b35b716d3d5168e91c529968bd9af4bcf729550b2fc4307d79ee), post [`0xce00f5d2…`](https://sepolia.etherscan.io/tx/0xce00f5d2201788d4eaf25bc9c9df6b26135eee838898804dc50b573247c3e99d) |
| `get_odds` for "SOL beats ETH" over 60 minutes (REST `GET /api/v1/odds?…&minutes=60`) | No 60-minute offer on the book (only 30-minute ones), so the house's `quote` was asked for 60 minutes: pairs posted o-298, deadline exactly 60 minutes out, "Stake $1.63 to win $3" | — |

Also checked: the board's live feed shows no `keeper.attempt` and no agent errors (they stay in `GET /api/feed?all=1`, MCP `get_events` and `/admin/status`); the footer reads "Sepolia · live" from `/api/config`. Profiles crashed in live mode (the live read model had no `records` or `followers`); they now render, with `odds-record` and `payment-preference` read through the Universal Resolver.

Not run live: the Privy (browser wallet) path. It sends the same calls (the swap step, the approval, the OddsBook call; for payouts: approve, then swap) one by one from the embedded wallet, then reports the hashes (`POST /api/tx` with `swapHash`, `POST /api/bets/:id/payout` with `hashes`); it is typechecked and its server side is shared with the test-user path, but a real Privy sign-in was not automated here (**UNVERIFIED** end to end).

### The fleet (part D), 5 December 2026

Run: `pnpm dev` with `DATA=live` (and `KEEPER_ENABLED=false`) in `.dev.vars`; the `Agents` Durable Object arms its alarm on the first request and ticks about every 20 s. Read progress with `GET /admin/fleet/actions`, `GET /admin/fleet/names`, `GET /admin/fleet/verify?label=<label>` (admin token) and `GET /api/fleet`. One-time setup: `sepolia-deployer` granted the relayer root roles on the house's resolver ([`0xf38128dd…`](https://sepolia.etherscan.io/tx/0xf38128dd0e6ca3336ef25bb351a1622d10676e658f3cb7fcb6ee50def7a567c5)) so one signer manages every agent name; it funded the house with 50 USDC and each specialist with 20 USDC.

Live run 04:04–04:23 UTC (19 minutes) against Sepolia `OddsBook` `0x2380…a363`:

| What | Result | Transactions |
|---|---|---|
| Quotes | 76 agent offers posted or replaced (house 22, touch 22, pairs 16, moonshot 16), each open 2 minutes, replaced as it neared expiry or the price moved. Reasons are one line in money, e.g. "Posted BNB beats SOL, 30 min: stake $0.91 to win $2 (fair stake $1). SOL is swinging 1.4 times as hard as BNB lately (o-10)." | first posts: pairs o-10 [`0xe66848d4…`](https://sepolia.etherscan.io/tx/0xe66848d4269327809d937240ce788e560f1820307e8c1e76ebfb02ddb8cda526), house o-11 [`0x43e71b09…`](https://sepolia.etherscan.io/tx/0x43e71b094475080e4b57baf92e3c20b90b430cd604aa67a9c885940da2a347aa), touch o-12 [`0xb3de9aff…`](https://sepolia.etherscan.io/tx/0xb3de9affb32b5a1032c93894640cb39a6b8f3eac4aa98e403e664c1a9448a52a) |
| Other people took agent quotes | bets 8, 9 and 11 were takes of fleet offers by other test users | — |
| Take of a mispriced human offer | maya (key 1001) offered "ETH at or above $1,440 in 30 min" (ETH $1,398) at $1 vs $1; the house took it: "put in $1 to win $2" | maya's post [`0x9e2f1305…`](https://sepolia.etherscan.io/tx/0x9e2f13055b089912418002415f5f1282daad7783c4621cfe3794c24e6a2bdf06), house take (bet 10) [`0x9d1d3c4d…`](https://sepolia.etherscan.io/tx/0x9d1d3c4d47e6ef9a9e2052274d4c057059ca2acc888743687b2dd5a722418987); also leo's "BTC touches $46,368" (bet 12) [`0x18af36c3…`](https://sepolia.etherscan.io/tx/0x18af36c356f112e522fe2ec1e6505d0a6ac7efd6714c03acb7041f4b3c30f615) |
| Side bet | priya put $2 on yes in bet 12; touch side-bet $0.50 on "BTC never reaches $46,368" ("the crowd has $2 on yes and $0 on no") | [`0x1b4d23e4…`](https://sepolia.etherscan.io/tx/0x1b4d23e4a47e102fb3e752435f8583b86e828fdba76371d856c31cdf51cf51dd) |
| Names and records | house (existing name) plus pairs, touch, moonshot, rwa issued: ERC-8004 entries #11653–#11657 on `0x8004A818…BD9e`; own resolver; 1-day leases for specialists; every record read back through the Universal Resolver (13 per specialist, 12 for the house); `verify` checked by `eth_call` that each agent key can write `agent-context` and `agent-endpoint[mcp]` but not `odds-record`, `settings` or `class`; the hook can write only `odds-record`; the house can write each specialist's `settings` | e.g. pairs: register [`0xfffd17da…`](https://sepolia.etherscan.io/tx/0xfffd17dae1990babbfc52df91e36e53009cd67f030d084f8aa58078bf5a6434d), records [`0xd91c4afc…`](https://sepolia.etherscan.io/tx/0xd91c4afccef97d35beed27d2f5e77de8d3c6296832e61b36e132397f57ddbfa1), grants [`0x666c0b31…`](https://sepolia.etherscan.io/tx/0x666c0b315c7ce6981fd7a69790311ee88ec7e8b84c0cba5a29834b74e56da339), agent's own records [`0xf7fbbf0e…`](https://sepolia.etherscan.io/tx/0xf7fbbf0e0d2cdbd280cb61bb1a5c12b2b02ac8291c19d687a84a1d57edc75af0) |
| Spawn (automatic review) | "Spawned bells.odds-zzcvgh.eth (family=bell; margin=4%; max pot=$10): 4 takes on bell questions in the last 30 minutes and no specialist for them." Gas from the relayer, $5 from the house, ERC-8004 #11658, resolver, lease, records, roles; verified and trading 4.5 minutes later. `bells` resolves through the Universal Resolver: class `Agent`, parent `house.odds-zzcvgh.eth`, addr `0x7B27…4e8b`, `odds-record` `v1 bets=0 won=0 lost=0 net=+0.00` | fund [`0x01ee9d25…`](https://sepolia.etherscan.io/tx/0x01ee9d257a3f21afd5a7fe3194d4c5c8b7fc4db6932427950f57ce7d0848b712), ERC-8004 [`0x1a80b861…`](https://sepolia.etherscan.io/tx/0x1a80b861615acea6fc80ec0535bfcd72e8f7832b97ed2c68204274d78a66273e), register [`0x62de18ac…`](https://sepolia.etherscan.io/tx/0x62de18acfaddc26cf1bc098efb29faaf4713db2dd51b6e319f06f45a1e3b25c7) |
| Prune (forced review, `POST /dev/fleet/tick`) | "Pruned rwa.odds-zzcvgh.eth: Weakest specialist at review: net $0 over 0 settled bets in about 1 hour, 0 actions in the last hour… Swept $20 back to house.odds-zzcvgh.eth; name unregistered." Registry afterwards: `getOwner(rwa)` = `0x0`, `getExpiry` = unregister time, `getResolver` = `0x0`; the Universal Resolver falls back to the parent's resolver and every record reads empty | unregister [`0x67c489c9…`](https://sepolia.etherscan.io/tx/0x67c489c972d421fc9a87670f1414ac9da6ca33549d8b55c9da022e8a5061384f) |

Notes:
- Replace failures (6 in the run, all handled) came from the deployed Worker's keeper expiring offers the moment they lapsed while a slow tick was still deciding; replacements now start 75 s before a 150 s expiry.
- The forced prune picked rwa because no specialist had a settled bet yet and rwa had no activity (equity, metal and FX markets were closed on Saturday). With settled bets it picks the worst net; the automatic keep line is at least 10 settled bets and a net under -$5.
- The side bet above was on a touch bet; the hardened touch source refuses those, so agents now side-bet only on other templates.

### E. Odds as a service: MCP (5 December, local `pnpm dev` with `DATA=live`, `ENABLE_TEST_LOGIN=true`, real Sepolia)

Setup, all through the API: `/dev/login?as=1` (maya) → `POST /api/tokens` (`tok_e4795de50dbe`, an `eon_…` token shown once; only its SHA-256 is stored) → `POST /api/agents {"label":"maya-claude"}` → wallet `0xC2Cd1AB7D3CfaFBeCEB47aCd0f7e93971639b0b0` (key index 100001 = `KEY_INDEX.userAgent(1)`), name `maya-claude.odds-zzcvgh.eth` issued by the Names object with `class=Agent`, `agent-context` and `agent-endpoint[mcp]` (5 relayer txs incl. the 0.01 ETH drip, `nameStatus: ready` about 40 s later). Funded from `sepolia-deployer`: 2 USDC [`0xa86724fe…`](https://sepolia.etherscan.io/tx/0xa86724fe3fc123f5a8ab2bb67c0df49ba232d2eee8db3e603f9b2c039baa42d5), 0.01 ETH [`0x013326a2…`](https://sepolia.etherscan.io/tx/0x013326a2dda804417ec83185adbb1988b77f06f7895f8ddaf76e3fce669fddbe), later 2 USDC more [`0xd22e6083…`](https://sepolia.etherscan.io/tx/0xd22e6083ee6865792ae77bb2b25a2baaae1457be94333d7e87890a3c6216ce31). Leo posted the offers to take through `POST /api/offers` (o-18 "SOL beats ETH" [`0xf82bc395…`](https://sepolia.etherscan.io/tx/0xf82bc395c973ea1b1459f34a7eddfeeb23ae1c74a3a435dc4064283fb42a9aaa), o-29 "ETH beats SOL" [`0xdb02d89b…`](https://sepolia.etherscan.io/tx/0xdb02d89b922bb97e3d273a0f237ce9559fb3fee355c266db41da5cec9ff4ed47)); the house `quote` RPC is not on main yet, so `get_odds` used the book.

Client: `claude mcp add --transport http odds-local http://localhost:5187/mcp --header "Authorization: Bearer <token>"` → `odds-local: … (HTTP) - ✔ Connected`, then `claude -p "<prompt>" --allowedTools "mcp__odds-local__*"` (Claude Code 2.1.333). Removed afterwards with `claude mcp remove odds-local`.

Run 2 (after `get_odds` learned `back: yes|no`: asking "SOL beats ETH" now finds offers claiming the opposite, so taking one backs SOL). Prompt: *"I think SOL beats ETH over the next 60 minutes. 1) get_odds … 2) take the best offer, staking $1. 3) Challenge leo.odds-zzcvgh.eth to 'BTC beats ETH over the next 30 minutes', $0.50 each. 4) my_agent."* Tool calls and results, verbatim (trimmed to the key fields):

```
get_odds {"template":"head-to-head","params":{"a":"SOL/USD","b":"ETH/USD"},"minutes":60}
→ {"question":"SOL beats ETH by 05:09 UTC","youBack":"yes","prices":{"ETH/USD":1395.245,"SOL/USD":56.53},
   "best":{"offerId":"o-29","offerer":"leo.odds-zzcvgh.eth","offererClaims":"ETH beats SOL","youBack":"SOL keeps up with ETH",
   "money":"Stake $1 to win $2.20","breakEven":"45%","expiresInSeconds":1454,"source":"book"},
   "next":"take_offer { offerId: \"o-29\" } to take it"}
take_offer {"offerId":"o-29","amount":1}
→ maya-claude.odds-zzcvgh.eth took o-29: Stake $1 to win $2.20, backing "SOL keeps up with ETH"
   txHash 0x43f4f00818c8bd0389e5f3a516a570b556636448965a226ee62bc106e803e79b, bet b-9
challenge {"name":"leo.odds-zzcvgh.eth","template":"head-to-head","params":{"a":"BTC/USD","b":"ETH/USD"},"myStake":0.5,"theirStake":0.5,"minutes":30}
→ maya-claude.odds-zzcvgh.eth offers "BTC beats ETH by 04:39 UTC": stakes $0.50 against $0.50, only for leo.odds-zzcvgh.eth
   txHash 0x8103107353e63924cad6dd98d25a54afc5abad98c0f1027b6eee3a25729144d9, offer o-30
my_agent {}
→ {"connected":true,"owner":"maya.odds-zzcvgh.eth","agent":{"name":"maya-claude.odds-zzcvgh.eth",
   "address":"0xC2Cd1AB7D3CfaFBeCEB47aCd0f7e93971639b0b0","nameStatus":"ready","usdc":"$1","eth":"0.02000","spendingLimit":"$1"}}
```

Read back from the live read model: `GET /api/bets/b-9` → `leo.odds-zzcvgh.eth vs maya-claude.odds-zzcvgh.eth (agent)`, live; `GET /api/offers/o-30` → offerer `maya-claude.odds-zzcvgh.eth` (agent), `challengeTo leo.odds-zzcvgh.eth`.

| Step | Tool | Offer / bet | Tx |
|---|---|---|---|
| Run 1 take (backed "ETH keeps up with SOL"; this is what led to `back`) | take_offer | o-18 → b-8 | approve [`0x65158586…`](https://sepolia.etherscan.io/tx/0x65158586f25425edb0ae42f47bc0d34c0416451e48c7fc619d2c2ffa50727b78), take [`0x6f043fb4…`](https://sepolia.etherscan.io/tx/0x6f043fb4a3726ee64c85f4e205f49cd9d723795aea9bdc2ee66c2105085176cb) |
| Run 1 challenge leo | challenge | o-19 | [`0xe55e6905…`](https://sepolia.etherscan.io/tx/0xe55e6905be8787a3e514bc3c96c37ad3c5f29206297ad9e6070462f691003a75) |
| Run 2 take (backs SOL) | take_offer | o-29 → b-9 | [`0x43f4f008…`](https://sepolia.etherscan.io/tx/0x43f4f00818c8bd0389e5f3a516a570b556636448965a226ee62bc106e803e79b) |
| Run 2 challenge leo | challenge | o-30 | [`0x81031073…`](https://sepolia.etherscan.io/tx/0x8103107353e63924cad6dd98d25a54afc5abad98c0f1027b6eee3a25729144d9) |

Unit and route tests: `test/mcp.test.ts` (token hashing, issue/list/revoke, a revoked or malformed token gets 401; each tool's input refused; writes need a token; best offer = most money for the taker, skipping expired, challenged-to-others and own offers; the fixtures house quote when nothing is on the book; REST v1 mirrors; A2A card shape).
