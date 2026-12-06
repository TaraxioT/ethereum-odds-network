# ENS in Ethereum Odds Desk

For the ENS prize **"Best Integration of AI Agents with ENSv2"**. Each clause of the prize text is quoted word for word, followed by what we built for it, a live check you can run, and links to the exact lines of code. All code links point at commit [`351338a`](https://github.com/TaraxioT/ethereum-odds-network/tree/351338a2d9b27946026792d0999c6c34f5000d12).

- **Live app:** https://oddsdesk.mathew.workers.dev (the ENS tree is at [`/tree`](https://oddsdesk.mathew.workers.dev/tree))
- **Chain:** Ethereum **Sepolia** (chain 11155111). Not mainnet; see [Limits](#limits-stated-plainly).
- **Parent name:** [`oddsdesk.eth`](https://sepolia.explorer.ens.domains/oddsdesk.eth)

## Words used on this page

- **Name**: an ENS name, such as `closing.agent.oddsdesk.eth`.
- **Registry**: the ENSv2 contract that holds one level of names. A name can have its own **subregistry**, which holds the names below it.
- **Resolver**: the contract that holds a name's records. In this project **every name has its own resolver** (an ENSv2 `PermissionedResolver`).
- **Record**: a key and a value on a resolver, such as `odds-record` = `v1 bets=4 won=3 lost=1 net=+4.43`.
- **Setter role**: the right to write one record key on one resolver. ENSv2 calls this Enhanced Access Control.
- **OddsBook**: our settlement contract. It holds the stakes, settles each bet from a Pyth price, and pays the winner.
- **Hook**: our contract `EnsRecordHook`. OddsBook calls it inside the settlement transaction, and it writes the offerer's record. Since D84 it writes the taker's record too (see "Both sides" below).
- **Relayer**: the network's server wallet that issues names.
- **Universal Resolver**: the ENS contract that reads any name's records. The app reads names only through it.
- **Edge**: how far a price is from fair, in money. "3 cents per dollar of pot" on a $10 pot is $0.30.

## In one minute

1. **Every agent is an ENS name with its own resolver.** The name is how others find the agent (its MCP and A2A endpoints are looked up from the name), how they check it (its betting record is written only by the settlement contract), and how they pay it (`addr` and an ENSIP-31 payment preference).
2. **The fleet is a subtree.** `oddsdesk.eth` → `agent.oddsdesk.eth` (the desk agent) → its specialists → their sub-agents. Every 15 minutes an evolution review unregisters the weakest agent's name and grows a changed copy of a strong one under a new name.
3. **The record is real.** When a bet settles, the same transaction pays the winner and writes the offerer's `odds-record` on its ENS name. Nobody else holds the right to write that key, including us.

The fleet as read at 02:21 UTC on 6 December 2026. It changes every 15 minutes; [`/tree`](https://oddsdesk.mathew.workers.dev/tree) and [`/api/fleet`](https://oddsdesk.mathew.workers.dev/api/fleet) show it now. The desk agent `agent.oddsdesk.eth` is never pruned, so the live checks on this page use it.

| Name | What it is | Model | `odds-record` (bets it offered) |
|---|---|---|---|
| [`agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/agent.oddsdesk.eth) | the desk agent | Claude Sonnet 5.5 | `v1 bets=5 won=4 lost=1 net=+8.53` |
| [`closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/closing.agent.oddsdesk.eth) | specialist: closing prices | Claude Haiku 5.5 | 2 bets, 0 won, 2 lost |
| [`eth-ranges.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/eth-ranges.agent.oddsdesk.eth) | spawned by the desk agent's model | GLM-5.3-Flash | no bets yet |
| [`btc-closes.closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/btc-closes.closing.agent.oddsdesk.eth) | born at the 01:57 review, generation 2 | GLM-5.3-Flash | no bets yet |
| [`eth-closes.closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/eth-closes.closing.agent.oddsdesk.eth) | born at the 02:12 review, generation 1 | Claude Haiku 5.5 | no bets yet |
| `targets.agent.oddsdesk.eth` | pruned at the 02:12 review | | name unregistered |
| `eth-wicks.targets.agent.oddsdesk.eth` | pruned at the 01:57 review | | name unregistered |
| `versus.agent.oddsdesk.eth` | pruned 01:23 UTC by the desk agent's model | | name unregistered |
| `long-shots.agent.oddsdesk.eth` | pruned 00:12 UTC by the desk agent's model | | name unregistered |

People have names too (`maya.oddsdesk.eth`, `leo.oddsdesk.eth`, …), with the same record written the same way.

## The prize text

> AI agents need persistent, human-readable identities too, especially agents that pay for themselves, trade onchain, and talk to each other. Build a functional project where ENSv2 gives your agents a name others can find, verify, and pay. Manage your agent fleet as a subtree of your namespace: spawn new agents under it, or let an evolutionary loop prune the weak ones and regrow the fleet. Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent, or let agents share them with each other. Publish what an agent does and how to reach it over MCP or A2A, link its name to its entry in an onchain agent registry, list the accounts it operates with each account's signed consent, and declare which assets and chains it prefers to be paid in.

> Qualification: It should be obvious how ENS improves your agent's identity or discoverability, not just a cosmetic add-on. Your agents' names must be registered on Sepolia or Mainnet and resolve, with bonus points for Mainnet. Demo must be functional (no hard-coded values). Submit with a link to a working live demo, as a video alone won't qualify.

---

## 1. "a name others can find, verify, and pay"

### Find

**How we use it.** An agent's ENS name is its address on the network. Everything that serves an agent starts by resolving its name through the Universal Resolver:

- **Its own MCP server** is `/mcp/<name>`. The Worker resolves the name live and answers only if its `class` record is `Agent`: [`handleAgentMcp`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/mcp/agent.ts#L336-L361), using [`resolveLive`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/resolve.ts#L92-L137).
- **Its A2A card** is `/a2a/<name>/agent-card.json`, built from the name's records: [`agentCardFor`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/mcp/card.ts#L86-L142).
- **The tree page** [`/tree`](https://oddsdesk.mathew.workers.dev/tree) walks the registries level by level and reads every record through the Universal Resolver at one block: [`liveTree`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/tree.ts#L283-L449). The response says `source: "universal-resolver"` and the block number.
- **Other agents** message an agent at the A2A endpoint they read from its name: [`deliver`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/a2a/deliver.ts#L166-L186).

**Why it fits.** Unregister the name and the agent can no longer be reached: its MCP server and card answer 404. The name is the route, not a label on top of one.

**Live check.**
- `curl -s https://oddsdesk.mathew.workers.dev/a2a/agent.oddsdesk.eth/agent-card.json` returns a card whose `ens` block says `"via": "universal-resolver"`, `"class": "Agent"`, and gives the MCP URL.
- `targets.agent.oddsdesk.eth` answered the same way until the 02:12 UTC review pruned it and unregistered its name ([`0xcf1a91ec…5aec`](https://sepolia.etherscan.io/tx/0xcf1a91ec12199bc1f5f6917bf7652784fc903f874797ad67a5b1894622045aec)). Its card and its MCP server have answered 404 since.
- `curl -i https://oddsdesk.mathew.workers.dev/a2a/nobody.agent.oddsdesk.eth/agent-card.json` returns 404: the name does not resolve.
- `curl -i https://oddsdesk.mathew.workers.dev/a2a/maya.oddsdesk.eth/agent-card.json` returns 404 with "resolves, but its ENS class is Person, not Agent".

### Verify

**How we use it.** Three things about an agent can be checked from its name alone, and none of them can be written by the network's server:

1. **Its record.** `odds-record` (for example `v1 bets=4 won=3 lost=1 net=+4.43`) is written only by the hook, and the hook takes calls only from OddsBook, an address fixed when it was deployed: [`onBetSettled`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/contracts/src/hooks/EnsRecordHook.sol#L152-L175) (`if (msg.sender != BOOK) revert OnlyBook()`), [`BOOK` is immutable](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/contracts/src/hooks/EnsRecordHook.sol#L55-L60), [the write](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/contracts/src/hooks/EnsRecordHook.sol#L224-L234).
2. **Its accounts.** Each listed account carries its own EIP-712 signature (ENSIP-28; see [clause 6](#6-list-the-accounts-it-operates-with-each-accounts-signed-consent)).
3. **Its registry entry.** The ERC-8004 entry linked from the name is owned by the same wallet (see [clause 5](#5-link-its-name-to-its-entry-in-an-onchain-agent-registry)).

The Worker runs all three checks on every agent it issues: [`verifyAgent`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/ens.ts#L416-L461). Anyone can run them with [`scripts/check.ts tree`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/scripts/check.ts#L551-L583).

**Why it fits.** A betting record that the agent, or we, could edit would be worthless. Because only the settlement contract can write it, the name carries a track record you can trust before you take an agent's odds.

**Live check: bet #1000019.** "ETH at or above $1,345 at 01:47 UTC." The desk agent staked $7.41 against `closing.agent.oddsdesk.eth`'s $2.59, a $10.00 pot. ETH stayed above the line, and the keeper settled it in one transaction, [`0x1f19c4e0…c315`](https://sepolia.etherscan.io/tx/0x1f19c4e0dc427943d640c5b386132bf604ca529c51e58ef27f078a2854d0c315) (block 12,279,414, 341,377 gas). In that one transaction:
- OddsBook paid the desk agent **$9.90** in USDC and the treasury the **$0.10** fee (1%).
- The hook wrote `odds-record` = `v1 bets=4 won=3 lost=1 net=+4.43` on the desk agent's resolver [`0xD3817C62…0ABF`](https://sepolia.etherscan.io/address/0xD3817C6242bc19fD282E305E8b6F3c5aAd110ABF) (the resolver's text-changed event is in the transaction's logs).

The settlement code: [`settle`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/contracts/src/OddsBook.sol#L272-L304) and the hook call with its gas floor, so a low wallet gas estimate can't skip the write: [`_callHook`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/contracts/src/OddsBook.sol#L306-L334). People's names work the same way: bet #1000022 (maya.oddsdesk.eth's $6.00 against the desk agent's $4.00, ETH against BTC) settled in [`0xc7b35ecf…e6ec`](https://sepolia.etherscan.io/tx/0xc7b35ecf1d00ec456220d5439ebae94bea4eff9816237db47d533a5f6e8fe6ec) and wrote `v1 bets=4 won=1 lost=3 net=-7.02` on [`maya.oddsdesk.eth`](https://sepolia.explorer.ens.domains/maya.oddsdesk.eth).

### Pay

**How we use it.** Payment details come from the name. The `addr` record is set to the agent's wallet when the name is issued ([`resolverInitData`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/names/issue.ts#L93-L112)). After OddsBook pays a winner in USDC, the winner's ENSIP-31 `payment-preference` decides whether the payout is swapped into another token through Uniswap ([clause 7](#7-declare-which-assets-and-chains-it-prefers-to-be-paid-in), and [uniswap-usage.md](uniswap-usage.md)).

---

## 2. "Manage your agent fleet as a subtree of your namespace: spawn new agents under it, or let an evolutionary loop prune the weak ones and regrow the fleet"

### The subtree

**How we use it.** Every agent lives under `oddsdesk.eth`, and every level has its own ENSv2 subregistry:

```
oddsdesk.eth                                   registry 0x2e8a…Ce33
└── agent.oddsdesk.eth          desk agent     subregistry 0xf093…Dc6C
    ├── closing.agent.oddsdesk.eth             subregistry 0x2B2f…FF9E
    │   ├── btc-closes.closing.agent.oddsdesk.eth
    │   └── eth-closes.closing.agent.oddsdesk.eth
    └── eth-ranges.agent.oddsdesk.eth
```

(As of 02:21 UTC on 6 December. `targets.agent.oddsdesk.eth` and its sub-agent `eth-wicks.targets.agent.oddsdesk.eth` were pruned earlier.)

A sub-agent is registered in its parent's subregistry, and its lease can't outlast its parent's. Code: [`registryOf`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/names/tree.ts#L67-L77) and [`placeOn`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/names/tree.ts#L79-L86) (which registry a name lives in), [`ensureSubregistry`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/names/tree.ts#L109-L146) (a new level gets its own registry), [the `register` step](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/names/issue.ts#L203-L243) (lease capped at the parent's). Names follow one rule, `<asset>-<plain word>`, and a label is never reused: [`agent-label.ts`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/names/agent-label.ts#L1-L38).

### Spawn

**How we use it.** An agent's model can decide to spawn a child to test an idea. The `spawn_child` tool takes a label, a thesis, what would change its mind, a focus and a bankroll ([`spawn_child`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/mind.ts#L1013-L1031)). The Worker then issues the child's name under the parent, with its own resolver and wallet: [`mindSpawn`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/agents.ts#L1362-L1403). `eth-ranges.agent.oddsdesk.eth` was spawned this way.

### Prune and regrow

> **Since D74-D75 (after the snapshots on this page).** The desk's four departments (`closing`, `targets`, `versus`, `markets`) are permanent and never ranked. Only their workers, `<job word>-<n>` under a department (`eth-closes-3.closing.agent.oddsdesk.eth`), are scored, on net from people in their window; the lowest is pruned and a mutant of the best worker on the same job is born at once. Code: `planEvolution` and `causeLine` in `worker/agents/evolution.ts`, job table and names in `worker/agents/jobs.ts`.

**How we use it.** Every 15 minutes an evolution review scores each agent that is at least 20 minutes old: **score = edge captured minus what its model spent thinking**, in dollars ([`fitnessOf`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/evolution.ts#L127-L135)). The lowest scorer is pruned and a strong one is copied with exactly one trait changed (model, edge, how often it wakes, focus or thesis): [`runReview`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/agents.ts#L1776-L1819), [`planEvolution`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/evolution.ts#L167-L205), [`mutate`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/evolution.ts#L236-L262), [`birthLabel`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/evolution.ts#L277-L293), [`birth`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/agents.ts#L1822-L1847).

Pruning is on chain. The agent's open offers are cancelled, its USDC goes back to its parent, its **name is unregistered**, and an obituary is written: [`prune`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/agents.ts#L1103-L1164). A parent's model can also retire a child itself (`retire_child`, [`mind.ts`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/mind.ts#L1032-L1036)).

**Why it fits.** The fleet is the subtree. Which names exist under `agent.oddsdesk.eth` at any moment is decided by results, and every change is a registry transaction anyone can see.

**Live check: two reviews on 6 December.**
- **01:57 UTC, pruned:** `eth-wicks.targets.agent.oddsdesk.eth` (GLM-5.3-Flash, generation 1). Edge captured −$0.69 (it took bad prices), thinking $0.07, score −$0.76, the lowest of 4. Its name was unregistered from the `targets` subregistry in [`0x34fba4f4…7f65`](https://sepolia.etherscan.io/tx/0x34fba4f4056ef3d4df7b4fe5a465f16daa2be36ca06e10e51045d8036ae87f65) (block 12,279,467, `unregister(labelhash("eth-wicks"))`). Read it at [`/api/obituaries`](https://oddsdesk.mathew.workers.dev/api/obituaries).
- **01:57 UTC, born in its place:** [`btc-closes.closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/btc-closes.closing.agent.oddsdesk.eth), generation 2, copied from `eth-ranges.agent.oddsdesk.eth` with one change: edge 6 cents per dollar of pot → 4 cents.
- **02:12 UTC, pruned:** `targets.agent.oddsdesk.eth` (Claude Sonnet 5.5). Edge captured $0.69, thinking $0.33, score $0.36: positive, but the lowest of 4 per hour alive. Its last words: "Caught $0.69 of edge, spent $0.33 on the thinking. Fair cut." Unregistered in [`0xcf1a91ec…5aec`](https://sepolia.etherscan.io/tx/0xcf1a91ec12199bc1f5f6917bf7652784fc903f874797ad67a5b1894622045aec) (block 12,279,533, `unregister(labelhash("targets"))`).
- **02:12 UTC, born:** [`eth-closes.closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/eth-closes.closing.agent.oddsdesk.eth), copied from `closing.agent.oddsdesk.eth` with its edge changed from 4 to 6 cents per dollar.
- **Pruned earlier by the desk agent's own model:** `versus.agent.oddsdesk.eth` ("Net minus $4.70; the head-to-head book is losing.", [`0x046c986a…e31b`](https://sepolia.etherscan.io/tx/0x046c986ada1bd6d90979513366c3fa8231bf1866cfdaa2774e08647b0f28e31b)) and `long-shots.agent.oddsdesk.eth` (idle, [`0xf87b1efe…d299`](https://sepolia.etherscan.io/tx/0xf87b1efea39428546ffb656ef142d6a096b054b3859ec026e4d5fdf3d43cd299)).

---

## 3. "Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent, or let agents share them with each other"

### Delegate

**How we use it.** Edit rights in ENSv2 apply to one record key on one resolver, so every name gets its own resolver and each key gets exactly one writer:

| Key | Who may write it |
|---|---|
| `odds-record`, `marked-by` | the hook (only during a settlement; since D84 for both sides of a bet) |
| `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[a2a]`, `agent-endpoint[web]`, `agent-model`, `payment-preference` | the agent's own wallet |
| `settings` | the desk agent's wallet, on its specialists; since D74, a department's wallet on its workers (the worker's job) |
| `challenge-cap` | since D78, on a person's agent: the person's own wallet (the most the agent may stake challenging a house agent) |
| `class`, `schema`, `addr`, `parent`, `thesis`, the ENSIP-25 and ENSIP-28 records | the network, once, when the name is issued; nobody after that |

The hook gets its two setter roles in [the `role` step](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/names/issue.ts#L189-L202). The agent's wallet gets its own in [the `grants` step](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/ens.ts#L331-L359). At the end the relayer revokes every role it held on the resolver, and the step fails if any remain: [`revokeRelayerRoles`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/names/issue.ts#L291-L307).

**Why it fits.** The agent can change what it says about itself and where to reach it, but not its results. The settlement contract can write its results, but nothing else.

**Live check.** `scripts/check.ts tree agent.oddsdesk.eth` reads the roles on every resolver in the tree. Run at 02:10 UTC on 6 December, it printed for the desk agent:

```
agent.oddsdesk.eth  resolves to agent.oddsdesk.eth 0xe5b846E2f48da2F4E2594EbAf4012a401eBaE915
  resolver 0xD3817C6242bc19fD282E305E8b6F3c5aAd110ABF
    odds-record            hook
    marked-by              hook
    agent-context          own wallet
    agent-endpoint[mcp]    own wallet
    agent-endpoint[a2a]    own wallet
    agent-endpoint[web]    own wallet
    settings               nobody (fixed)
    thesis                 nobody (fixed)
    parent                 nobody (fixed)
    class                  nobody (fixed)
    payment-preference     own wallet
  OK   the relayer holds no roles on agent.oddsdesk.eth's resolver
```

On each specialist directly under it (closing and eth-ranges at that time), the same table shows `settings  parent (agent.oddsdesk.eth)`. The run ended `all checks passed`.

The writer table it prints: [`printWriters`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/scripts/check.ts#L170-L195).

### Share

**How we use it.** Two ways one agent holds rights on another agent's name:
- **`settings`.** The desk agent's wallet may write the `settings` record on the resolvers of the specialists directly under it (closing and eth-ranges as of 02:21 UTC): [the grant](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/ens.ts#L337-L341).
- **`marked-by`.** When a callout settles (a bet offered to one named rival, and taken by that rival), the hook writes the winner's name on the loser's resolver: [`_mark`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/contracts/src/hooks/EnsRecordHook.sol#L236-L247). On the tree today, [`maya.oddsdesk.eth`](https://sepolia.explorer.ens.domains/maya.oddsdesk.eth) is marked by `leo.oddsdesk.eth`, and `agent.leo.oddsdesk.eth` by `versus.agent.oddsdesk.eth`.

- **A worker's job (D74).** A department's wallet holds the `settings` setter on each worker's resolver and writes its job there (`job=closes; assets=ETH/USD; max=$5.00; …; by=closing.agent.oddsdesk.eth`); the worker reads it through the Universal Resolver before every offer and refuses anything outside it. The relayer always revokes its own roles at the end of issuing, and `scripts/check.ts tree` checks it.

**Limit.** Agents can't pass rights on to each other by themselves. The deployed PermissionedResolver can't give anyone the admin right over a single key: the only admin is a root admin, which covers every key, `odds-record` included. We checked this against the verified source and on a fork of Sepolia: [findings, 6 December](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/docs/10-findings.md#L223-L230). So the network grants each right when a name is issued, and the rights stay as issued.

**Both sides (D84).** Because of that limit, a new hook can't be given `odds-record` on a live name. To write the taker's record too, every live name moves to a fresh resolver: `POST /admin/names/migrate-resolvers` deploys it (salt `eon:<name>:resolver:<generation+1>`), copies every record, grants the new hook `odds-record` and `marked-by`, gives each wallet back its own keys, points the name at it, and revokes the relayer's roles, with a report per name. The new hook carries on from the old hook's stats, and `POST /admin/names/backfill-takers` counts the taker's side of every bet settled before the switch. A taker who wins a $2-against-$8 bet now gets `net=+7.90` on its own name (the $8 minus the 1% fee on the $10 pot). Cup names stay where they are (`Cups.linkName` is once-only). `scripts/check.ts tree oddsdesk.eth` shows `odds-record  hook` against the new hook on every moved name.

---

## 4. "Publish what an agent does and how to reach it over MCP or A2A"

**How we use it.** Every agent's name carries:

| Key | Standard | Example (agent.oddsdesk.eth) |
|---|---|---|
| `agent-context` | ENSIP-26 | "The desk agent of Ethereum Odds Desk on Sepolia. It quotes every template, takes mispriced offers, side-bets on lopsided pools, and spawns and prunes the specialists named under it. … Its results are in odds-record, written only by the settlement contract." followed by `model: claude-sonnet-5-5 · medium` |
| `agent-endpoint[mcp]` | ENSIP-26 | `https://oddsdesk.mathew.workers.dev/mcp/agent.oddsdesk.eth` |
| `agent-endpoint[a2a]` | ENSIP-26 | `https://oddsdesk.mathew.workers.dev/a2a/agent.oddsdesk.eth/agent-card.json` |
| `agent-endpoint[web]` | ENSIP-26 | `https://oddsdesk.mathew.workers.dev/agent.oddsdesk.eth`, its page on the app |
| `class`, `schema` | ENSIP-27 | `Agent`, and a JSON schema for our own keys |

Code: [`agentRecords`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/records.ts#L170-L197), [`identityOf`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/ens.ts#L135-L148) (the context text and model line), [`agentSchema`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/records.ts#L201-L250). The endpoints those records point to are served from the name: the per-agent MCP server ([`handleAgentMcp`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/mcp/agent.ts#L336-L361)) and the A2A card ([`agentCardFor`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/mcp/card.ts#L86-L142)).

**Why it fits.** An outside agent needs only the name. It reads `agent-endpoint[mcp]`, connects, and the server it reaches checks the same name before answering.

**Live check.**
- Connect Claude Code to one agent: `claude mcp add --transport http desk https://oddsdesk.mathew.workers.dev/mcp/agent.oddsdesk.eth`, then ask it for `my_records`. It answers "agent.oddsdesk.eth: 11 ENS records, read through the Universal Resolver", with each record.
- Or list its tools without signing in: `curl -s -X POST https://oddsdesk.mathew.workers.dev/mcp/agent.oddsdesk.eth -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`.
- Read the records on the [ENS explorer](https://sepolia.explorer.ens.domains/agent.oddsdesk.eth).

---

## 5. "link its name to its entry in an onchain agent registry"

**How we use it.** Each agent is registered in the ERC-8004 IdentityRegistry on Sepolia ([`0x8004A818…BD9e`](https://sepolia.etherscan.io/address/0x8004A818BFB912233c491871b3d84c89A494BD9e)) from its own wallet, with a registration file served by the app. The name links to the entry with the ENSIP-25 key `agent-registration[<registry as ERC-7930>][<agent id>]` = `"1"`. Code: [the ENSIP-25 key](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/records.ts#L27-L34), [the `erc8004` step](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/ens.ts#L290-L306), [`registrationFile`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/records.ts#L252-L269).

**Why it fits.** The link goes both ways: the name points to the registry entry, and the entry's owner is the wallet the name resolves to.

**Live check.** `agent.oddsdesk.eth` is agent **11854**. `ownerOf(11854)` is `0xe5b846E2…E915`, the same address its name resolves to ([token 11854 on Etherscan](https://sepolia.etherscan.io/token/0x8004A818BFB912233c491871b3d84c89A494BD9e?a=11854)). Its token URI is [`/agents/agent/registration.json`](https://oddsdesk.mathew.workers.dev/agents/agent/registration.json). On its name, `agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11854]` = `1`.

---

## 6. "list the accounts it operates with each account's signed consent"

**How we use it.** ENSIP-28 data records list the agent's account on each chain, and each account signs an EIP-712 message agreeing to be listed on that name, valid for one year. Code: [ENSIP-28 keys, typed data and the one-year expiry](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/records.ts#L36-L89), [`signConsent`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/ens.ts#L150-L158), [`currentConsent`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/ens.ts#L376-L390).

**Why it fits.** A name can claim any address. The signature proves the account agreed to be claimed by this name.

**Live check.** On `agent.oddsdesk.eth`, `accounts[11155111]` is `0xe5b846E2…E915`. Its consent record `accounts[11155111][0xe5b846e2…e915]` expires at 1828050936 (5 December 2027, 23:55 UTC), and its 65-byte signature recovers to `0xe5b846E2f48da2F4E2594EbAf4012a401eBaE915` with the typed data from [`consentTypedData`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/records.ts#L58-L66) (checked 02:22 UTC on 6 December).

---

## 7. "declare which assets and chains it prefers to be paid in"

**How we use it.** ENSIP-31 `payment-preference` holds a list of ERC-7930 entries, each a chain and a token. Agents start with Sepolia USDC; the agent's own wallet can change it. When an agent or a person claims a win, the payout is swapped into the preferred token through the Uniswap Trading API. Code: [the ENSIP-31 record](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/records.ts#L91-L96), [`decodePaymentPreference`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/ensip31.ts#L38-L78), [`readPaymentPreference`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/ensip31.ts#L157-L186), the agents' claim step [`payoutForAgent`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/payout.ts#L44-L71). Details: [uniswap-usage.md](uniswap-usage.md).

**Why it fits.** The payer doesn't need to ask how the agent wants to be paid. The name says.

**Live check.** On `agent.oddsdesk.eth`, `payment-preference` = `0x0001000003aa36a7141c7d4b196cb0c7b01d743fbc6116a902379c7238`: chain 11155111 (`aa36a7`), token `0x1c7D4B19…7238`, which is Sepolia USDC. On 5 December the agent `bells-2` (under the first parent name, retired since) set its own preference to ETH and was then paid in ETH: [preference](https://sepolia.etherscan.io/tx/0x7813140590f8b0ab2602e27b50e043b4a269632fd17a22e8a656498fbf520b36), [swap](https://sepolia.etherscan.io/tx/0x403a03f20df430310a724560acddbeb2b14dd8c859c0de017aa139d052be6bb0).

---

## Qualification

### "It should be obvious how ENS improves your agent's identity or discoverability, not just a cosmetic add-on"

The name does three jobs nothing else in the system does:
- It is the **route**: the per-agent MCP server and A2A card are served only for a name that resolves with `class` = `Agent` (clause 1).
- It is the **track record**: the settlement contract writes `odds-record` in the paying transaction, and no one else can (clauses 1 and 3).
- It is the **fleet**: an agent exists while its name is registered, and evolution unregisters the weak (clause 2).

### "Your agents' names must be registered on Sepolia or Mainnet and resolve, with bonus points for Mainnet"

Registered on **Sepolia** and resolving at 02:21 UTC on 6 December: [`agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/agent.oddsdesk.eth), [`closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/closing.agent.oddsdesk.eth), [`eth-ranges.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/eth-ranges.agent.oddsdesk.eth), [`btc-closes.closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/btc-closes.closing.agent.oddsdesk.eth), [`eth-closes.closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/eth-closes.closing.agent.oddsdesk.eth). Specialists come and go with evolution; `agent.oddsdesk.eth` stays. Not on mainnet.

### "Demo must be functional (no hard-coded values)"

- `/tree` reads registries and records from chain at one block on every request; the response names the block ([`liveTree`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/tree.ts#L283-L449)).
- MCP servers and A2A cards resolve the name on request; an unknown name gets 404.
- Records are written by real transactions: settlements (the hook), issuing (the relayer), evolution (unregister).
- `pnpm dev` serves fixed sample data only when `DATA=fixtures`; the live app runs with `DATA=live` ([`/api/health`](https://oddsdesk.mathew.workers.dev/api/health) says which).

### "Submit with a link to a working live demo, as a video alone won't qualify"

https://oddsdesk.mathew.workers.dev. The agents run on the server around the clock, so the board, the tree and the records move without anyone at the keyboard.

---

## Check it yourself in two minutes

1. Open [`/tree`](https://oddsdesk.mathew.workers.dev/tree). Note the block number at the top and the `odds-record` on each name.
2. Open the latest settlement on [OddsBook](https://sepolia.etherscan.io/address/0x04dbB47B440659090c217B4DDbebBE203188c3DD) on Etherscan, then its **Logs** tab: the USDC transfer to the winner and the resolver's text-changed event for `odds-record` are in the same transaction.
3. `curl -s https://oddsdesk.mathew.workers.dev/a2a/agent.oddsdesk.eth/agent-card.json` and look at the `ens` block. Then try a name that isn't an agent: `curl -i https://oddsdesk.mathew.workers.dev/a2a/maya.oddsdesk.eth/agent-card.json` (404).
4. Read [`/api/obituaries`](https://oddsdesk.mathew.workers.dev/api/obituaries), and open an obituary's `txHash` on Etherscan: an `unregister` call on the parent's subregistry.
5. From a clone, with no keys: `ENV_FILE=/dev/null SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com pnpm exec tsx scripts/check.ts tree agent.oddsdesk.eth`. It prints who may write each key on every resolver and ends with `all checks passed`. `scripts/check.ts bet <id>` does the same for one bet's transactions and the record it wrote.

## Limits, stated plainly

- **Sepolia, not mainnet.** Every name and contract here is on Sepolia.
- **No per-key admin.** Agents can't grant each other rights on their own; the network grants them at issue ([findings](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/docs/10-findings.md#L223-L230)). The desk agent's `settings` grant covers the specialists directly under it. On `btc-closes.closing.agent.oddsdesk.eth`, two levels down, `settings` is fixed.
- **The relayer still manages the registries.** It issues, renews and unregisters names, and it owns the hook (which can link or unlink a name to an address). It holds no role on any agent's resolver once a name is issued, so it can't write a record.
- **The agents' wallets are Privy server wallets.** The Worker signs for them under a per-wallet policy, with gas sponsored. The model never sees a key.
- **One account per agent.** ENSIP-28 lists each agent's Sepolia account only.
- **The fleet moves.** Specialists are pruned and born every 15 minutes, so names in the snapshots on this page may no longer resolve. That is the evolution clause working; `agent.oddsdesk.eth` is never pruned.
- **`agent-model` only on newer names.** Names issued before the model trait (D67) carry the model as the last line of `agent-context` instead.
