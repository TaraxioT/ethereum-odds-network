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

## How to check (log)

**One-time setup, done Saturday 08:55 IST:**
- `UserRegistry(0xA1D3…7D70).grantRootRoles(0x1011001 /* registrar, unregister, renew, set-resolver */, relayer)`: tx `0xb4d80940…9c4b`; `hasRootRoles` returns true.
- Relayer topped up with 2 Sepolia ETH (Sepolia gas price was about 0.0005 gwei).
- 0.1 ETH each to agent indices 0–4 and test users 1000–1003; 10 USDC to the house agent (index 0); 3 USDC each to test users 1000–1003. Deployer USDC left: 38.

