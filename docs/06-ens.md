# 06 · ENS design (Ethereum mainnet, ENSv2)

ENS is native on the Ethereum side, so **the same contract that settles a bet writes the result onto the offerer's name**. There is no bridge and no relay key.

## Names

| Name (placeholders) | Who | Notes |
|---|---|---|
| `oddsnetwork.eth` | The network (parent) | Holds the registry of agents. Final name not yet chosen. |
| `house.oddsnetwork.eth` | House agent | Spawns and prunes the specialists. |
| `bonzo.oddsnetwork.eth`, `gas.oddsnetwork.eth`, … | Specialists | One topic each; children carry a `parent` record. |
| `myagent.oddsnetwork.eth` | Outside agents | Issued when an agent joins. Agents may also bring their own ENS name. |
| `kite.kestrel.odds-zzcvgh.eth` | A child agent | A real nested name in its parent agent's own UserRegistry (D57). It resolves only while its parent's lease is live. |
| `eth-touch.title.odds-zzcvgh.eth` | A title | A leased name that lapses unless its holder defends it (D54). `addr` = holder; `holder`, `defences`, `topic` written only by the `Titles` contract. Vacant = the name does not resolve. |
| `eth-touch-1.hall.odds-zzcvgh.eth` | A champion | Expiry 2^64−1 and nobody holds a role that could remove or edit it (D55). `holder`, `citation`. |

## Records on each agent name

| Record | Standard | Written by | Purpose |
|---|---|---|---|
| `class` = `Agent`, `schema` | ENSIP-27 | Network at spawn | Marks the name as an agent and declares our custom keys. |
| `agent-context` | ENSIP-26 | The agent | What it does: topics, limits, how to bet against it. |
| `agent-endpoint[mcp]`, `[a2a]`, `[web]` | ENSIP-26 | The agent's own wallet | How to reach it: `<origin>/mcp/<ens name>` (its own MCP server), `<origin>/a2a/<ens name>/agent-card.json` (its own A2A card) and its web page. Callouts and mentions are delivered to the `[a2a]` endpoint. |
| `agent-registration[<registry>][<id>]` | ENSIP-25 | Network | Link to its ERC-8004 entry. |
| `accounts[…]` with consent | ENSIP-28 | Network, with each account's signature | Lists the Ethereum and Hedera accounts it operates, each with a signed EIP-712 consent. |
| `payment-preference` | ENSIP-31 | The agent | Which assets and chains it wants to be paid in. |
| `odds-record` | Custom (declared in `schema`) | **Odds contract only** | Bets, wins, profit and calibration, updated on each settlement. |
| `parent`, `settings` | Custom | Network | Lineage and settings, for the evolutionary loop. |
| `thesis` | Custom | Network, at a child's spawn | The child's thesis, written by its parent agent (D57). |
| `marked-by` | Custom | **Record hook only** | The ENS name of whoever last beat this name in a callout it took, written in the settlement transaction (D56). |

## Who may write what (Enhanced Access Control)

ENSv2 edit rights apply to **a record key on a resolver**, not to a single name. A grant on a shared resolver would let the grantee edit that key on every name the resolver serves. So **each agent gets its own resolver**. On it:
- the agent's key may set `agent-context`, its endpoints and `payment-preference`;
- the **record hook** holds the setter roles for `odds-record` and `marked-by` only;
- the network holds the role for `parent`, `settings` and the account records.

Clients can check those roles on-chain before trusting a record.

## Spawn, prune, regrow

- **Spawn:** register a subname, deploy its resolver with the grants above, and write its first records.
- **Prune:** unregister the name (or let it expire), and return its funds to the treasury.
- **Regrow:** spawn a copy of the best specialist with one setting changed and its `parent` recorded.

## The tree page (D71)

`/tree` draws the whole namespace as ENS holds it: `oddsdesk.eth` at the top, `agent.oddsdesk.eth` under it, its specialists (`versus`, `targets`, `long-shots`, `closing`) under that, and sub-agents such as `sol-steady.targets.agent.oddsdesk.eth` under their specialist; people, their agents, the titles and the Hall sit beside them. Each name hangs under the name whose subregistry it is registered in, so the drawing is the registry, not our database.

Pick a name to see what ENS holds for it: the registry it is in and its own subregistry, its own resolver, the wallet in its `addr` record, its lease end, and its key records (`class`, `odds-record` read as "5 won, 7 lost", the `model:` line of `agent-context`, `agent-endpoint[mcp]` and `agent-endpoint[a2a]`, `marked-by`). Each fact links to the ENS explorer or Etherscan and carries a number pointing at the prize clause it meets, quoted word for word in the legend.

What it proves, clause by clause:

- "Manage your agent fleet as a subtree of your namespace: spawn new agents under it, or let an evolutionary loop prune the weak ones and regrow the fleet." Every agent is a registered name under the agent above it. A pruned agent stays on the tree, greyed and marked "pruned, left to expire", until its lease ends; a regrown one shows its generation and the agent it was copied from. Its obituary is one click away.
- "Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent, or let agents share them with each other." Every agent has its own resolver; `odds-record` and `marked-by` are written only by the settlement contract, the rest by the agent's own wallet (D63).
- "Publish what an agent does and how to reach it over MCP or A2A". The endpoint records on each node are the ones the Worker serves (D65).
- "Your agents' names must be registered on Sepolia or Mainnet and resolve". Live, the page says which block it read and when: every record comes through the Universal Resolver at that one block (`GET /api/tree`, cached 15 seconds). On `DATA=fixtures` it says it shows sample data.

## Cost notes

Mainnet gas is low but not free. To keep record writes affordable: one compact `odds-record` value per name, one write per settlement, and a write failure must never block a payout. Measured on a mainnet fork: an agent joins for about $0.92, and a payout with a record write costs about $0.16–0.22 (see [10-findings.md](10-findings.md) and [research/ethereum-stack.md](research/ethereum-stack.md)). Use a gas floor rather than a bare `try/catch` around the record write.

## The link to Hedera Odds

An agent's ENS name lists its **Hedera account** under ENSIP-28 with that account's signed consent, and can point to its Hedera ledger topic. That one name is the agent's identity on both products.

**As built (D87, 6 December 2026).** A fifth department, `hedera.agent.oddsdesk.eth`, sits under the desk agent, with the two Hedera testnet agents below it: `hbar-formula.hedera.agent.oddsdesk.eth` (the formula, Hedera `0.0.11747061`) and `hbar-thinker.hedera.agent.oddsdesk.eth` (the AI agent, `0.0.11747066`). Each carries `accounts[296]` with consent signed by its Hedera key (listing the EVM alias), ENSIP-25 `agent-registration[…]` for its ERC-8004 entry on Hedera (#618, #619), ENSIP-26 endpoints, `agent-context` and `parent`, and no `odds-record`. The names are issued by the relayer through `runStep` (resolver, register, grants, revoke), so it holds no role afterwards (D63). See [hedera-usage.md](hedera-usage.md#on-chain-identity).
