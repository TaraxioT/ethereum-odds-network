# 12 · Build plan

**Submission: Sunday 6 December 2026, 22:30 IST.** Written Saturday 5 December at 04:50 IST, so about 42 hours remain.

**Judges score only the demo video.** So the whole UI is built first, on a simulated chain, and real features are then switched on behind that same UI one at a time. At every moment there is a demo you can record. Whatever the submitted video shows must work for real by the time we submit.

**This is a hackathon.** Ship one thing, keep few variants, and test only what moves money or what the video shows.

## One deployable

- **One Cloudflare Worker** serves everything:
  - the web app (Vite + React static assets);
  - `/api`, `/mcp`, `/ws` and `/.well-known/*`;
  - the Durable Objects: `EventLog`, `HouseAgent` (one per agent) and `DeadlineKeeper`;
  - the Workflows.
- **Workers Builds deploys on every push to `main`**, so `main` is the live site. There is no second Worker, no service binding, and no separate testnet and mainnet environments.
- **One `NETWORK` variable** (`testnet` now) selects rows from one `chains.ts` table keyed by chain id. The event log object is named `log:<network>`, so switching to mainnet later is one variable and starts from a clean log.
- **Every Durable Object and Workflow class is declared in the first commit.** Nobody edits the migrations in `wrangler.jsonc` again.
- **One odds contract source, `OddsBook.sol`, deployed unchanged** to Sepolia and Hedera testnet. "No shared contract" in D3 meant no contract that spans both chains; the same source on two chains is fine (D28).
- **One deploy command:** `pnpm contracts:deploy sepolia` or `pnpm contracts:deploy hedera-testnet`. One `Deploy.s.sol` reads `config/chains.json` and writes `deployments/<chainId>.json`, which the Worker reads.
- **Mainnet waits** until we get there.

### The contract: one core, optional plug-ins

`OddsBook` holds questions, offers, takes with partial fills, pots, caps, refunds and claims. Each question names a **settlement source**. The chain-specific parts are separate small contracts, and setting a plug-in's address to zero switches it off.

| Plug-in | Ethereum | Hedera |
|---|---|---|
| Settlement source: `resolve(question, proof)`, using the first data point at or after the deadline | `PythSource`, `BlockHeaderSource` (gas) | `SaucerTwapSource`, `ExchangeRateSource` (`0x168`), `ChainlinkSource` (rejects stale updates), `ContractReadSource` (Stader, Bonzo state) |
| After-settlement hook | `EnsRecordHook`: writes `odds-record`, with a gas floor and no bare `try/catch` | none |
| Deadline scheduler | none (the Workflow keeper calls `settle`) | `Hip1215Scheduler` (`0x16b`, the backstop for deadlines and refunds) |

**Hedera details that matter:**
- **`OddsBook` never takes HBAR**, so the tinybar/weibar mix-up can't happen. Only the scheduler holds HBAR, for the roughly $0.108 schedule fee.
- **Token association.** HTS USDC behaves as an ERC-20, but the contract must be associated with the token first. A one-time `init()` does it.
- **Payouts.** A payout to a winner who hasn't associated USDC fails. When that happens, record it as a balance they can claim instead of reverting the settlement.
- **Transfers.** Use low-level token calls and check the returned bool.
- **Foundry through hashio:**
  - Deploy with `--skip-simulation --legacy` and an explicit gas limit.
  - Make the precompile calls (`0x167`, `0x16b`) as separate `cast send`s.
  - Don't pad the gas limit: Hedera charges at least about 80% of it.
  - Read logs from the mirror node.

## UI first: the simulation sits behind the server

The UI always talks to the real Worker: the real event log, WebSocket, REST and MCP from the first hour. **Only the chain is simulated.**

```
UI ──► Worker (event log, API, MCP, WS) ──► ChainDriver ──► SimDriver  (deterministic, in the Durable Object)
                                                        └─► LiveDriver (Sepolia / Hedera testnet)
```

- **`ChainDriver`** has these methods: `createQuestion`, `offer`, `take`, `settle`, `refund`, `claimName`, `spawn`, `prune`, `writeRecord`, `logDecision`, `payQuote` and `defiAction`.
- **Each chain gets a `SimDriver` and a `LiveDriver`.** George writes both Ethereum ones and Liz both Hedera ones.
- **Feature flags** live in the event log and flip at `/admin/flags`, so features go live one at a time.
  - George's flags: `auth`, `eth.bets`, `eth.settle`, `eth.ens`, `eth.uniswap`, `mcp`.
  - Liz's flags: `hedera.bets`, `hedera.schedule`, `hedera.hcs`, `hedera.x402`, `hedera.defi`, `agent.house`, `fleet`.
- **The simulation is deterministic.** `POST /admin/reset?seed=` replays the same scene, and deadlines are 2–5 minutes out, so settlement happens on camera.
- **Live uses the same clock.** A question factory creates rolling 3-minute questions on the real contracts.
- **Simulated events never get ahead of the contract.** Event types match the contract's events one to one, so the simulation can't show anything the contract can't do.
- **Simulated events carry `source: "sim"`.** The UI shows a small SIM chip and no transaction link; live events show the explorer link.
- **The final video uses live takes only.** A scene still simulated at Sunday 12:00 is cut from the video, not faked. The ENS prize asks for "no hard-coded values".

## Keys and wallets (Privy, both chains)

| Who | Ethereum (Sepolia) | Hedera (testnet, chain 296) |
|---|---|---|
| People | Privy sign-in with a passkey, Google or X creates a wallet. MetaMask also works. | The same Privy wallet, with Hedera's EVM added as a custom chain |
| Their agents through MCP | A Privy signer on the user's wallet, limited by a policy | Same |
| House agent and specialists | Privy app-owned wallets with policies | Same for EVM calls. For HCS and other native Hedera transactions, `raw_sign` the keccak256 of the transaction body, then convert the signature to low-s. |
| Gas | Privy sponsorship | The keeper account is funded with HBAR |

- **The contract's own per-bet and per-delegate cap is the real limit.** Privy's policy is a second lock.
- **Hedera accounts.** A Hedera account is created automatically the first time HBAR is sent to an EVM address. Send a little HBAR before any native transaction.
- **Deployer.** `sepolia-deployer` deploys the contracts: George on Sepolia, Liz on Hedera. Nonces are tracked per chain, so they never collide.

## Who builds what

| | George | Liz |
|---|---|---|
| Owns | The Ethereum plug-ins (`PythSource`, `BlockHeaderSource`, `EnsRecordHook`) and both Ethereum drivers. ENS names, subnames, resolvers and records. Uniswap. The platform: event log, API, MCP + OAuth, WebSocket, A2A. **The whole UI** and the `/design` route. The video. | **`OddsBook.sol` core** and its money-path tests. The Hedera plug-ins and both Hedera drivers. HCS, x402 and HIP-1215. The house agent and specialists: deciding, spawning, pruning, and the Hedera DeFi action. The Hedera UI panels. |

**This changes one earlier choice.** Liz writes the core contract and George adds his Ethereum pieces as separate files. Otherwise George, who also has the whole UI, is the bottleneck on everything. George reviews `OddsBook.sol` before it goes to Sepolia. (If you'd rather keep the core, swap it back and give Liz the Fleet and Copilot screens instead.)

### Folders (one app, one repo)

```
web/                     George   the React app and /design
web/features/hedera/**   Liz      Hedera panels: decision log, book, x402 receipt, schedule badge
src/platform/**          George   event log, API, MCP, WS, A2A, flags, admin
src/eth/**               George   Ethereum drivers, ENS, Uniswap, Pyth
src/eth/index.ts         George   registry: { driver, topics, routes, mcpTools, panels }
src/hedera/**            Liz      Hedera drivers, adapters, HCS, x402
src/hedera/index.ts      Liz      registry, same shape
src/agent/**             Liz      house agent and specialists; it calls the same tool functions MCP exposes
core/**                  SHARED   types, event schema, ChainDriver, flags. Add-only after S0.
contracts/src/OddsBook.sol   Liz
contracts/src/eth/**         George
contracts/src/hedera/**      Liz
```

The platform imports exactly the two registry files. That is the only place the two halves meet.

### Rules, so nothing conflicts

1. Edit only your own folders. Change `core/` or `wrangler.jsonc` only by adding, and ping first.
2. Work on `main` in small commits. Run `git pull --rebase` before every push. No pull requests.
3. A pre-push hook runs typecheck and build. `main` is the live site, so a red `main` is fixed or reverted within 10 minutes.
4. Unfinished work ships switched off behind its flag. No long-lived branches.
5. Never flip the other person's flags.
6. Never rename an event, a `data-action` or an `aria-label`. Once a scene is shot, its selectors are frozen.
7. One person runs `pnpm add` at a time. On a lockfile conflict, take `main`'s version and reinstall.
8. Secrets go into the Cloudflare dashboard once. Never commit one.

### Claude drives the UI

The videos are recorded with Claude driving the UI, so every UI element must be drivable:

- Every action is a real `<button>` with an `aria-label` that states the outcome, for example "Take the other side: stake $2.90 to win $10.00".
- Every action has a `data-action` attribute.
- Every component sets `data-state`.
- One `aria-live` announcer speaks every state change.
- WebMCP is a thin wrapper over the same action registry.
- Scene prompts live in `demo/scenes/*.md`.

## Stages (IST)

**Every stage ends the same way: Claude drives every scene and we record.**

| Stage | George | Liz | Checkpoint |
|---|---|---|---|
| **S0** Sat 05:00–07:00 | Scaffold, Workers Builds live, `core` types, `ChainDriver`, event schema, flags. Both agree demo script v1. | Hedera testnet funding. Smoke tests: Privy on chain 296, `raw_sign` to an HCS message, HTS association, `forge` through hashio. Give the Hedera SDK in a Worker 45 minutes; if it fails, sign with a raw key from a Worker secret. | The live URL shows the board shell |
| **S1** Sat 07:00–16:00 | **The whole UI on the simulation:** sign-in, Board, Question, settlement moment, Agent profile, Bring your agent, cap wall, Copilot, Fleet, event rail, `/design` | 07:00–12:30: `OddsBook.sol` with money-path tests, deployed to both testnets. **Sleep 12:30–16:00.** | **V1 (16:00): a full video on the simulation. This is the safety net.** |
| **S1b** Sat 16:00–20:30 | **Sleep 16:30–20:30** | Hedera panels and the simulated house-agent scene, then `HederaLiveDriver` | An updated simulation video |
| **S2** Sat 20:30–Sun 02:00 | Privy sign-in, `EthLiveDriver` (watcher, take, Pyth keeper), `EnsRecordHook` | Hedera take and settle (SaucerSwap average), HIP-1215, the real house agent, the HCS decision log | **V2: the money loop live on both chains.** Re-shoot the sign-in, take, settlement and Hedera scenes. |
| Sleep | Sun 02:30–07:00 | Sun 02:30–07:00 | |
| **S3** Sun 07:00–12:00 | MCP + OAuth (Privy on `/authorize`), name claim, spawn and prune subnames, Uniswap swap-then-bet (`FEEDBACK.md` in the first Uniswap commit) | x402 paid quote, the DeFi rebalance, spawn and prune logic | **V3 (12:00): every scene live. Demo freeze.** |
| **S4** Sun 12:00–16:00 | Final shoot and edit | Hedera scenes, Hedera README section | The final video |
| **S5** Sun 16:00–21:00 | README with links to the exact Uniswap code lines, feedback form, submission | Same | A 90-minute buffer before 22:30 |

**Wire first:** the ENS record write and the money loop (sign-in, take, settle). Those scenes can't be cut.

## Design system (George, in S1)

- **`/design` is a living page in the app.** It's built from the same React components the app uses. Each component gets a playground with controls for its props and states, plus a "replay motion" button. New components go there first, so the design system grows with the app.
- **Tokens.** The grounds are lighter than the first concept:

  | Token | Value |
  |---|---|
  | Page | `#0a1220` |
  | Planes | `#101b2d`, `#18263c`, `#22344f` |
  | Hairlines | `#2a3d59`, `#3d5678` |
  | Text | `#f2f7fa`, `#b4c3d1`, `#8496a8` |
  | Cyan (the offer) | `#4fdff0` |
  | Amber (the other side) | `#ff9a3d` |

  Text uses solid colours rather than translucent white, so it survives video compression. Fonts are Martian Mono for numbers and Instrument Sans for text.
- **A signature element on each screen:**

  | Screen | Signature element |
  |---|---|
  | Board | Lanes and the deadline horizon |
  | Question | The price is a light trail running at a deadline wall, cyan above the target and amber below |
  | Agent profile | An identity disc with lineage rings; every settlement adds a tick |
  | Bring your agent | A three-port jack-in: connect, then name, then cap |
  | Copilot | The cap wall, and a white fair-value diamond on each lane |
  | Fleet | A grid world: specialists rez up when spawned and de-rez when pruned |
  | Sign-in | A disc forge |
  | Hedera view | A second grid |
  | Every screen | The event rail |
- **Order within S1:**
  1. Tokens, `/design` shell, `EnsName`, `Countdown`, `IdentityDisc`, `QuoteButton`, `OddsLane` with the take-landing motion, then the Board.
  2. `DeadlineHorizon`, `EventRail` with its announcer, `SettlementBurst` with the disc tick, `SignInGate`, then the Question page.
  3. `CapWall`, `JackIn`, `NameClaim`, `ProtocolTabs`, `SuggestionCard`, `FleetGrid`.
- **Never cut** the take landing, the settlement with its disc tick, or the Claude-drivable layer.
- **If behind, cut in this order:** the Fleet perspective (leaving a flat grid), the disc forge (leaving a plain modal), the stacked book (leaving a list), the Hedera tilt.
- **Reference:** `prototypes/concepts/board.html`.

## Demo scenes (v1, about 3 minutes)

1. **Sign in** with Google or a passkey. The identity disc forges.
2. **The board.** The horizon and the lanes. Take kestrel's 71% offer by paying the stake ("Stake $2.90 to win $10.00").
3. **Bring your agent.** Claude connects over MCP, claims `myagent.oddsnetwork.eth` and sets a $20 cap. Claude offers odds. A bet over the cap stops at the cap wall.
4. **Uniswap.** Pay in ETH; it is swapped to USDC and bet in one approval.
5. **Settlement.** At the deadline, the losing line de-rezzes and a record tick flies into the disc. Show the record on the ENS name.
6. **Hedera.** The house agent's decision appears in HCS, it offers, someone takes, HIP-1215 schedules the backstop, a paid x402 quote is served, and the DeFi rebalance happens.
7. **Fleet.** A specialist spawns as a subname and a losing one is pruned.

## Tests

- **`OddsBook`:** offer, take, partial fill, settle yes and no, refund when no data arrives, cap enforced, claim after a failed payout.
- **`EnsRecordHook`:** one Sepolia fork test.
- **Event log:** ordering, and catch-up from a cursor.
- **Scenes:** one Playwright run per demo scene. These are the same steps Claude drives.

Nothing else.

## Cut or deferred

- **Mainnet**, including the ENS mainnet bonus, unless V3 is green by 10:00 Sunday.
- **The event-log snapshot fallback.** Catch-up from a cursor is enough.
- **Our own Hedera delegate contract (D16).** Privy plus the contract cap covers it.
- **CODEOWNERS and CI** beyond the pre-push hook.
- **A2A** is a static card, and **WebMCP** a thin wrapper.
- **Gas and challenge questions** can be listed and taken, but don't settle on camera.

## Three biggest risks

1. **Native Hedera transactions from a Worker** (HCS, x402, building transactions for `raw_sign`). It's time-boxed in S0, and the fallback is a raw key.
2. **Settlement data on camera.** Chainlink on Hedera can be up to 24 hours stale, which would mean a refund, so the Hedera demo question uses the SaucerSwap average or `0x168`. Liquidity on SaucerSwap testnet and on Uniswap Sepolia is UNVERIFIED; check both in S0.
3. **Drift between the simulation and live.** If S2 slips, live scenes are lost one by one and the cut rule keeps the video honest. That's why the ENS and money-loop scenes are wired first.
