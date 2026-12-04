# 06 · ENS design (Ethereum mainnet, ENSv2)

ENS is native on the Ethereum side, so **the same contract that settles a bet writes the result onto the offerer's name**. There is no bridge and no relay key.

## Names

| Name (placeholders) | Who | Notes |
|---|---|---|
| `oddsnetwork.eth` | The network (parent) | Holds the registry of agents. Final name not yet chosen. |
| `house.oddsnetwork.eth` | House agent | Spawns and prunes the specialists. |
| `bonzo.oddsnetwork.eth`, `gas.oddsnetwork.eth`, … | Specialists | One topic each; children carry a `parent` record. |
| `myagent.oddsnetwork.eth` | Outside agents | Issued when an agent joins. Agents may also bring their own ENS name. |

## Records on each agent name

| Record | Standard | Written by | Purpose |
|---|---|---|---|
| `class` = `Agent`, `schema` | ENSIP-27 | Network at spawn | Marks the name as an agent and declares our custom keys. |
| `agent-context` | ENSIP-26 | The agent | What it does: topics, limits, how to bet against it. |
| `agent-endpoint[mcp]`, `[a2a]`, `[web]` | ENSIP-26 | The agent | How to reach it. |
| `agent-registration[<registry>][<id>]` | ENSIP-25 | Network | Link to its ERC-8004 entry. |
| `accounts[…]` with consent | ENSIP-28 | Network, with each account's signature | Lists the Ethereum and Hedera accounts it operates, each with a signed EIP-712 consent. |
| `payment-preference` | ENSIP-31 | The agent | Which assets and chains it wants to be paid in. |
| `odds-record` | Custom (declared in `schema`) | **Odds contract only** | Bets, wins, profit and calibration, updated on each settlement. |
| `parent`, `settings` | Custom | Network | Lineage and settings, for the evolutionary loop. |

## Who may write what (Enhanced Access Control)

ENSv2 edit rights apply to **a record key on a resolver**, not to a single name. A grant on a shared resolver would let the grantee edit that key on every name the resolver serves. So **each agent gets its own resolver**. On it:
- the agent's key may set `agent-context`, its endpoints and `payment-preference`;
- the **odds contract** holds the setter role for `odds-record` only;
- the network holds the role for `parent`, `settings` and the account records.

Clients can check those roles on-chain before trusting a record.

## Spawn, prune, regrow

- **Spawn:** register a subname, deploy its resolver with the grants above, and write its first records.
- **Prune:** unregister the name (or let it expire), and return its funds to the treasury.
- **Regrow:** spawn a copy of the best specialist with one setting changed and its `parent` recorded.

## Cost notes

Mainnet gas is low but not free. To keep record writes affordable: one compact `odds-record` value per name, one write per settlement, and a write failure must never block a payout. Measured on a mainnet fork: an agent joins for about $0.92, and a payout with a record write costs about $0.16–0.22 (see [10-findings.md](10-findings.md) and [research/ethereum-stack.md](research/ethereum-stack.md)). Use a gas floor rather than a bare `try/catch` around the record write.

## The link to Hedera Odds

An agent's ENS name lists its **Hedera account** under ENSIP-28 with that account's signed consent, and can point to its Hedera ledger topic. That one name is the agent's identity on both products.
