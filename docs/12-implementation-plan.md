# 12 · Implementation plan

**The build plan is now [`prompts/execution-prompt.md`](../prompts/execution-prompt.md)** (frozen on 5 December, decision D33). This file keeps only the summary and the pointers. The previous version of this plan (two builders, Hedera, a simulated chain driver and feature flags) is in git history.

## Stages (IST)

| Stage | When | Outcome | Plan |
|---|---|---|---|
| S0 Foundations | Sat 07:00–09:30 | Docs reconciled, app scaffold, CI, live checks (ENSv2 Sepolia and a throwaway parent name, Pyth feeds, Chainstack RPC), first deploy | [plans/00-foundations.md](plans/00-foundations.md) |
| S1 Whole UI on fixtures | Sat 09:30–16:00 | Feed, offer composer, live bet page with side pool, profiles, follow and challenge, Bring your agent, fleet, sign-in, `/design`. Video V1. | plans/01-ui.md |
| S2 Contracts | Sat 09:30–17:00 (parallel to S1) | `OddsBook`, price-source plug-ins, `EnsRecordHook`, claimable payouts, tests, Slither, Sepolia deploy | plans/02-contracts.md |
| S3 Live money loop | Sat 17:00–Sun 01:00 | Privy sign-in, live offers, takes, side bets, keeper on alarms, `scripts/smoke.ts` passing, ENS records at settlement, event log and WebSocket. Fable review 1. Video V2. | plans/03-money-loop.md |
| S4 Agents and odds as a service | Sun 01:00–11:00 | House agent and specialists as ENS subnames, MCP with API token, REST, static A2A card, `get_odds`, spawn and prune, Uniswap in and out, `FEEDBACK.md`. Video V3. | plans/04-agents.md |
| S6 Freeze, video, submit | Sun 11:00–21:00 | Demo freeze at 11:00, 2–4 minute video, README, feedback form, live link, submit by 21:00 | plans/06-submit.md |

## Folders

| Folder | What lives there |
|---|---|
| `worker/` | The one Cloudflare Worker: `/api`, `/admin`, `/mcp`, `/ws`, `/.well-known`, `/dev/login`; Durable Objects `EventLog`, `Agents`, `Keeper` |
| `web/` | React + Vite app, including `/design` |
| `core/` | Shared types, event schema, templates, money formatting, fixtures |
| `contracts/` | Foundry: `OddsBook`, `sources/`, `hooks/`, tests, deploy scripts |
| `scripts/` | `smoke.ts`, ENS and deploy scripts |
| `deployments/` | `<network>.json`: addresses and the test ENS parent |
| `docs/plans/` | One plan per stage, each published with the `plans` CLI |

## Rules (short)

- Feature work: an agent on a branch opens a pull request; the lead checks CI and squash-merges. Small fixes go straight to `main`. `main` always builds.
- Every UI action is drivable by Claude: a real button, an outcome `aria-label`, `data-action`, `data-state`, and one `aria-live` announcer.
- Odds only in money. Live prices in every example (ETH was about $1,371 on 5 December).
- Verify every chain, oracle, API and SDK call before code depends on it; record it in `docs/10-findings.md` with the date and source.

## Design system

The token table and type choices are in the execution prompt under "Design v2, lighter grounds". Hairlines `#2a3d59`, `#3d5678`; text `#f2f7fa`, `#b4c3d1`, `#8496a8`. Reference: `prototypes/concepts/board.html`.
