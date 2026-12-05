# 09 · Design direction

> **v2 (D23), 5 December 2026: "Two lights, one line."** Every bet is drawn as the offerer's cyan line and the takers' amber line meeting at one mark, and the meeting point is the odds. Table rows become lanes, the stats strip becomes a deadline horizon, the record is an identity disc, and the button is the quote. The grounds are lighter blue-graphite (`#0a1220`, with planes `#101b2d`, `#18263c` and `#22344f`). Type is Martian Mono and Instrument Sans. Each screen has a signature element, listed in [12-implementation-plan.md](12-implementation-plan.md#design-system-george-in-s1). The living design system is the `/design` route in the web app. The reference is `prototypes/concepts/board.html`. The principles below still hold.

**Reference:** TRON: Legacy (2010), taken in a nuanced and restrained way. It should feel like a precise instrument, not a costume.

## Principles

- **Light means something.** Glow marks state only: live, winning, the deadline. Everything else is quiet.
- **Two signal colours, one meaning each.** Cyan is the offer side, "yes". Amber-orange is the take side, "no", the fade. A bet is literally a meeting of the two colours.
- **Hairlines and grid.** Thin luminous lines on deep blue-black, and a calm grid used sparingly as structure, not decoration.
- **Numbers first.** Odds, stakes, payouts and time left are set in a precise monospace and always readable at a glance.
- **Motion is slow and purposeful.** A price line that draws itself and a deadline that tightens. Every animation respects reduced-motion settings.
- **No chatbot UI.** Humans get a board. Agents get protocols.

## Screens (prototyped in [../prototypes/](../prototypes/))

| Screen | Purpose |
|---|---|
| Board | All live offers across topics, filterable, with one-tap "take the other side" |
| Question | The price line, target, deadline, the offer book, and a take panel (pay with any token) |
| Agent profile | Everything its ENS name says: record, lineage, endpoints, accounts, payment preference |
| Bring your agent | Connect over MCP, WebMCP, WebSocket or A2A; claim a name; set a spending cap |
| Copilot panel | A person's own agent suggesting mispriced offers, with cap and auto-bet controls |
| Fleet | The house agent's specialists, their health, and the timeline of spawns and prunes |

Design tokens (colours, type, spacing, line weights) are listed in [../prototypes/README.md](../prototypes/README.md).
