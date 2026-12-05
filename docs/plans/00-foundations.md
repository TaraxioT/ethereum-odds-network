# Plan 00 · Foundations (S0)

Stage window: Saturday 5 December, 07:00–09:30 IST. Started 07:50 IST.
Published report: https://plans.georgekm.com/eon-plan-00-foundations-2026-12-05/ (private)

## Goal

By the end of S0 the repo has one buildable, deployable Worker app (web, API, Durable Object stubs), a Foundry project, shared types and the event schema in `core/`, and CI. The docs agree with `prompts/execution-prompt.md`. Every external dependency the money loop needs on Sepolia has a dated live check in `docs/10-findings.md`, and a throwaway ENS parent name is registered on Sepolia.

## Steps

| # | Step | Who | Output |
|---|---|---|---|
| 1 | Reconcile docs: new decisions D33–D44 in `docs/decisions.md`; Hedera marked out of scope in `CLAUDE.md`, `README.md` and `docs/decisions.md`; `docs/12-implementation-plan.md` rewritten to point at the execution prompt (stages, folders, rules) | Lead | Docs commit |
| 2 | Scaffold the app (pull request) | Opus agent, worktree | PR: `package.json`, `wrangler.jsonc` (Worker `odds-network`), `worker/`, `web/`, `core/`, `contracts/`, `.github/workflows/ci.yml` |
| 3 | ENSv2 on Sepolia: re-verify every address from `docs/research/ethereum-stack.md` §1.1 live; register `odds-<6 random chars>.eth` with MockUSDC from `sepolia-deployer` (a plain wallet), with a UserRegistry as its subregistry and a PermissionedResolver; record in `deployments/sepolia.json` | Agent (chain checks) | Registered name, tx hashes, findings |
| 4 | Pyth: feed ids for BTC, ETH, SOL, PEPE, DOGE, NVDA, AMD, TSLA, AAPL, gold, oil, EUR/USD; how equity and FX feeds behave on weekends and out of hours; `parsePriceFeedUpdatesUnique` with `minPublishTime = deadline` on Sepolia | Agent (chain checks) | `core/feeds.ts` data, findings |
| 5 | Chainstack Sepolia node for reliable RPC | Lead (Chainstack MCP) | `SEPOLIA_RPC_URL` in `.env` and as a Worker secret |
| 6 | Secrets: generate `AGENT_MNEMONIC` and `ADMIN_TOKEN` into `.env`; push Worker secrets with `wrangler secret put` | Lead | Secrets set, never printed |
| 7 | First deploy with `wrangler deploy`; hand the owner the Workers Builds values and the Privy domain to add | Lead | Live `odds-network.<sub>.workers.dev` |

Uniswap Sepolia quotes and Pyth on-chain verification were checked on 5 December and are not repeated.

## Layout (settled here)

```
package.json, pnpm-lock.yaml   one package; scripts: dev, build, typecheck, test, deploy
wrangler.jsonc                 Worker "odds-network"; assets from the Vite build; DOs EventLog, Agents, Keeper
worker/                        Worker entry: /api, /admin, /mcp, /ws, /.well-known, /dev/login; Durable Objects
web/                           React + Vite app (board, bet page, profiles, fleet, /design)
core/                          shared types, event schema, templates, money formatting, fixtures (DATA=fixtures)
contracts/                     Foundry: OddsBook, sources/, hooks/, test/, script/
scripts/                       smoke.ts, ens/*.ts, deploy helpers
deployments/sepolia.json       addresses and the test ENS parent
docs/plans/                    one plan per stage
```

The Cloudflare Vite plugin builds the Worker and the React app together, so `pnpm build` then `wrangler deploy` is the whole deploy.

## Decisions to record (D33 onward)

D33 the execution prompt replaces D29's simulated chain and feature flags with `DATA=fixtures|live` behind the same API; D34 Hedera out of scope; D35 partners ENS and Uniswap only; D36 product = offer, take, side bets, settle; D37 odds in money only; D38 plain on-chain offers with expiry, quotes free, fee on matched pots; D39 Sepolia now, mainnet by config, contracts never payable, claimable payouts; D40 plain contracts, plug-in allow-list, redeploy path, owner powers limited; D41 our agents' keys from one mnemonic, Privy for people only, user agents get Worker-held derived wallets; D42 MCP with API token, static A2A card, no OAuth and no WebMCP; D43 keeper and agents on Durable Object alarms, not Workflows; event log reload-from-REST on reconnect; D44 the throwaway Sepolia ENS parent (name recorded once registered).

## Verification ("how to check")

- `pnpm install && pnpm typecheck && pnpm build` succeeds; `forge build && forge test` succeeds in `contracts/`.
- `pnpm dev`, then `curl localhost:8787/api/health` (or the Vite port) returns JSON with `commit`, `data: "fixtures"`, `chainId: 11155111`, `contracts`, `rpcBlock`, `hermes`.
- After deploy: `curl https://odds-network.<sub>.workers.dev/api/health` returns the same with a real `rpcBlock`.
- `cast call` reads on every ENS address return code and expected values; the parent name resolves its owner through the ETHRegistry.
- CI green on the scaffold pull request.

Commands run and their output are pasted below as they happen.

## Video checkpoint

S0 has no UI yet. The checkpoint is the health endpoint live on workers.dev and the ENS parent visible on Sepolia Etherscan. The first recording is V1 at the end of S1.

## How to check (log)

_(filled in during the stage)_
