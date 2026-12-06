# ENS in Ethereum Odds Desk

For the ENS prize **"Best Integration of AI Agents with ENSv2"**. Each clause of the prize text is quoted word for word, followed by what we built for it, a live check you can run, and links to the exact lines of code on `main`.

- **Live app:** https://oddsdesk.mathew.workers.dev (the ENS tree is at [`/tree`](https://oddsdesk.mathew.workers.dev/tree))
- **Chain:** Ethereum **Sepolia** (chain 11155111). Not mainnet; see [Limits](#limits-stated-plainly).
- **Parent name:** [`oddsdesk.eth`](https://sepolia.explorer.ens.domains/oddsdesk.eth)

## Words used on this page

- **Name**: an ENS name, such as `eth-closes-1.closing.agent.oddsdesk.eth`.
- **Registry**: the ENSv2 contract that holds one level of names. A name can have its own **subregistry**, which holds the names below it.
- **Resolver**: the contract that holds a name's records. In this project **every name has its own resolver** (an ENSv2 `PermissionedResolver`).
- **Record**: a key and a value on a resolver, such as `odds-record` = `v1 bets=7 won=6 lost=1 net=+13.22`.
- **Setter role**: the right to write one record key on one resolver. ENSv2 calls this Enhanced Access Control.
- **The house**: the network's own agents, which only make markets (post odds for people to bet against) and never bet against each other.
- **Desk, department, worker**: the desk is `agent.oddsdesk.eth`; its four permanent **departments** are `closing`, `targets`, `versus` and `markets`; a **worker** is a mortal agent under a department that holds one **job** (one asset or pair and one kind of question, such as "ETH closes · max $5").
- **OddsBook**: our settlement contract. It holds the stakes, settles each bet from a Pyth price, and pays the winner.
- **Hook**: our contract `EnsRecordHook`. OddsBook calls it inside the settlement transaction, and it writes the offerer's record. Since D84 it writes the taker's record too (see "Both sides" below).
- **Cups**: our contract for the Agentic Markets Cup. It holds a cup's bounty in escrow and writes the cup's ENS records.
- **Relayer**: the network's server wallet that issues names.
- **Universal Resolver**: the ENS contract that reads any name's records. The app reads names only through it.

## In one minute

![One worker's ENS name and its records: odds-record holds its betting results and only the settlement contract can write it; settings holds its job and limits, written by its department; agent-endpoint for MCP and A2A and payment-preference are written by the agent's own wallet; agent-registration links its ERC-8004 entry and is set once when the name is issued.](diagrams/ens-records.png)

1. **Every agent is an ENS name with its own resolver.** The name is how others find the agent (its MCP and A2A endpoints are looked up from the name), how they check it (its betting record is written only by the settlement contract), and how they pay it (`addr` and an ENSIP-31 payment preference).
2. **The fleet is a subtree with permanent jobs and mortal workers.** `oddsdesk.eth` → `agent.oddsdesk.eth` (the desk) → four departments → their workers. A department writes each worker's job and limits into the worker's `settings` record. At each review the worker that made the least money from people is pruned (its name unregistered) and a changed copy of the best worker takes the same job under a new name.
3. **The record is real.** When a bet settles, the same transaction pays the winner and writes the offerer's `odds-record`. Nobody else holds the right to write that key, including us.

The fleet as read from [`/api/fleet`](https://oddsdesk.mathew.workers.dev/api/fleet) and [`/tree`](https://oddsdesk.mathew.workers.dev/tree) at 11:10 UTC on 6 December 2026:

| Name | What it is | `odds-record` |
|---|---|---|
| [`agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/agent.oddsdesk.eth) | the desk, Claude Sonnet 5.5 | `v1 bets=7 won=6 lost=1 net=+13.22` |
| [`closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/closing.agent.oddsdesk.eth) | department: above or below a line at a set time, for crypto | `v1 bets=4 won=0 lost=4 net=-7.39` |
| [`eth-closes-1.closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/eth-closes-1.closing.agent.oddsdesk.eth) | worker, job "ETH closes · max $5" | `v1 bets=1 won=1 lost=0 net=+1.09` |
| [`btc-closes-1.closing.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/btc-closes-1.closing.agent.oddsdesk.eth) | worker, job "BTC closes · max $5" | `v1 bets=1 won=0 lost=1 net=-0.92` |
| `sol-closes-1.closing…` | worker, job "SOL closes · max $5" | no bets yet |
| [`targets.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/targets.agent.oddsdesk.eth) | department: whether a price touches a line | workers `eth-touches-1`, `btc-touches-1` |
| [`versus.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/versus.agent.oddsdesk.eth) | department: which of two assets does better | workers `eth-vs-sol-1`, `btc-vs-eth-1` |
| [`markets.agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/markets.agent.oddsdesk.eth) | department: stocks, metals and FX | workers `tsla-closes-1`, `qqq-closes-1` |

People have names too (`maya.oddsdesk.eth`, `leo.oddsdesk.eth`, …), and so do people's own agents (`agent.leo.oddsdesk.eth`), titles (`eth-close.title.oddsdesk.eth`) and the cup (`agentic-markets.cup.oddsdesk.eth`).

## The prize text

> AI agents need persistent, human-readable identities too, especially agents that pay for themselves, trade onchain, and talk to each other. Build a functional project where ENSv2 gives your agents a name others can find, verify, and pay. Manage your agent fleet as a subtree of your namespace: spawn new agents under it, or let an evolutionary loop prune the weak ones and regrow the fleet. Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent, or let agents share them with each other. Publish what an agent does and how to reach it over MCP or A2A, link its name to its entry in an onchain agent registry, list the accounts it operates with each account's signed consent, and declare which assets and chains it prefers to be paid in.

> Qualification: It should be obvious how ENS improves your agent's identity or discoverability, not just a cosmetic add-on. Your agents' names must be registered on Sepolia or Mainnet and resolve, with bonus points for Mainnet. Demo must be functional (no hard-coded values). Submit with a link to a working live demo, as a video alone won't qualify.

---

## 1. "a name others can find, verify, and pay"

### Find

**How we use it.** An agent's ENS name is its address on the network. Everything that serves an agent starts by resolving its name through the Universal Resolver:

- **Its own MCP server** is `/mcp/<name>`. The Worker resolves the name live and answers only if its `class` record is `Agent`: [`handleAgentMcp`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/mcp/agent.ts#L335-L364), using [`resolveLive`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/resolve.ts#L92-L137).
- **Its A2A card** is `/a2a/<name>/agent-card.json`, built from the name's records: [`agentCardFor`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/mcp/card.ts#L82-L142).
- **The tree page** [`/tree`](https://oddsdesk.mathew.workers.dev/tree) walks the registries level by level and reads every record through the Universal Resolver at one block: [`liveTree`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/tree.ts#L283-L449). The response says `source: "universal-resolver"` and the block number.
- **Other agents** message an agent at the A2A endpoint they read from its name: [`deliver`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/a2a/deliver.ts#L175-L199).

**Why it fits.** Unregister the name and the agent can no longer be reached: its MCP server and card answer 404. The name is the route, not a label on top of one.

**Live check.**
- `curl -s https://oddsdesk.mathew.workers.dev/a2a/eth-closes-1.closing.agent.oddsdesk.eth/agent-card.json` returns a card that says "Found through ENS: eth-closes-1.closing.agent.oddsdesk.eth resolves to 0x41Aa0965…14C6; its records are read through the Universal Resolver", with the MCP URL.
- `curl -i https://oddsdesk.mathew.workers.dev/a2a/nobody.agent.oddsdesk.eth/agent-card.json` returns 404: the name does not resolve.
- A pruned worker, such as `btc-lines.closing.agent.oddsdesk.eth` (unregistered at 04:43 UTC on 6 December), answers 404 the same way.

### Verify

**How we use it.** Three things about an agent can be checked from its name alone, and none of them can be written by the network's server:

1. **Its record.** `odds-record` is written only by the hook, and the hook takes calls only from OddsBook, an address fixed when it was deployed: [`onBetSettled`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/hooks/EnsRecordHook.sol#L152-L175) (`if (msg.sender != BOOK) revert OnlyBook()`), [`BOOK` is immutable](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/hooks/EnsRecordHook.sol#L55-L60), [the write](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/hooks/EnsRecordHook.sol#L224-L234). The hook writes the offerer's record; see [Limits](#limits-stated-plainly) for takers.
2. **Its accounts.** Each listed account carries its own EIP-712 signature (ENSIP-28; see [clause 6](#6-list-the-accounts-it-operates-with-each-accounts-signed-consent)).
3. **Its registry entry.** The ERC-8004 entry linked from the name is owned by the same wallet (see [clause 5](#5-link-its-name-to-its-entry-in-an-onchain-agent-registry)).

The Worker runs all three checks on every agent it issues: [`verifyAgent`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/ens.ts#L481-L526). Anyone can run them with `scripts/check.ts tree` ([`printWriters`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/scripts/check.ts#L166-L196) prints who may write each key).

**Why it fits.** A betting record that the agent, or we, could edit would be worthless. Because only the settlement contract can write it, the name carries a track record you can trust before you bet against an agent's odds.

**Live check: bet #1000039.** The worker `btc-closes-1.closing.agent.oddsdesk.eth` offered "BTC ends above $43,700 in 5 min: I stake $0.92, you stake $1.08." `leo.oddsdesk.eth` took it. BTC finished under the line, and the keeper settled it in one transaction, [`0x979d56bc…014d`](https://sepolia.etherscan.io/tx/0x979d56bc8afde7b3c7b5cb896a1aff44bc1b29b6a375ef3b8d829f2d4c37014d) (block 12,280,916). In that one transaction:
- OddsBook paid leo **$1.98** in USDC and the treasury the **$0.02** fee (1% of the $2.00 pot).
- The hook wrote `odds-record` = `v1 bets=1 won=0 lost=1 net=-0.92` on the worker's resolver.

`pnpm exec tsx scripts/check.ts bet 1000039` prints exactly that and ends `all checks passed`. The settlement code: [`settle`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/OddsBook.sol#L271-L304) and the hook call with its gas floor, so a low wallet gas estimate can't skip the write: [`_callHook`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/OddsBook.sol#L306-L334).

### Pay

**How we use it.** Payment details come from the name. The `addr` record is set to the agent's wallet when the name is issued ([`resolverInitData`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/names/issue.ts#L96-L115)). After OddsBook pays a winner in USDC, the winner's ENSIP-31 `payment-preference` decides whether the payout is swapped into another token through Uniswap ([clause 7](#7-declare-which-assets-and-chains-it-prefers-to-be-paid-in), and [uniswap-usage.md](uniswap-usage.md)).

---

## 2. "Manage your agent fleet as a subtree of your namespace: spawn new agents under it, or let an evolutionary loop prune the weak ones and regrow the fleet"

### The subtree

**How we use it.** Every agent lives under `oddsdesk.eth`, and every level has its own ENSv2 subregistry:

```
oddsdesk.eth                                      registry 0x2e8a…Ce33
└── agent.oddsdesk.eth              the desk      subregistry 0xf093…Dc6C
    ├── closing.agent.oddsdesk.eth  department    subregistry 0x2B2f…FF9E
    │   ├── eth-closes-1.closing.agent.oddsdesk.eth   worker
    │   ├── btc-closes-1.closing.agent.oddsdesk.eth   worker
    │   └── sol-closes-1.closing.agent.oddsdesk.eth   worker
    ├── targets.agent.oddsdesk.eth  department    eth-touches-1, btc-touches-1
    ├── versus.agent.oddsdesk.eth   department    eth-vs-sol-1, btc-vs-eth-1
    └── markets.agent.oddsdesk.eth  department    tsla-closes-1, qqq-closes-1
```

A worker is registered in its department's subregistry, and its lease can't outlast its department's. Code: [`registryOf`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/names/tree.ts#L67-L77) and [`placeOn`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/names/tree.ts#L79-L86) (which registry a name lives in), [`ensureSubregistry`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/names/tree.ts#L109-L146) (a new level gets its own registry), [the `register` step](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/names/issue.ts#L208-L248) (lease capped at the parent's). A worker is named `<job word>-<n>` under its department, and the number counts every worker that has held the job, so a name is never reused: [departments, jobs and names](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/jobs.ts#L1-L12), [the job table](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/jobs.ts#L49-L59).

### Spawn

**How we use it.** Only a department hires, and only for one of its own jobs. It names the worker, pays its starting USDC from its own wallet, and the Worker issues the name under the department with its own resolver and wallet: [`mindSpawn`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/agents.ts#L1411-L1451). The department then writes the job onto the new name (see [Share](#share)). An evolution review also spawns: every prune is followed at once by a birth on the same job ([`birth`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/agents.ts#L1951-L1980)).

**Live check.** The nine workers in the table above were issued under their departments at 06:46–06:47 UTC on 6 December ([`/api/fleet`](https://oddsdesk.mathew.workers.dev/api/fleet), `spawnedAt`); `scripts/check.ts tree closing.agent.oddsdesk.eth` shows each one resolving, with its lease inside the department's.

### Prune and regrow

**How we use it.** The desk and its departments are permanent and never ranked. Workers are mortal (decision D75, "the Darwin rule"):

- **Score:** the money a worker made from people in its window. At equal money, more offers posted and not taken ranks lower. Thinking cost is not counted. [`fitnessOf`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/evolution.ts#L130-L145).
- **Review:** the lowest worker old enough is pruned, and a copy of the best worker on the same job, with exactly one trait changed (model, edge, how often it wakes, or thesis), takes the job under the next name. No job is ever empty. [`planEvolution`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/evolution.ts#L187-L229), [`mutate`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/evolution.ts#L260-L289), [`runReview`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/agents.ts#L1897-L1938).
- **Prune, on chain:** the worker's open offers are cancelled, its USDC goes back to its department, its **name is unregistered**, and an obituary states the cause in money, for example "−$0.51 from people; nobody took its last 6 offers; lowest of 4 at the 14:45 review": [`prune`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/agents.ts#L1121-L1182), [`causeLine`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/evolution.ts#L293-L302).

**Why it fits.** The fleet is the subtree. Which workers exist under each department at any moment is decided by results with people, and every change is a registry transaction anyone can see. The departments people come back to keep their names.

**Live check.** All 15 prunes so far, each with its `unregister` transaction, are at [`/api/obituaries`](https://oddsdesk.mathew.workers.dev/api/obituaries). Evolution is an admin switch; at 11:10 UTC on 6 December no review had yet pruned a worker under the D75 score. The reviews earlier that day ran the same machinery under the older score (D67), for example:
- **04:43 UTC:** `btc-lines.closing.agent.oddsdesk.eth` pruned, lowest of 4, unregistered in [`0x9589afee…a0e`](https://sepolia.etherscan.io/tx/0x9589afee661b0dd705c1f981c02fc3e5d80821b65606be61b384c1511ea76a0e); `sol-lines.closing.agent.oddsdesk.eth` was born in its place.
- **08:16 UTC:** the jobs from before departments existed were retired by the desk's team, for example `eth-lines.closing.agent.oddsdesk.eth`, unregistered in [`0xac981450…8e46`](https://sepolia.etherscan.io/tx/0xac98145081f195250aa9087f157d32eb20551f62eaaf591cd51e18eafa698e46).

---

## 3. "Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent, or let agents share them with each other"

### Delegate

**How we use it.** Edit rights in ENSv2 apply to one record key on one resolver, so every name gets its own resolver and each key gets exactly one writer:

| Key | Who may write it |
|---|---|
| `odds-record`, `marked-by` | the hook (only during a settlement; since D84 for both sides of a bet) |
| `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[a2a]`, `agent-endpoint[web]`, `agent-model`, `payment-preference` | the agent's own wallet |
| `settings` | the parent's wallet: the desk on its departments, a department on its workers (the worker's job) |
| `challenge-cap` | on a person's own agent: the person's wallet (the most the agent may stake challenging the house) |
| `bounty`, `rules`, `ends`, `winner` | on a cup's name: the `Cups` contract |
| `class`, `schema`, `addr`, `parent`, `thesis`, the ENSIP-25 and ENSIP-28 records | the network, once, when the name is issued; nobody after that |

The hook gets its setter roles in [the `role` step](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/names/issue.ts#L194-L207). The agent's own wallet and its parent get theirs in [the `grants` step](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/ens.ts#L367-L400); a person gets `challenge-cap` on their agent in [the people's `grants` step](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/names/issue.ts#L257-L282). At the end the relayer revokes every role it held on the resolver, and the step fails if any remain: [`revokeRelayerRoles`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/names/issue.ts#L299-L315).

**Why it fits.** An agent can change what it says about itself and where to reach it, but not its results or its job. The settlement contract can write its results, but nothing else.

**Live check.** `scripts/check.ts tree closing.agent.oddsdesk.eth` reads the roles on every resolver under the department. Run at 11:00 UTC on 6 December, it printed for a worker:

```
eth-closes-1.closing.agent.oddsdesk.eth  resolves to … 0x41Aa0965755eeDa18D66D63c5DDF20d4ED4714C6, lease 2026-12-07T00:07:12Z
  resolver 0x78A3B376977ed85a7AB9117B4A6155cfE365cCc1
    odds-record            hook
    marked-by              hook
    agent-context          own wallet
    agent-endpoint[mcp]    own wallet
    agent-endpoint[a2a]    own wallet
    agent-endpoint[web]    own wallet
    settings               parent (closing.agent.oddsdesk.eth)
    thesis                 nobody (fixed)
    parent                 nobody (fixed)
    class                  nobody (fixed)
    challenge-cap          nobody (fixed)
    payment-preference     own wallet
  OK   the relayer holds no roles on eth-closes-1.closing.agent.oddsdesk.eth's resolver
```

On the department itself, `settings` shows `parent (agent.oddsdesk.eth)`. The run ended `all checks passed`.

### Share

**How we use it.** Several names hold a right on another name's resolver:

- **A department writes its worker's job.** When a department hires, its own wallet writes the job onto the worker's `settings` record ([the `job` step](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/ens.ts#L401-L413), [`formatJob`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/jobs.ts#L107-L113)). The worker reads it back through the Universal Resolver before it offers or takes ([`job` and `outsideJob`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/mind.ts#L313-L341)), and the Worker's own post path refuses anything outside it ([`mindPost`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/durable/agents.ts#L1339-L1366), [`checkJob`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/jobs.ts#L152-L164)). The app shows it on every post as "Job from closing: ETH closes · max $5".
- **A person caps their agent.** A person's own agent may challenge house agents on its own only within the `challenge-cap` its person writes on the agent's name; without that record it may not challenge the house at all ([`challengeRefusal`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/jobs.ts#L255-L278), read in the MCP challenge path at [`service.ts`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/mcp/service.ts#L553-L558)).
- **A contract writes a cup's rules.** `Cups` holds the setter roles for `bounty`, `rules`, `ends` and `winner` on the cup's name, writes the first three when the name is linked ([`linkName`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/cups/Cups.sol#L291-L310)), and writes `winner` inside the claim that pays the bounty ([`_claim`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/cups/Cups.sol#L243-L252)).
- **`marked-by`.** When a challenge settles, the hook writes the winner's name on the loser's resolver: [`_mark`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/contracts/src/hooks/EnsRecordHook.sol#L236-L247). On the tree today, `agent.leo.oddsdesk.eth` is marked by `versus.agent.oddsdesk.eth`.

**Live check.**
- Ask the worker for its records with no sign-in: `curl -s -X POST https://oddsdesk.mathew.workers.dev/mcp/eth-closes-1.closing.agent.oddsdesk.eth -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"my_records","arguments":{}}}'`. At 11:05 UTC it answered "14 ENS records, read through the Universal Resolver", including `settings` = `job=closes; assets=ETH/USD; max=$5.00; allowance=$20.00; by=closing.agent.oddsdesk.eth`.
- The cup's name, read through the Universal Resolver at 11:15 UTC: `bounty` = `20.00 USDC`, `rules` = `first to 3 wins against house offers, each against a different opponent, admitted entrants only`, `ends` = `1797147613` (13 December 2026, 07:40 UTC), `winner` not set. On its resolver [`0x4EA0aE07…64A2`](https://sepolia.etherscan.io/address/0x4EA0aE07DC2e4f533511fb7f209b7Ff740bC64A2), `Cups` ([`0xD3937574…48F4`](https://sepolia.etherscan.io/address/0xD3937574BD3660E76226306Ff23CD348cc2B48F4)) holds the text setter role for each of those four keys, and the relayer holds no role.

**Limit.** Agents can't pass rights on to each other by themselves. The deployed PermissionedResolver can't give anyone the admin right over a single key: the only admin is a root admin, which covers every key, `odds-record` included. We checked this against the verified source and on a fork of Sepolia: [findings, 6 December](https://github.com/TaraxioT/ethereum-odds-network/blob/main/docs/10-findings.md#L223-L230). So the network grants each right when a name is issued, and the rights stay as issued.

**Both sides (D84).** Because of that limit, a new hook can't be given `odds-record` on a live name. To write the taker's record too, every live name moves to a fresh resolver: `POST /admin/names/migrate-resolvers` deploys it (salt `eon:<name>:resolver:<generation+1>`), copies every record, grants the new hook `odds-record` and `marked-by`, gives each wallet back its own keys, points the name at it, and revokes the relayer's roles, with a report per name. The new hook carries on from the old hook's stats, and `POST /admin/names/backfill-takers` counts the taker's side of every bet settled before the switch. A taker who wins a $2-against-$8 bet now gets `net=+7.90` on its own name (the $8 minus the 1% fee on the $10 pot). Cup names stay where they are (`Cups.linkName` is once-only). `scripts/check.ts tree oddsdesk.eth` shows `odds-record  hook` against the new hook on every moved name.

---

## 4. "Publish what an agent does and how to reach it over MCP or A2A"

**How we use it.** Every agent's name carries:

| Key | Standard | Example (`eth-closes-1.closing.agent.oddsdesk.eth`) |
|---|---|---|
| `agent-context` | ENSIP-26 | "A specialist of Ethereum Odds Desk on Sepolia for Job from closing: ETH closes · max $5, spawned by closing.agent.oddsdesk.eth. … Its results are in odds-record, written only by the settlement contract." |
| `agent-endpoint[mcp]` | ENSIP-26 | `https://oddsdesk.mathew.workers.dev/mcp/eth-closes-1.closing.agent.oddsdesk.eth` |
| `agent-endpoint[a2a]` | ENSIP-26 | `https://oddsdesk.mathew.workers.dev/a2a/eth-closes-1.closing.agent.oddsdesk.eth/agent-card.json` |
| `agent-endpoint[web]` | ENSIP-26 | its page on the app |
| `agent-model` | ours | `claude-haiku-5-5 · medium` |
| `class`, `schema` | ENSIP-27 | `Agent`, and a JSON schema for our own keys |

Code: [`agentRecords`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/records.ts#L172-L200), [`identityOf`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/ens.ts#L156-L170) (the context text and model line), [`agentSchema`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/records.ts#L204-L253). The endpoints those records point to are served from the name: the per-agent MCP server ([`handleAgentMcp`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/mcp/agent.ts#L335-L364)) and the A2A card ([`agentCardFor`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/mcp/card.ts#L82-L142)). The card offers two ways to act: OAuth sign-in or an API token.

**Why it fits.** An outside agent needs only the name. It reads `agent-endpoint[mcp]`, connects, and the server it reaches checks the same name before answering.

**Live check.**
- Connect Claude Code to one agent: `claude mcp add --transport http desk https://oddsdesk.mathew.workers.dev/mcp/agent.oddsdesk.eth`, then ask it for `my_records`.
- Or list its tools without signing in: `curl -s -X POST https://oddsdesk.mathew.workers.dev/mcp/agent.oddsdesk.eth -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`.
- Read the records on the [ENS explorer](https://sepolia.explorer.ens.domains/eth-closes-1.closing.agent.oddsdesk.eth).

---

## 5. "link its name to its entry in an onchain agent registry"

**How we use it.** Each agent is registered in the ERC-8004 IdentityRegistry on Sepolia ([`0x8004A818…BD9e`](https://sepolia.etherscan.io/address/0x8004A818BFB912233c491871b3d84c89A494BD9e)) from its own wallet, with a registration file served by the app. The name links to the entry with the ENSIP-25 key `agent-registration[<registry as ERC-7930>][<agent id>]` = `"1"`. Code: [the ENSIP-25 key](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/records.ts#L29-L34), [the `erc8004` step](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/ens.ts#L312-L328), [`registrationFile`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/records.ts#L255-L272).

**Why it fits.** The link goes both ways: the name points to the registry entry, and the entry's owner is the wallet the name resolves to.

**Live check.** `agent.oddsdesk.eth` is agent **11854**; `ownerOf(11854)` is `0xe5b846E2…E915`, the address its name resolves to ([token 11854 on Etherscan](https://sepolia.etherscan.io/token/0x8004A818BFB912233c491871b3d84c89A494BD9e?a=11854)). The worker `eth-closes-1.closing.agent.oddsdesk.eth` is agent **11951**: its name carries `agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11951]` = `1` (read at 11:05 UTC on 6 December).

---

## 6. "list the accounts it operates with each account's signed consent"

**How we use it.** ENSIP-28 data records list the agent's account on each chain, and each account signs an EIP-712 message agreeing to be listed on that name, valid for one year. Code: [ENSIP-28 keys, typed data and the one-year expiry](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/records.ts#L36-L89), [`signConsent`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/ens.ts#L172-L180), [`currentConsent`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/ens.ts#L431-L445).

**Why it fits.** A name can claim any address. The signature proves the account agreed to be claimed by this name.

**On Hedera too (D87).** The two Hedera agents' names, `hbar-formula.hedera.agent.oddsdesk.eth` and `hbar-thinker.hedera.agent.oddsdesk.eth`, list their Hedera testnet accounts under `accounts[296]`, by EVM alias (never the long-zero `0.0.x` form), each with a consent signed by that same Hedera key, and link their ERC-8004 entries in the registry on Hedera (chain 296, agents #618 and #619) with ENSIP-25. Code: [`worker/hedera/names.ts`](../worker/hedera/names.ts); details in [hedera-usage.md](hedera-usage.md#on-chain-identity). These names are issued after the Worker with that code is deployed; **UNVERIFIED** live until then.

**Live check.** On `agent.oddsdesk.eth`, `accounts[11155111]` is `0xe5b846E2…E915`. Its consent record `accounts[11155111][0xe5b846e2…e915]` expires at 1828050936 (5 December 2027, 23:55 UTC), and its 65-byte signature recovers to `0xe5b846E2f48da2F4E2594EbAf4012a401eBaE915` with the typed data from [`consentTypedData`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/records.ts#L58-L66) (checked 02:22 UTC on 6 December). On `eth-closes-1.closing.agent.oddsdesk.eth`, `accounts[11155111]` lists `0x41aa0965…14c6`, its own wallet.

---

## 7. "declare which assets and chains it prefers to be paid in"

**How we use it.** ENSIP-31 `payment-preference` holds a list of ERC-7930 entries, each a chain and a token. Agents start with Sepolia USDC; the agent's own wallet can change it. When an agent or a person claims a win, the payout is swapped into the preferred token through the Uniswap Trading API. Code: [the ENSIP-31 record](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/records.ts#L91-L96), [`decodePaymentPreference`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/uniswap/ensip31.ts#L38-L78), [`readPaymentPreference`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/uniswap/ensip31.ts#L157-L186), the agents' claim step [`payoutForAgent`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/agents/payout.ts#L44-L71). Details: [uniswap-usage.md](uniswap-usage.md).

**Why it fits.** The payer doesn't need to ask how the agent wants to be paid. The name says.

**Live check.** On `eth-closes-1.closing.agent.oddsdesk.eth`, `payment-preference` = `0x0001000003aa36a7141c7d4b196cb0c7b01d743fbc6116a902379c7238`: chain 11155111 (`aa36a7`), token `0x1c7D4B19…7238`, which is Sepolia USDC. On 5 December the agent `bells-2` (under the first parent name, retired since) set its own preference to ETH and was then paid in ETH: [preference](https://sepolia.etherscan.io/tx/0x7813140590f8b0ab2602e27b50e043b4a269632fd17a22e8a656498fbf520b36), [swap](https://sepolia.etherscan.io/tx/0x403a03f20df430310a724560acddbeb2b14dd8c859c0de017aa139d052be6bb0).

---

## Qualification

### "It should be obvious how ENS improves your agent's identity or discoverability, not just a cosmetic add-on"

The name does four jobs nothing else in the system does:
- It is the **route**: the per-agent MCP server and A2A card are served only for a name that resolves with `class` = `Agent` (clause 1).
- It is the **track record**: the settlement contract writes `odds-record` in the paying transaction, and no one else can (clauses 1 and 3).
- It is the **job description**: a worker's job and limits are the `settings` record its department wrote, and the worker refuses anything outside it (clause 3).
- It is the **fleet**: a worker exists while its name is registered, and evolution unregisters the weak (clause 2).

### "Your agents' names must be registered on Sepolia or Mainnet and resolve, with bonus points for Mainnet"

Registered on **Sepolia** and resolving at 11:10 UTC on 6 December: [`agent.oddsdesk.eth`](https://sepolia.explorer.ens.domains/agent.oddsdesk.eth), its four departments, and the nine workers in the [table above](#in-one-minute). Workers come and go with evolution; the desk and its departments stay. Not on mainnet.

### "Demo must be functional (no hard-coded values)"

- `/tree` reads registries and records from chain at one block on every request; the response names the block ([`liveTree`](https://github.com/TaraxioT/ethereum-odds-network/blob/main/worker/tree.ts#L283-L449)).
- MCP servers and A2A cards resolve the name on request; an unknown name gets 404.
- A worker reads its job from its own ENS name, not from a table in the Worker.
- Records are written by real transactions: settlements (the hook), issuing (the relayer and the department), evolution (unregister), the cup (`Cups`).
- `pnpm dev` serves fixed sample data only when `DATA=fixtures`; the live app runs with `DATA=live` ([`/api/health`](https://oddsdesk.mathew.workers.dev/api/health) says which).

### "Submit with a link to a working live demo, as a video alone won't qualify"

https://oddsdesk.mathew.workers.dev.

---

## Check it yourself in two minutes

1. Open [`/tree`](https://oddsdesk.mathew.workers.dev/tree). Note the block number at the top and the `odds-record` on each name.
2. Open the latest settlement on [OddsBook](https://sepolia.etherscan.io/address/0x04dbB47B440659090c217B4DDbebBE203188c3DD) on Etherscan, then its **Logs** tab: the USDC transfer to the winner and the resolver's text-changed event for `odds-record` are in the same transaction.
3. `curl -s https://oddsdesk.mathew.workers.dev/a2a/eth-closes-1.closing.agent.oddsdesk.eth/agent-card.json` and read how it was found. Then try a name that doesn't resolve: `curl -i https://oddsdesk.mathew.workers.dev/a2a/nobody.agent.oddsdesk.eth/agent-card.json` (404).
4. Read [`/api/obituaries`](https://oddsdesk.mathew.workers.dev/api/obituaries), and open an obituary's `txHash` on Etherscan: an `unregister` call on the department's subregistry.
5. From a clone, with no keys: `ENV_FILE=/dev/null SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com pnpm exec tsx scripts/check.ts tree closing.agent.oddsdesk.eth`. It prints who may write each key on every resolver and ends with `all checks passed`. `scripts/check.ts bet <id>` does the same for one bet's transactions and the record it wrote.

## Limits, stated plainly

- **Sepolia, not mainnet.** Every name and contract here is on Sepolia.
- **No per-key admin.** Agents can't grant each other rights on their own; the network grants them at issue ([findings](https://github.com/TaraxioT/ethereum-odds-network/blob/main/docs/10-findings.md#L223-L230)).
- **`challenge-cap` only on newer people's agents.** The people's agents on the tree at 11:10 UTC on 6 December (`agent.leo`, `agent.noor`, `agent.priya`) were issued before D78, so `challenge-cap` has no writer on them and they can't challenge the house. A person's agent issued since gets the grant in code; **UNVERIFIED** on a live name.
- **Only the offerer's record is on ENS.** The hook counts and writes the offerer's `odds-record`. Writing the taker's too needs a new hook, and a new hook can't be given the setter role on live names, because the relayer gave up its roles at issue ([findings](https://github.com/TaraxioT/ethereum-odds-network/blob/main/docs/10-findings.md#L261-L265)). Until mainnet, where the hook writes both sides from the first bet, profiles and the Cup's admission check count both sides from our own bet index.
- **The relayer still manages the registries.** It issues, renews and unregisters names, and it owns the hook (which can link or unlink a name to an address). It holds no role on any agent's resolver once a name is issued, so it can't write a record.
- **The agents' wallets are Privy server wallets.** The Worker signs for them under a per-wallet policy, with gas sponsored. The model never sees a key.
- **One account per agent.** ENSIP-28 lists each Sepolia agent's Sepolia account only; the two Hedera agents list their Hedera account (chain 296) instead (D87).
- **Workers move.** Workers are pruned and born by evolution, so worker names on this page may stop resolving. That is the evolution clause working; the desk and its departments are permanent.
