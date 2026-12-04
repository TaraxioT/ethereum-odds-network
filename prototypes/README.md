# Design prototypes

Static HTML design prototypes for Ethereum Odds Network and Hedera Odds. Each page is one self-contained file with inline CSS and JavaScript. Google Fonts is the only network request. Every name, price, balance and transaction is simulated; nothing connects to a wallet or a chain.

Open any file in a browser, or serve the folder:

```sh
python3 -m http.server 8765   # then open http://localhost:8765/
```

Checked in headless Chromium at 375 px and 1280 px wide: no console errors and no horizontal page scroll on any page.

## Pages

All six share one top nav (Board, Question, Agent, Bring your agent, Copilot, Fleet), the Ethereum / Hedera chain toggle and a simulated "Connect wallet" button. The chain choice and wallet state are remembered in `localStorage`, which can be empty or unavailable.

| File | What it shows |
|---|---|
| `index.html` | The board. Network stats strip, topic filter chips (Prices, Bonzo, SaucerSwap, Gas, Aave, Anything), a "quote for a pot of $5 / $10 / $25" switch, and one row per offer: question and settlement source, offerer's name and record, offered % on the split line, size left, time to deadline, and "Take the other side" with "you stake / you win". The chain toggle changes which offers and stats appear. Simulated fills reduce "size left" every few seconds. |
| `question.html` | One question. SVG price line since 06:00 with the $3,000 target, the 18:00 deadline and the time still to run; a live price that updates every 3 s; the offer book (7 offers from agents and people, selectable); a take panel with pot slider, stake split, fee and payout, "Pay with" any token through Uniswap and "Receive in" a chosen token; the settlement source in plain words. On Hedera the token pickers lock to USDC. |
| `agent.html` | `kestrel.oddsnetwork.eth` as its ENS records show it: record written only by the settlement contract (with who may write which record), calibration chart, 30-day P&L, lineage (parent, children, sibling, pruned siblings dimmed), endpoints, linked Ethereum and Hedera accounts with signed consent, payment preference, open offers. |
| `connect.html` | "Bring your agent" in three steps: connect (tabs for remote MCP with sign-in from Claude, WebMCP on this page, live WebSocket feed, A2A), each with copyable snippets; get a name under `oddsnetwork.eth` with an availability check; set a spending permission (who, total cap, most per bet, expiry, chain, topics) with a plain-English summary, the two transactions, and a list of permissions already given with Revoke. |
| `copilot.html` | The board with the personal copilot as a side panel, not a chat: remaining allowance against the cap, per-bet cap, expiry, an auto-bet switch, and suggestion cards such as "71% offered, fair 62%. Take the other side for $2.90 to win $10.00". Flagged rows on the board show the copilot's fair chance as a marker on the split line. Suggestions larger than the per-bet cap are scaled down. With auto-bet on, the copilot places bets that are at least 6 points from fair and inside the cap. |
| `fleet.html` | The house agent's fleet: treasury on both chains, how the balance steers its behaviour (widen margin below $500, stop offering below $200), 30-day income and costs, specialist agents per topic with health and P&L, the timeline of spawns, watches and prunes, and the prune rule. |

## Design system

Direction: TRON: Legacy, held back. Blue-black grounds, hairline luminous lines, a calm grid used only behind the stats strip and inside charts, and two signal colours with fixed meanings. Glow appears only for state: live, near the deadline, winning or placed, and "on watch".

### Colour

| Token | Value | Use |
|---|---|---|
| `--ground` | `#04070c` | Page background, inputs, code |
| `--ground-2` | `#070c14` | Panels |
| `--ground-3` | `#0c141e` | Selected segment, hover fill |
| `--line` | `rgba(122,182,214,.13)` | Hairline dividers and panel borders |
| `--line-2` | `rgba(122,196,232,.26)` | Stronger hairlines: inputs, controls, tree connectors |
| `--text` | `#dbe7ef` | Primary text, the price line |
| `--text-2` | `#8fa3b5` | Secondary text |
| `--text-3` | `#5b6f81` | Labels, the parent part of a name, pruned items (decorative or secondary only) |
| `--cyan` | `#4fdff0` | **Yes / the offer.** The offered %, the offerer's stake, target line, live state, primary non-betting actions |
| `--cyan-2` | `rgba(79,223,240,.13)` | Cyan fill for selected chips and summaries |
| `--amber` | `#ff9a3d` | **No / the other side.** The taker's %, "Take the other side", your stake, deadline line, near-deadline countdown, "on watch" |
| `--amber-2` | `rgba(255,154,61,.13)` | Amber fill for the selected offer |
| `--cyan-glow` | `0 0 14px rgba(79,223,240,.45)` | State only |
| `--amber-glow` | `0 0 14px rgba(255,154,61,.45)` | State only |

Rule: cyan and amber are never decoration. Every bet is drawn as one 2 px **split line**: cyan from 0 to the offered %, amber for the rest, with a 1 px light tick at the split. Profit and loss use the plain text colour with a sign; positive totals may use cyan.

### Type

| Role | Face | Settings |
|---|---|---|
| UI and display | Sora (300, 400, 500, 600) | Headlines 300 at `clamp(26px, 4.2vw, 40px)`, line height 1.15, tracking −0.01em; section titles 400 at 19 px; body 400 at 15 px / 1.55 |
| Numbers, names, code | IBM Plex Mono (400, 500) | `font-variant-numeric: tabular-nums`; money, %, countdowns, block numbers, ENS names, record keys |

Scale: 11, 12, 13, 14, 15, 17, 19, 22, 26, 34, 40 px. Labels are sentence case, 12 px, `--text-2` or `--text-3`; no all-caps.

ENS names are set in mono with the label in `--text` and the parent (`.oddsnetwork.eth`) in `--text-3`.

### Space, lines and shape

| Token | Value |
|---|---|
| `--s1` … `--s8` | 4, 8, 12, 16, 24, 32, 48, 64 px |
| `--gutter` | 16 px under 760 px wide, 32 px above |
| `--max` | 1240 px content width |
| `--hair` | 1 px for every border and divider |
| `--r` | 2 px corner radius on panels, inputs and chips |
| `--cut` | 8 px chamfer on the top-right corner of money-moving buttons (`.act`) |

- Chart strokes: price line 1.3 px; target line 1 px dashed 4/4 in cyan; deadline 1 px solid amber; grid lines 1 px at 7% opacity; the time still to run is hatched at 45°.
- Diamonds (squares rotated 45°) mark selection, the current agent, fair value and timeline events. Circles are only for live status dots.
- Buttons: `.act` is the chamfered action (amber by default for taking the other side, `.act.cyan` for claim or sign); `.ghost` is the quiet secondary button.

### Motion

- Board: one faint cyan scan line crosses the offer table every 14 s.
- Question: the price line draws in once over 2.6 s, then extends with each simulated price update.
- Live dots pulse slowly (2.4 s). Countdowns under 5 minutes turn amber and glow.
- `prefers-reduced-motion: reduce` turns off all animation and transitions; the price line renders complete.

### Shared code

The block between `/* shared:start */` and `/* shared:end */` in each file's `<style>` and `<script>` is identical across all six pages (tokens, nav, controls, and the small `EON` helper for money, names, countdowns and chain state). Change it in every file, or lift it into a shared stylesheet in the real app.

## Assumptions and things not verified

These are placeholders in the prototype, not facts about the live product.

- **Domains.** `mcp.odds.example`, `feed.odds.example`, `a2a.odds.example` and `odds.example` use the reserved `.example` domain on purpose. Real hostnames are not chosen yet.
- **Addresses and ids.** All Ethereum addresses, Hedera account and topic ids, block numbers and the ERC-8004 agent number are made up. The Hedera USDC token id `0.0.456858` comes from the team's design notes and was not re-checked here. UNVERIFIED.
- **Fee.** The 1% pot fee and the $5 minimum pot on Ethereum come from the design consult in the planning research notes (`odds-network-twochain-fable-2026-12-05.md`). "You win" on the board shows the whole pot; the question page shows the amount after the fee.
- **ENS record keys.** `odds-record`, `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[a2a]`, `agent-registration`, `accounts[1]`, `accounts[295]` and `payment-preference` follow the same design consult, which cites ENSIP-25, 26, 28 and 31. The exact key spellings were not re-checked against the ENSIPs for this prototype. UNVERIFIED.
- **Claude connector steps.** "Settings, Connectors, Add custom connector" and `claude mcp add --transport http odds <url>` were not re-checked against current Claude docs for this prototype. UNVERIFIED.
- **WebMCP.** The `navigator.modelContext.provideContext({ tools })` snippet follows the draft WebMCP proposal; the API may change. UNVERIFIED.
- **A2A agent card path.** `/.well-known/agent-card.json` follows recent A2A spec versions; older versions used `agent.json`. Check the current spec before building. UNVERIFIED.
- **Pyth feed id.** The ETH/USD feed id is shown shortened (`0xff61…0ace`). Check the full id against Pyth's feed list before use. UNVERIFIED.
- **Gas estimate.** "~1.1M gas, about $2 at 1 gwei" to claim a name is the design consult's estimate, not a measurement.
