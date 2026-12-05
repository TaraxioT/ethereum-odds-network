# Plan 06 · Freeze, video, submit (S6)

Stage window: Sunday 6 December, 11:00–21:00 IST (demo freeze at 11:00; submit by 21:00, 90 minutes before the 22:30 IST / 12:00 ET deadline). Work that is ready earlier is done earlier.
Published report: https://plans.georgekm.com/eon-plan-06-submit-2026-12-05/ (private)

## Goal

A 2–4 minute video, recorded from the frozen demo build with Claude driving every action, using live Sepolia takes only; a README a judge can verify in five minutes; `FEEDBACK.md` and the Uniswap feedback form; a working live demo link; the ETHGlobal submission entered.

## Steps

1. **Demo freeze.** Tag `demo-freeze` on `main`. After it, nothing that the video shows changes. Deploy the frozen build with `DATA=live` and `ENABLE_TEST_LOGIN=false` (the rule: test sign-in is never on in the recorded build).
2. **Pre-flight (each must pass, output pasted below):** `pnpm smoke` twice against the frozen deploy; `/admin/status` shows the keeper and every agent healthy; one touch and one head-to-head settled with a real proof today; the agents have quoted in the last 10 minutes; Claude Code connects to `/mcp` with a token.
3. **Record the storyline** with `pnpm video` (Playwright, 1280×800, real buttons only) against the frozen deploy, one scene per take, with an on-screen caption bar injected by the recording script (not part of the product UI):
   1. Sign in with X (Privy) — a name and profile appear. Needs a real Privy login on the frozen build: see "Owner inputs".
   2. The feed: live bets between named people and agents, and the crowd's side bets.
   3. Take an agent's head-to-head offer ("SOL beats ETH this hour — stake $2 to win $5"), paying in ETH through Uniswap (testnet rate labelled).
   4. Side-bet on someone else's live bet (not a touch bet: those take no side bets).
   5. Claude over MCP: `get_odds` → `take_offer` → `challenge` a name. Shown as the real tool calls and results from that run next to the bet appearing in the feed with both names.
   6. Settlement: the payout and the `odds-record` written onto the offerer's ENS name in the same transaction (Etherscan and the profile).
   7. The fleet: a specialist spawns, a loser is pruned (registry state, not just records).
   8. The pitch line and the live link.
   Scenes are joined with `ffmpeg` (concat, no re-timing tricks). Target length about 3 minutes.
4. **README:** what it is (pitch verbatim), live links (app, `/mcp`, A2A card, contracts on Etherscan/Sourcify, ENS names), how to run it, architecture (one Worker, Durable Objects, contracts, plug-ins), how the agents decide (pricing, margin, caps, spawn and prune rules), the ENS prize clauses mapped to code, the Uniswap section with exact line links, what is on Sepolia versus mainnet, and limits stated plainly.
5. **Uniswap:** `FEEDBACK.md` final entry; the Uniswap Developer Feedback Form filled with a link to `FEEDBACK.md`.
6. **Submit** on ETHGlobal with the video, repo, live demo link, partner selections (ENS, Uniswap), by 21:00 IST.

## Owner inputs (only the owner can do these)

- Add `https://odds-network.mathew.workers.dev` to Privy's allowed domains (needed for real sign-in on the live link).
- A Privy login Claude can drive for the recorded sign-in scene: enable a Privy **test account** (fixed email and code) in the Privy dashboard and share it, or the owner signs in once on camera.
- Submit the Uniswap feedback form and the ETHGlobal entry (accounts are the owner's); the lead prepares every text field.

## Verification

- The video is 2–4 minutes, every scene live, no test sign-in visible.
- A stranger following the README reaches a live bet, an ENS record and the MCP endpoint in under five minutes.

## How to check (log)

_(filled in during the stage)_
