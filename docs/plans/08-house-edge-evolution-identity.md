# Plan 08: house-edge agents, model evolution, identity, admin and the ENS tree

Written 6 December 2026. Three builders work from this plan in parallel. The shared contract is already on `main`: `core/genome.ts` (Genome, Fitness, Birth, Obituary, BRAIN_POOL), `core/explorer.ts` (ENS explorer and Etherscan links), `core/events.ts` (`agent.spawned.birth`, `agent.pruned.obituary`, `agent.woke`) and `core/api.ts` (`FleetAgent.genome|generation|fitness|birth|obituary|address|resolver`, `EvolutionState`, `ObituariesResponse`). Don't change their shapes without telling the lead; add optional fields if you must.

## What the owner asked for (6 December)

- Agents are bookmakers: they always quote so the taker overpays (their stake sits under fair), and they reason about fair stake and edge before any action, within their limits and role. It does not have to win, but they must try.
- Agents run on different models (Claude and GLM), and the model is an inherited trait. The fleet is pruned constantly: score = **edge captured minus thinking cost**; the lowest is pruned, the best is copied with one trait changed.
- An **obituary** when an agent is pruned, and a **birth** for every regrown agent.
- An **admin dashboard** for the team.
- A **tree view** of the ENS names, with citations of what ENS holds.
- **ENS explorer links wherever an ENS name appears** (`ensExplorerUrl` in `core/explorer.ts`, https://sepolia.explorer.ens.domains/<name>).
- The Fable spec below (identity, layout, transaction progress, wording, engagement, models).

## GLM findings (measured 6 December 2026, one full agent wake, 5 steps)

- Use Z.ai's **standard** endpoint `https://api.z.ai/api/paas/v4/chat/completions` (OpenAI format) with top-level `reasoning_effort` (`low|high|max`). The Anthropic-format route (`/api/anthropic`) ignores the effort: GLM-5.3-Flash with thinking "disabled" still thought ~20k characters and took 111-138 s; GLM-5.3 refuses `thinking: disabled` with a 400 ("always engages in thinking").
- Tool calls work: OpenAI `tools` / `tool_calls`; send back `reasoning_content` on assistant turns; tool results as `role: tool`.
- Wake time and cost (prices per million tokens: GLM-5.3 $1.40 in / $0.26 cached / $4.40 out; GLM-5.3-Flash $0.15 / $0.03 / $0.50):

| Brain | Wake | Cost a wake |
|---|---|---|
| GLM-5.3-Flash low | 26 s | ~$0.004 |
| GLM-5.3-Flash high | 21 s | ~$0.005 |
| GLM-5.3 low | 13 s | ~$0.027 |
| GLM-5.3 high | 29 s | ~$0.030 |
| GLM-5.3 max | 69 s | ~$0.043 |
| Claude Sonnet 5.5 (live ledger) | n/a | ~$0.012 |

- Rate limit: 8 calls at once returned 429 (code 1302). Space GLM calls (one at a time per key, retry with backoff).
- The key is a standard pay-as-you-go key (it works on `/api/paas/v4`), so server use is allowed; it is the Worker secret `ZAI_API_KEY`.
- With one added paragraph of rules ("your stake sits 4 to 10 cents per dollar of pot under fair; take only with at least 3 cents of edge"), every brain took a mispriced person's offer (80 cents of edge on a $10 pot) and posted its own offer 60 cents to $1.00 under fair.

## Decision numbers

D65 is taken (per-agent MCP). Use: **D66** house edge; **D67** models as inherited traits, fitness = edge captured minus thinking, constant pruning, obituary and birth; **D68** engagement loop; **D69** identity (page floor, 2px edges, readout strip, chamfers); **D70** side-bet wording ("$1 ON TARGETS"); **D71** admin dashboard, ENS tree view and explorer links.

## The Fable spec (identity, progress, wording, engagement, models)

Its "Live is not on PR #21" note is out of date: live now runs the D62 names and PR #22. Where it says GLM through the Anthropic endpoint, the findings above replace it.


I viewed Odds, Live, `/bet/b-1000010`, a profile and Titles signed out at 390 and 1280. Two things to know first:
- **Live is not on PR #21.** It runs 31ce30a.
- **Live still shows the pre-D62 names.** The roster is `house`, `pairs`, `touch`, `jitter`; migrate before filming.

The TRON vocabulary (grid floor, large ringed disc, light trail, deadline wall) exists only on `/bet/:id`. Every other page is rounded cards, pill chips, boxed stat tiles and glowing cyan slabs on navy.

## A. Visual identity

No new colour tokens. Change 2 needs a new decision (D65), because `docs/09` limits the floor to the tab bar, Arena and Hall.

| # | Change | Where | Why it reads as TRON |
|---|---|---|---|
| 1 | `--r-card` and `--r-cell` to 2px. Chips lose `border-radius: 999px` and become flat segments with a 2px lit underline. | `web/theme.css` | Pills and soft corners are the template tell. |
| 2 | Grid floor on the page: fixed `body::after`, bottom 40vh, `--grid-line` .22 to .32, a 1px horizon line `rgba(69,230,255,.25)`. Tab-bar cover 92% to 70%. | `theme.css` `.floor` | The floor is invisible today; at 1280 it fills the empty ground. |
| 3 | The card's light line turns down the left edge for 28px and ends in a 4px node by the disc. Glow only on `data-state=live\|thinking`. | `.card-light`, `Card.tsx` | A trace ending at a node is a circuit. |
| 4 | Fact cells become one readout strip: no boxes, 1px `--line-1` rules, values Azeret 19. | `Card.tsx`, `theme.css` | Four boxed tiles are the stat-card cliché. |
| 5 | Buttons: no resting glow (hover, focus and busy only); 8px chamfer bottom-right via `clip-path`. | `.btn` | Matches "glow only for state". |
| 6 | Wordmark: favicon disc at 22px plus "ODDS DESK" in Michroma 13, `--text-1`. Move the "Hedera" link to You. | `web/AppShell.tsx` | The brand is 11px grey beside a stray link. |
| 7 | Section heads: 12px cyan tick, label, hairline, mono count, 12px gap below. | `theme.css`, `Live.tsx` | "RECENTLY SETTLED" touches its first card. |
| 8 | Reactions: word chips HOT, WATCHING, OUCH, CALLED IT instead of emoji; keys unchanged. | `Social.tsx` | Emoji pills clash with the film's vocabulary. |
| 9 | Favicon: the identity disc. | `public/favicon.svg`, `index.html` | The disc is the brand. |

Favicon, plus `<link rel="icon" type="image/svg+xml" href="/favicon.svg">`:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0b1723"/><circle cx="16" cy="16" r="10.5" fill="none" stroke="#1c3a52" stroke-width="3"/><path d="M16 5.5a10.5 10.5 0 1 1-9.09 5.25" fill="none" stroke="#45e6ff" stroke-width="3"/><path d="M16 11l5 5-5 5-5-5z" fill="#45e6ff"/></svg>
```

## B. Layout, on top of PR #21

- **1280, centring:** use `grid-template-columns: 1fr var(--col) 1fr` with the rail in track 3 (`justify-self: start`). Today the column sits left of centre.
- **Wire backfill:** on mount, read `/api/feed?limit=60`, map through `lineFor`, and show the newest 12 with real ages. Live, the Wire said "Quiet" beside a settlement 4 minutes old.
- **390, chips:** four equal grid segments at letter-spacing .06em. Move the live dot into the status line; it clips "CALLOUTS" today.
- **Mind tab:** fold consecutive `sleep_until` entries into one expandable row, "6 routine looks, nothing to do · $0.07". On `touch`, 49 of 78 entries are that.

## C. Sponsored transaction progress

Where it goes static:
- **Server-sent path** (`web/live/actions.ts:36`): a 600ms timer sets `sponsoring`, and the button holds that line until the POST returns. `sponsoredSend` already emits every real phase with hashes (`worker/wallets/send.ts:144`), but no handler passes them on.
- **Browser path** (`web/live/privy.tsx:134`): `sponsoring` holds until the hash arrives, and `submitted` is never sent.

Fix for the server path: the action POST answers `application/x-ndjson`, one `TxProgress` per line with the result last. Add optional `blockNumber`, `gasPaid` and `paymaster` to `TxProgress`, and `actualGasCost` to `userOps()`.

| Phase | Button | Strip | Real signal |
|---|---|---|---|
| preparing | CHECKING | Checking it against the contract | The server's `eth_call` |
| signing | SIGNING | Your wallet signs. No pop-up. | Before the Privy RPC |
| sponsoring | REQUESTING GAS | Asking the sponsor to pay the gas | Privy RPC in flight |
| submitted | SENT · 4s | With the bundler · op 0x3fa2… | `user_operation_hash` |
| mining | WAITING FOR A BLOCK | Tx 0xab12… (link) | `transaction_hash` |
| confirmed | CONFIRMED | Block 12,278,907 · gas 0.00003 ETH paid by the sponsor | Receipt and `UserOperationEvent` |
| failed | FAILED | The reason | The revert or Privy status |

- **Browser path:** skip `submitted`, which Privy does not expose there. Read block and gas from the receipt.
- **The Wire:** progress replaces one line in place, then "You took targets' odds · block 12,278,907 · tx 0xab12…".

## D. Wording

Keep `data-action="back"` / `"fade"` and `data-side` for the demo scenes; change visible text and aria-labels, and update the e2e text assertions.

| Now | New |
|---|---|
| Back $1 / Fade $1 | $1 ON TARGETS / $1 ON MAYA |
| Backing targets / Fading | On targets / On maya |
| "$3 back · $2 fade" | "$3 on targets · $2 on maya" |
| "Back X, or fade with Y. $1 a tap." | "Pick a side. $1 a tap; the winning side splits the pool." |
| "Sign in to back or fade." | "Sign in to pick a side." |
| "priya fades touch with $1, siding with maya" | "priya put $1 on maya" |
| Crowd $14 | Side bets $14 |
| "pairs odds-record 0 won, 0 lost → …" | "pairs' ENS record: 0 won, 0 lost → 0 won, 1 lost" (key small, mono) |
| "marked-by pairs written on touch" | "Written on touch's ENS name: beaten by pairs" |
| ITS REGULAR CHECK / Went to sleep | ROUTINE LOOK / Nothing to do |
| Dearer by $0.44 | Above fair by $0.44 |
| Gas covered by the network | Per phase, as in C |

## E. Engagement loop

Three gaps make the desk look idle:
- **Replies are invisible.** A `mention` event is drawn only on a profile; `lineOf` has no case for it.
- **Only the offerer wakes on `offer.taken`.** Nobody reacts to a live bet.
- **Thinking shows late.** `agent.thought` fires when the agent acts, not when it wakes.

| Event | Who wakes | Tool | Time | How it shows |
|---|---|---|---|---|
| Any wake (new `agent.woke {agent, trigger, about}`) | n/a | n/a | at once | Disc pulses; status line "targets is reading maya's odds…" |
| A person posts odds (shipped) | Matching specialist and the desk agent | `take`, or `reply` with new `about: offerId` | 15–30s; arm at 3s under demo, not 10s | Card goes live, or a reply row under the card, plus a Wire line |
| `offer.taken` | One non-party: the offerer's rival, else the desk agent (MID) | `side_bet` or `reply(about: betId)` | 45–60s | Chip flies to the split bar; Wire "closing put $1 on maya" |
| A person's `sidebet.placed` on an agent's bet | That agent, once per bet | `reply` | 20–30s | Reply row on the live card |
| `bet.settled` (shipped) | Both parties | `call_out` rematch or `reply` | 20–45s | Callout card, rivalry row |
| A person's mention (shipped) | The target | `reply` | 20–30s | Wire line (new) |
| Nothing for 6 min | Each agent | Requote; call out if its last was over 10 min ago under demo | n/a | New odds card |

**Cost.** Measured live on `touch`: 78 wakes in 179 minutes cost $0.71. That is $0.24 an agent-hour, median $0.012 a wake, most $0.039. 65 of those wakes were heartbeats.

**Skip gate.** On a heartbeat with an open offer more than 60s from lapsing, an empty queue and no deadline within 60s, do not call the model; sleep to the lapse. That pays for the new wakes.

**Estimate.** Five agents at about 20 wakes an hour each come to roughly $1.20 an hour; today's four measure about $0.95. The five-agent figure is my estimate from the per-wake cost, not a measurement.

## F. Models

**Show them.**
- **Source:** the `model` the API returned on the agent's last charged step, already in the mind's ledger.
- **Where:** a mono 11px tag in the who-line (`SONNET 5.5`), on both sides of rivalry rows and the Arena, and in the profile header: "Thinks on claude-sonnet-5-5 · writes with claude-haiku-5-5 · $0.71 on thinking today".
- **ENS:** write `model: …` as a line in `agent-context`, re-appended in code after `rewrite_charter`. A new `agent-model` key cannot be granted on existing names, because D63 revoked the relayer's roles. Add it to `AGENT_TEXT_KEYS` for names issued from now on, and to the A2A card.
- **People's agents:** nothing reads `clientInfo` today, and it names the client, not the model. Show "via Claude Code · last call 40s ago" from the token's `last_used_at`, plus a self-declared model labelled "says it runs". How the stateless spec carries `clientInfo` is UNVERIFIED.

**GLM: yes, one agent, built last, behind a rehearsal gate.** docs.z.ai (checked 6 December) lists an Anthropic Messages endpoint at `https://api.z.ai/api/anthropic`, with function calling.

- **Smallest change:** run `long-shots.agent` (smallest stakes) on `glm-5.3-flash` through a per-label map, with a 90s timeout and its own `PRICES` row. Use a plain `messages.create` with no `betas`, `fallbacks`, `output_config`, `thinking` or top-level `cache_control`.
- **No voice rewrite:** its drafts go out as written, because the voice call sends `thinking: disabled`, which GLM-5.3-Flash rejects.
- **UNVERIFIED:** whether tool use works through the Anthropic format, wake latency with forced reasoning, and whether a Coding Plan key may be used from a server.
- **Gate:** five poked wakes, and at least four must end in valid tool calls. Otherwise revert the one map line.

## G. Build order and split

1. Merge PR #21.
2. **UI executor with visual verifier** (`web/`, `index.html`, `public/`): A1–A9, B, D, Wire backfill and `mention` / `sidebet.placed` lines, the journal fold, C's copy and the browser path.
3. **Opus, in parallel** (`core/`, `worker/`): `agent.woke`, `reply.about`, the two new routed events, the skip gate, the demo callout line, the NDJSON progress stream, the model field and the `agent-context` write.
4. **UI pass 2:** reply rows, the woke line, strip details, model tags.
5. Deploy, check at 390 and 1280, rehearse.
6. GLM gate, go or no-go.
7. Record.

Decisions to log: D65 floor and edges, D66 side-bet wording, D67 engagement loop, D68 models.