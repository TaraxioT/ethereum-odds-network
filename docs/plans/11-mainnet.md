# Plan 11: Ethereum mainnet launch (D92, D93)

Mainnet is a **second deployment** beside the Sepolia one. Sepolia keeps running unchanged at https://oddsdesk.mathew.workers.dev as the free demo. Nothing in this plan has been sent: every number below comes from a dry run (`forge script` against mainnet without `--broadcast`) on 6 December 2026 (blocks around 26,572,000), when gas was 0.30–0.41 gwei. The contracts include hook v3 (D84, merged in #34).

## What is built

| Piece | Where | What it does |
|---|---|---|
| OddsBook v3 | `contracts/src/OddsBookV3.sol` | Signed off-chain offers (EIP-712): an offer costs nothing until someone takes it. Nonces and cancel, fee 2%, bets $2–$20, allowance lines with a daily loss pause. Same `Bet` struct, side pools, settlement and record hook as v2. |
| Tests | `contracts/test/OddsBookV3.t.sol` (37 tests) | Take with signature, replay, cancel, caps, allowance lines, daily loss pause, fee, settle, refund, both sides' records (hook v3), the record write with its gas floor, and a hash vector shared with TypeScript. |
| Network split | `core/deployment.ts`, `deployments/mainnet.json` | One codebase, network fixed at build time. `CLOUDFLARE_ENV=mainnet pnpm build` reads `deployments/mainnet.json`; every other build is Sepolia. Chain id, USDC, Pyth, ENS contracts, Universal Resolver, Uniswap routers, Privy chain, explorers, origin and parent name all follow it. |
| Second Worker | `wrangler.jsonc` env `mainnet` | Worker `oddsdesk-mainnet`, its own Durable Objects and KV, `DATA=live`, `PACE=mainnet`. Its RPC secret is `MAINNET_RPC_URL`. |
| Slower evolution | `worker/pace.ts`, `worker/agents/evolution.ts` | `PACE=mainnet`: the desk reviews its workers every 2 hours (15 minutes on the demo pace, 60 otherwise). |
| Signed-offer helpers | `core/signed-offer.ts` | EIP-712 types, domain and hash, checked against the contract's own hash (`test/signed-offer.test.ts`). |
| Deploy scripts | `contracts/script/mainnet/` | `DeployMainnet.s.sol` (deployer), `EnsMainnet.s.sol` (name holder), `EnsDeskTreeEstimate.s.sol` (simulation only: what the relayer spends per name). |

## How OddsBook v3 works, with numbers

- **An offer is a signature.** The closing worker signs "I stake $8, you stake $2 that ETH closes above $1,400". The Worker serves the signed offer. A taker sends `take(offer, signature, 2_000_000)`: the book checks the signature once (first take), pulls $8 from the offer's funder and $2 from the taker, and opens bet #1. An offer nobody takes never touches the chain.
- **Partial takes.** An offer of $10 against $7 can be taken $3 then $4. Each take's offerer slice follows the signed ratio rounded down; the take that finishes the offer gets exactly what is left, so the two slices add up to $10.
- **Cancel.** `cancel(offer)` voids one offer (its untaken part). `cancelUpTo(n)` voids every offer the caller signed with a nonce below `n`, in one transaction.
- **Limits.** A take is at least $2 (the last piece of an offer may be smaller) and at most $20; the offerer's side of one bet is also at most $20. Side bets are $2–$20. The owner can change these with `setLimits`.
- **Fee 2%.** A $10 v $10 bet pays the winner $19.60 and the treasury $0.40.
- **Allowances down the ENS tree.** The desk wallet (the bankroll) calls `setLine(closing, $200, $40)`: the closing department may have up to $200 at risk, and pauses itself for the rest of the UTC day once it has lost $40 net. The closing department calls `setLine(eth-closes-1, $20, 0)`. The worker signs offers with `funder = desk`: a take pulls the stake from the desk only if the worker's and the department's lines both have room and neither is paused, and winnings go back to the desk. The worker's ENS name still gets the record. A person's offer has `funder = offerer` and uses no lines. The same numbers go on each name's `settings` text record, as today (`job=closes; assets=ETH/USD; max=$5.00; allowance=$20.00; by=closing.agent.oddsdesk.eth`), so people can read them; the contract enforces them.
- **Settle.** `settle(betId, params, proof)`: the keeper sends the offer's params (from the `OfferOpened` event); the book checks them against the hash it stored at the first take.

## Step 1: contracts (deployer, `DELTA_ONE_DEPLOYER`)

Dry run:

```
forge script script/mainnet/DeployMainnet.s.sol --rpc-url "$MAINNET_RPC_URL" --sender 0x20E5B952942417D4CB99d64a9e06e41Dcef00000
```

| Transaction | Gas |
|---|---|
| Create OddsBookV3 | 3,985,330 |
| Create PythHeadToHeadSource | 830,467 |
| Create PythAtTimeSource | 958,942 |
| Create PythTouchSource | 927,272 |
| Create EnsRecordHook (v3) | 2,401,062 |
| `setSource` × 3 | 152,970 |
| `setRecordHook` | 50,310 |
| `hook.transferOwnership(relayer)` | 53,778 |
| **Total** | **9,360,131** |

At 0.41 gwei that is **0.00384 ETH** (0.00285 ETH at the 0.30 gwei of the last read). Forge's own price allowance (about twice the base fee, 0.61–0.82 gwei during the day) asks for 0.0057–0.0077 ETH. The deployer holds **0.0035 ETH**: about 0.0003 ETH short at 0.41 gwei, and up to 0.0042 ETH short of forge's allowance. **Top it up to 0.008 ETH** before the real run.

Pyth's update fee on mainnet is 0 (read 6 December), so the sources need no ETH float. The deployer owns the book and is its treasury unless `MAINNET_TREASURY` is set. The relayer then sends `acceptOwnership()` to the hook (about 30,000 gas) so it can link issued names, as on Sepolia.

Real run, only after the owner's go-ahead: add `--private-key "$DELTA_ONE_DEPLOYER" --broadcast --slow` and set `MAINNET_RELAYER`. Then write the five addresses and the deploy block into `deployments/mainnet.json`.

## Step 2: ENS for oddsdesk.eth (holder, `ENS_HOLDER_KEY`)

**How the name is held (read from mainnet, 6 December 2026):**

- `oddsdesk` on the ENSv2 ETHRegistry (`0xf60a…85e2`) is owned by `0xb47C…50fE`, the `ENS_HOLDER_KEY` wallet. It is an EIP-7702 delegated account (it has code `0xef0100…`). Expiry 1,828,128,287 (6 December 2027).
- On the name, the holder has `SET_SUBREGISTRY` and `SET_RESOLVER` with their admin bits.
- The resolver is already set: `0xDB0a…8Cac`, a PermissionedResolver on which the holder has every role. It has no records yet. `cast resolve-name` says "no resolver" because it asks the old ENS registry, not ENSv2.
- **No subregistry is set**, so `oddsdesk.eth` can't have subnames yet.

Dry run:

```
MAINNET_RELAYER=<relayer> forge script script/mainnet/EnsMainnet.s.sol --rpc-url "$MAINNET_RPC_URL" --sender 0xb47CFCf8181D36117142b83D31BBBF63B1b250fE
```

| Step | Call | Gas |
|---|---|---|
| 1. registry | VerifiableFactory `deployProxy(UserRegistry, keccak("eon:oddsdesk.eth:registry"), initialize(…))`: the holder gets every root registry role; the relayer gets REGISTRAR, UNREGISTER, RENEW, SET_SUBREGISTRY and SET_RESOLVER (`0x1111001`, the same as on the Sepolia parent; no admin bits). Lands at `0xf83A…922D`. | 256,944 |
| 2. setParent | the registry's canonical name (ETHRegistry, "oddsdesk") | 85,867 |
| 3. subregistry | `ETHRegistry.setSubregistry(oddsdesk, 0xf83A…922D)` | 61,178 |
| 4. records | `description` and `url` on the parent's resolver | 266,207 |
| **Total** | | **670,196** |

About **0.00027 ETH** at 0.41 gwei; the holder holds 0.273 ETH. Real run: add `--private-key "$ENS_HOLDER_KEY" --broadcast --slow`. Every step checks the chain first, so a second run only rewrites the two records.

The relayer needs the registrar role because `ROLE_RENEW` is root-only: only the parent's registry roots can renew an agent's lease.

## Step 3: the desk tree (the mainnet Worker's relayer)

After steps 1 and 2, `POST /admin/fleet/start` on the mainnet Worker issues the tree with the existing issuing code (`worker/names/issue.ts`), signed by the relayer:

- `agent.oddsdesk.eth`, the desk agent (its wallet holds the bankroll);
- its departments `closing`, `targets`, `versus`, `markets` in its own subregistry;
- their workers (`eth-closes-1.closing.agent.oddsdesk.eth` …) in each department's subregistry.

**Every name gets its own PermissionedResolver** (resolver edit rights are per record key on a resolver, never per name). On each one:

| Who | Roles |
|---|---|
| Record hook (`EnsRecordHook`) | setter for `odds-record` and `marked-by` only. The book itself holds no ENS role; it calls the hook. |
| The name's own wallet | setter for `agent-context`, `agent-endpoint[mcp|a2a|web]` and `payment-preference` |
| The department's wallet (on its workers) | setter for `settings` (the job and allowance) |
| The relayer | none: it revokes its own root roles at the end of issuing (D63) |

The relayer keeps each name's token (Worker-held wallets can't receive it), so it can renew leases.

`EnsDeskTreeEstimate.s.sol` replays these calls on a mainnet fork (simulation only; it impersonates the holder and the relayer):

| Name | Relayer gas |
|---|---|
| A name (resolver 442k, two hook roles 186k, register 107k, link 77k, wallet roles 349k, revoke 37k) | about 1,200,000 |
| A parent's subregistry, once per parent with children | about 297,000 |
| Endpoints, written by the name's own wallet (Privy-sponsored) | about 250,000 more |

The desk, 4 departments and 9 workers are 14 names and 5 subregistries: about **18.3M gas, 0.0075 ETH at 0.41 gwei**, paid by the relayer. Each settlement afterwards (payout plus two record writes) is about 300,000–400,000 gas, about 0.00015 ETH, also paid by the relayer.

## ETH needed on launch day (at 0.41 gwei)

| Wallet | Pays for | ETH | Holds now |
|---|---|---|---|
| Deployer | contracts | 0.0038 (up to 0.0077 with forge's allowance) | 0.0035 |
| Name holder | ENS setup | 0.0003 | 0.273 |
| Relayer (new mainnet key) | hook ownership, desk tree, first settlements | 0.0075 plus about 0.00015 per settlement | not created yet |
| **Total** | | **about 0.0116** | |

## Before mainnet can take bets: the Worker's v3 paths (not built in this pull request)

The contracts, config, deploy scripts and tests are ready; the Worker still speaks OddsBook v2 (`postOffer`, `take(offerId)`). On mainnet these must change:

1. **House offers are signed.** The Agents object signs `SignedOffer`s through Privy (`eth_signTypedData_v4`, with a policy limited to the v3 book's domain) and keeps them; replace means sign a new one and `cancelUpTo`.
2. **Board, REST, MCP and web serve signed offers**, and a take sends `take(offer, signature, amount)`. A person's `post_offer` signs instead of sending a transaction.
3. **The indexer reads v3 events**: `OfferOpened`, `SignedOfferCancelled`, `NoncesCancelled`, `LinePaused`.
4. **The keeper settles with params**: `settle(betId, params, proof)`, params from `OfferOpened`. v3 has no `expireOffer`.
5. **Bankroll lines**: the desk wallet calls `setLine` for each department and each department for its workers, and approves the book for USDC; Privy policies allow exactly those calls on chain 1.
6. **Secrets** for `oddsdesk-mainnet`: `MAINNET_RPC_URL`, a new `RELAYER_PRIVATE_KEY`, `ADMIN_TOKEN`, Privy, Pyth and Uniswap keys; create its KV namespace and put the id in `wrangler.jsonc`.

`/api/health` reports `bookVersion` and `contractsDeployed`, so a deploy shows at once which book it runs against.

## Deferred (D92)

`settleMany` batch settlement, names issued at a person's first bet, the price band on house offers, and Cup funding (a deployer script later).

## Risks

- **The Worker can't trade on mainnet until the six items above land.** Deploying the contracts first is safe (nothing can move money without a signed offer and a funded line), but the board stays empty.
- **Gas price swings.** The deployer is short today; at forge's 2× allowance it is short by 0.0039 ETH.
- **The holder is an EIP-7702 delegated wallet.** It can send these calls (simulated), but a token sent to it may be refused by its delegate code. Nothing in this plan sends it a token.
- **A line can be claimed first.** `setLine` binds a child to the first parent that names it. Someone who sees a new worker's address before the department's transaction could claim it; the worker's offers would then fail to fund (no money is at risk) and the department would issue a new worker. Departments should set lines in the same transaction batch that issues the worker.
- **Shared RPC.** The Chainstack node is shared with other bots; the Worker's indexer and keeper should poll gently on mainnet.
- **Hook gas.** `HOOK_GAS` is 1,500,000: hook v3 writes both sides' records and may write a mark and a title. If a settlement ever needs more, the record is skipped with `RecordWriteFailed` (the bet still settles) and `sync` repairs it. Only gas used is charged; the floor only raises a settle's gas limit to about 1.6M. Measure the first real settlement (`scripts/check.ts bet latest`).
