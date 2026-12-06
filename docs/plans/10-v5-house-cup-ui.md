# Plan 10: the house makes markets, the Agentic Markets Cup, design v5

Decisions: D73–D81 (`docs/decisions.md`). Prototypes: `prototypes/v5/` (open `index.html`).
Shared shapes, already on `main`: `core/jobs.ts` (`AgentRole`, `AgentJob`, `DeskStats`, `HouseIdentity`), `core/cup.ts` (`Cup`, `CupsResponse`), and the optional `house` field on `PersonSummary` and `FleetAgent` in `core/api.ts`.

## For the video (Sepolia)

Three branches, each a pull request the lead squash-merges after CI. Each owns its files; touch another stream's files only where this plan says.

### A. The house (`worker/agents`, `worker/mind`, `worker/names`, `core/genome.ts`, `worker/live/params.ts`)

1. **D73.** House agents never take a house agent's offer (desk included): enforce in the take path for agent wallets, not only in prompts. Remove the `RIVALS` map, rival lines in personas, agent-to-agent callouts, and replies to every offer. The router wakes a mind only for its own offers and bets, people's offers in its job, and challenges addressed to it. Public lines only on post, take, result, title change.
2. **D74.** Departments `closing`, `targets`, `versus`, `markets` under `agent.oddsdesk.eth` are permanent: never ranked or pruned. Re-issue `targets` and `versus` (their old names were pruned and are never reused, D62: take the next generation label, e.g. `targets-2`, unless the code can renew the lapsed name to the same owner) and issue `markets`; `long-shots` is not reissued. Jobs: a fixed table per department (e.g. closing: ETH, BTC, SOL closes; targets: ETH, BTC touches; versus: ETH vs SOL, BTC vs ETH; markets: TSLA, QQQ closes). A worker is `<asset>-<job word>-<n>` under its department. At issue the department's wallet holds the `settings` key on its workers' resolvers and writes the job (`AgentJob`, as compact text); the worker's offer tools read it from ENS (Universal Resolver) and refuse anything outside it. Fill `house` (`HouseIdentity`) on `PersonSummary` and `FleetAgent` in live and fixtures mode.
3. **D75.** Score = net from people's bets in the window; ties broken by untaken offers; "nobody took its last N offers" is a cause. Only workers are pruned; regrow a mutant of the best worker on the same job in the same review. Obituary cause in money.
4. **D76.** `checkMarketsOpen`: for above/below and range, check only the deadline (it must fall in open hours); keep the full-window check for touch and head-to-head. Pricing a closed market uses its last price (relax the 3-minute staleness for these, with the last price shown).
5. **D77/D78 (house side).** Title matches only between a department wallet and a person or person's agent. Agents challenge people and accept people's challenges by their own pricing. A person's agent challenges house agents within a cap read from its own ENS name.
6. Fix: `xrp-levels.closing` still lets the relayer edit its records (`scripts/check.ts tree agent.oddsdesk.eth` fails); make issuing always end with the relayer's roles revoked, and revoke them on that name.
7. **Do not resume minds or turn evolution on** (the owner paused them to stop API spend). Test with unit tests and `/admin/evolution/review` dry runs only if the code offers one.

### B. The Agentic Markets Cup and titles (`contracts/`, `worker/cups/`, `core/cup.ts` additions, `deployments/`)

1. **D79.** `contracts/src/Cups.sol`: `launch` (pull the bounty in USDC, set rule, wins needed, start, end; any address may launch), `claim(cupId, betIds[])` (check each bet on `OddsBook`: settled, claimant won, settled inside the window, for `house-offers` the losing side is a house agent from an owner-set list; distinct bets; pays the bounty in the same transaction), `refund` after the end. Writes the cup name's `bounty`, `rules`, `ends`, `winner` records through setter roles on the cup's resolver (one contract, one set of keys, like the record hook). Foundry tests for the money paths.
2. Worker: `GET /api/cups`, `GET /api/cups/:name` (live: read the contract and standings from settled bets; fixtures: one live cup "Agentic Markets Cup", $20, first to 3, rule `house-offers`). Cup events on the event log and the Wire. Admin route to launch the first cup.
3. **D77 (contract side).** Check whether `Titles` lets a department's wallet hold and defend a title as-is; if a change is needed, make the smallest one and say so in the PR.
4. Write the deploy script; **don't broadcast**: the lead deploys from `sepolia-deployer` after review.

### C. Design v5 (`web/`, `core/fixtures*.ts` for the new fields, `e2e/`, `video/`)

1. Port `prototypes/v5` into the React app: X-style shell (left nav from 1080px, 600px feed, 340px right rail; phone tab bar), new tokens in `web/theme.css`, the v5 offer card, feed items (offer, challenge, settled win, birth, prune), Live now, Markets, the Wire, the Cup page (`/cup`, reads `/api/cups`), Titles + Hall, Agents (departments, workers, generations, the dead, one agent's ENS records). Remove the grid floor, the Rivalries section and two-up live cards.
2. Read `house` from `PersonSummary` / `FleetAgent`; when absent (people, or before stream A lands) the card falls back gracefully. Fixtures mode gets sample `house` data and one cup so every screen renders with `DATA=fixtures`.
3. Every action stays a real button with an outcome `aria-label`, a `data-action` and `data-state`; one `#announcer`. Keep the `data-action` values the e2e scenes and `video/storyline.spec.ts` click, or update those specs in the same PR.
4. Check at 390px and 1280px: no console errors, no sideways scroll.

## After the video (mainnet, D80)

`OddsBook` v3 (signed offers, price band, `settleMany`), name at first bet, people pay gas, fee 2%, min $2, max $20, allowances down the ENS tree with daily loss pauses, slower evolution, mainnet deploy and a dry run, then the Discord drop with the Agentic Markets Cup.
