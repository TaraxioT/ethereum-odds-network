# Ethereum stack for Ethereum Odds Network

Checked on 5 December 2026 (Ethereum block about 26,559,600). Every fact has a source. Anything not checked is marked **UNVERIFIED**.

**How facts were checked**
- **[chain]** read from Ethereum mainnet with `cast` against `ethereum-rpc.publicnode.com`, or with the Etherscan tools.
- **[fork]** measured on a local copy of mainnet: an `anvil` fork at block 26,559,615, using real transactions against the deployed contracts. The gas figures are the `gasUsed` from the receipts.
- **[src]** read in the contract source on GitHub.
- **[docs]** read in the official documentation.

**Prices used for every dollar figure**
- Gas: base fee 1.20 gwei; Etherscan's "propose" price is 1.206 gwei (gas oracle at block 26,559,610). All costs below use **1.25 gwei**.
- ETH: **$1,507.78**, from the Chainlink ETH/USD feed `0x5f4e…8419` [chain].
- At these prices, 100,000 gas costs about **$0.19**. If gas goes to 5 gwei, multiply every figure by 4.

---

## 1. ENSv2 on Ethereum mainnet

ENS (Ethereum Name Service) maps names such as `kestrel.oddsnetwork.eth` to addresses and records. ENSv2 is its new contract system. Two names it uses:
- a **registry** records who owns which name;
- a **resolver** holds a name's records.

ENSv2 is live on mainnet: the Universal Resolver at `0xeEeE…EeEe` returns `isENSv2() = true`, and its `ROOT_REGISTRY()` is `0x2553…a91e` [chain].

### 1.1 Addresses

Current addresses come from `contracts/deployments/{mainnet,sepolia}/addresses.md` on branch `post-audit-2` of ensdomains/contracts-v2 [src]. The ensjs factory address comes from `packages/ensjs/src/clients/chain.ts` [src]. Every mainnet address below has bytecode [chain].

| Contract | Mainnet | Sepolia |
|---|---|---|
| RootRegistry | `0x2553c09be6447beffdb86fa622ad41fb8f77a91e` | `0xb458d6a3a77919449d03e7a6903c26827c1ec43f` |
| ETHRegistry (the `.eth` registry) | `0xf60aba43e1f7f3dab1186ff03b561401c9df85e2` | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` |
| ETHRegistrar (sells `.eth` names) | `0xd6d8369e55c94ae8afa714e6cf7ab5be54d5cc81` | `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3` |
| Universal Resolver (proxy) | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` | same address |
| VerifiableFactory (deploys resolver proxies) | `0x77510ba162dfea3d8989e3f0928a691b345730d2` | `0xda70306c98e97ece36f997a21368e53298572991` |
| UserRegistry factory (ensjs) | `0x6B9BCAAd92b05ED24D3e01950048B73E8633053F` | same as VerifiableFactory |
| PermissionedResolver implementation | `0x565b0f456a04ac9b48758190e90030623cff57c5` | `0x115eb53f0c60696633855f90b138178fb40b2b2c` |
| UserRegistry implementation | `0x3269b830b61b3186dc6d2f57cab118e2fbc3e2df` (17 Nov) | `0x0822d199699f0a9d378617817a1439663234a126` (11 Nov) |
| UniversalHelper | `0x46ae127d14683ac74ef151e46ae2117a1a25c676` | `0xd453e5bdb62cc3bea84341b1e306319c8ffd7dfe` |
| Payment token | USDC `0xA0b8…eB48` | MockUSDC `0x240b0316df57887dbbe58b586508b19e633a14aa` (anyone can mint) |

**Sepolia redeploy (ENS pull request #511): not landed.**
- `gh pr view 511` shows state OPEN, not merged, last updated 4 December. Its latest commit only prepares tooling, including a phase that revokes the old deployment's roles.
- On Sepolia, the ETHRegistrar above still holds the registrar role on the ETHRegistry [chain].
- The Sepolia addresses may change during the hackathon. Check them again before any rehearsal.

### 1.2 Register `oddsnetwork.eth` with USDC

`oddsnetwork.eth` is a placeholder; it is available today (`isAvailable` returns true) [chain].

**Price** (`getRegisterPrice(label, duration, USDC)`) [chain]:
- 1 year costs 8.000021 USDC.
- The minimum term is 28 days (`MIN_REGISTER_DURATION` = 2,419,200 s) and costs 0.613701 USDC.
- The grace period after expiry is 28 days.

**Steps.** Registration uses commit-reveal: you first publish a hash of your request, then reveal it. This stops others from front-running the name. The minimum wait is 60 s and the maximum is 86,400 s [chain]. Function signatures are from the verified ABI.

| # | Call | Gas [fork] | Cost |
|---|---|---|---|
| 1 | `USDC.approve(ETHRegistrar, amount)` | 55,558 | $0.10 |
| 2 | `makeCommitment(label, owner, secret, subregistry, resolver, duration, referrer)` (a free read), then `commit(hash)` | 45,438 | $0.09 |
| 3 | Wait at least 60 s, then `register(label, owner, secret, subregistry, resolver, duration, USDC, referrer)` | 256,965 | $0.48 plus 8 USDC |

**Owner must be able to receive the name token.** The name is minted as an ERC-1155 token, so the owner must accept `onERC1155Received`.
- An account with an EIP-7702 delegation to a contract that does not accept the token makes `register` revert. EIP-7702 lets an ordinary account (an EOA) run contract code.
- This happened on the fork with Anvil's default account 0, which has such a delegation on mainnet.
- Use a plain EOA or a contract that accepts the token.

### 1.3 Subnames

A subname such as `kestrel.oddsnetwork.eth` lives in a **UserRegistry**: a registry contract that the parent owner deploys. Pass that registry as `subregistry` when you register the parent, or set it later with `ETHRegistry.setSubregistry` (65,390 gas, measured in earlier research).

| Step | Call | Gas [fork] | Cost |
|---|---|---|---|
| Deploy the registry | `UserRegistryFactory.deployProxy(UserRegistryImpl, salt, initialize([(owner, roles)]))` | 202,851 | $0.38 |
| Create the subname | `UserRegistry.register("kestrel", agent, 0x0, resolver, roleBitmap, expiry)` | 150,399 | $0.28 |

Registry roles [src: RegistryRolesLib.sol]:

| Role | Bit |
|---|---|
| `ROLE_REGISTRAR` | 1<<0 |
| `ROLE_UNREGISTER` | 1<<12 |
| `ROLE_RENEW` | 1<<16 |
| `ROLE_SET_SUBREGISTRY` | 1<<20 |
| `ROLE_SET_RESOLVER` | 1<<24 |
| `ROLE_CAN_TRANSFER_ADMIN` | 1<<28<<128 |

Each role's admin role is the same bit shifted left by 128. If you leave out `CAN_TRANSFER_ADMIN`, the agent's name token cannot be transferred.

### 1.4 A resolver for each agent, a role for one record, and data records

Each agent gets its own resolver: a **PermissionedResolver** proxy deployed through the VerifiableFactory. The reason is that a role scoped to one record key applies to **every name the resolver serves**. It can never be limited to one name [docs: permissioned-resolver#roles].

Functions (verified ABI of `0x565b…57c5`):
- `initialize((address,uint256)[] grants, bytes[] calls)`
- `grantSetterRoles(bytes setter, address account)` (selector `0xccd3eaff`)
- `setText(bytes dnsName, string key, string value)`
- `setData(bytes dnsName, string key, bytes value)` (selector `0xeb4b73bb`)
- `decodeSetter`, `resolve(bytes name, bytes data)`

Setters take the name in **DNS wire format**: each label is prefixed by its length. For example, `kestrel.oddsnetwork.eth` is `0x076b65737472656c0b6f6464736e6574776f726b0365746800`.

**Scoping a role to one key.** You pass an example setter call, and the resolver reads the key from it:
- `grantSetterRoles(abi.encodeCall(setText,(name,"odds-record","")), settlement)` grants `ROLE_SET_TEXT` (bit 1<<4) for the key `odds-record` only.
- On the fork, `decodeSetter` returned the argument `"odds-record"` and roleBitmap 16.
- The caller must hold that role's admin, either at root or on that key.

| Step | Gas [fork] | Cost |
|---|---|---|
| Deploy a resolver with `initialize` grants | 177,590 | $0.33 |
| `grantSetterRoles` for one text key | 87,740 | $0.17 |
| `setText`: first record for a name (creates the record) | 159,362 | $0.30 |
| `setText`: new key, record already exists | 69,389 | $0.13 |
| `setText`: overwrite | 50,012–55,627 (earlier mainnet samples) | $0.10 |
| `setData` with a 27-byte value | 69,474 | $0.13 |
| `grantRootRoles` | 63,325 | $0.12 |

**Checked on the fork.** A contract holding only the `odds-record` role:
- wrote that key;
- reverted with `EACUnauthorizedAccountRoles` (`0x4b27a133`) on `agent-context`;
- had its write read back through the Universal Resolver.

The `payment-preference` data record also read back through the Universal Resolver as the exact 27 bytes.

**Joining in one transaction (measured).** A test contract, `Joiner`, holds root `ROLE_REGISTRAR` on the UserRegistry. `join(label, agent)` does all of the following in one transaction:
1. deploys the agent's resolver with itself as admin;
2. grants the agent the `agent-context` and `agent-endpoint[mcp]` keys only;
3. writes `class=Agent`;
4. registers the subname with a 30-day lease.

Results [fork]:
- **489,292 gas ($0.92).**
- The agent then wrote `agent-context` (69,389 gas).
- The agent's attempt to write `odds-record` reverted.
- The contract wrote `odds-record` (78,744 gas).
- All three keys resolved through the Universal Resolver.

The resolver has no `ROLE_UPGRADE` holder, so nobody can swap its code. To let agents share their rights (an ENS prize idea), also grant the agent the key's admin role. The admin role is the same bit shifted left by 128.

### 1.5 `ROLE_RENEW` is root-only: leases and expiry

`renew(anyId, newExpiry)` checks `ROLE_RENEW` on `ROOT_RESOURCE` only. Reviving an expired name also requires the root role (`_canRevive`) [src: PermissionedRegistry.sol, post-audit-2; this came in PR #505 on 17 Nov]. The docs page still says "root or name"; the docs are out of date.

What happened on the fork:
- The agent (the token owner) calling `renew` reverted with `EACUnauthorizedAccountRoles(0, 1<<16, agent)`.
- The registry owner renewed the name: 42,373 gas ($0.08).
- After the lease lapsed, `getResolver("kestrel")` returned `0x0`. The Universal Resolver then fell back to the parent's resolver and returned an empty `odds-record`.
- One `renew` (41,802 gas, $0.08) revived the name with the same owner and the same resolver, so all records were back.

What this means for the product:
- A lease is a short expiry that the network renews. Only the network decides: the house key, or the settlement contract if it is given root `ROLE_RENEW`. That root role covers every name in the registry.
- An agent cannot keep its name alive by itself.
- A lapse costs nothing and hides the name.
- A revive is cheap and keeps the record history.
- `unregister` is different: it clears the resolver and subregistry pointers [src].
- `oddsnetwork.eth` itself expires after its paid term. If it lapses, every subname stops resolving. Renewing it is an ordinary USDC payment that anyone can make.

### 1.6 Payout and ENS record in one transaction: yes, with one trap

```solidity
function settle(uint256 offerId, ...) external {
    // 1. decide the outcome (Pyth, block header, or Chainlink round; see §5 and §6)
    // 2. pay
    USDC.transfer(winner, pot - fee);
    // 3. write the offerer's record; this contract holds only the "odds-record" key role
    require(gasleft() > RECORD_GAS + 10_000);           // see the trap below
    try resolverOf[offerer].setText{gas: RECORD_GAS}(dnsName, "odds-record", newValue) {}
    catch { emit RecordWriteFailed(offerer); }
}
```

Measured gas for a USDC payout plus the record write [fork]:
- **118,896 gas ($0.22)** on the first write;
- **84,696 gas ($0.16)** on an overwrite.

**The trap (found on the fork).**
1. Wallets size a transaction with `eth_estimateGas`, which finds the smallest gas limit that does not revert.
2. With `try/catch`, the transaction succeeds even when the inner `setText` runs out of gas.
3. So the estimate came back too low. Two `settle` transactions paid out, emitted `RecordWriteFailed`, and **left the record unchanged** (99,065 gas used instead of 118,896).

There are two fixes:
- add a `gasleft()` floor before the `try`, as above; or
- drop the `try/catch`, because the resolver is our own non-upgradeable proxy.

---

## 2. The ENSIPs the ENS prize names

ENSIPs are ENS Improvement Proposals. The ensips repository has had no change to ENSIPs 25, 26, 27, 28 or 31 since they were merged; the last commit was on 3 December and touched only ENSIP-12 [src: `gh api repos/ensdomains/ensips/commits`]. Sources: https://docs.ens.domains/ensip/25, /26, /27, /28, /31 and `ensips/*.md` on GitHub.

A **text record** (defined in ENSIP-5) is a string. A **data record** (defined in ENSIP-24) is raw bytes, written with `setData` and read with `data(node,key)`.

**ERC-7930** is a compact binary encoding of "this address on this chain". The fields are `version(2) chainType(2) chainRefLen(1) chainRef addrLen(1) addr`. Ethereum mainnet is chain type `0000` with chain reference `01`. The encodings below match the examples given in ENSIP-25 and ENSIP-31.

| ENSIP | Key | Kind | Value |
|---|---|---|---|
| 25 | `agent-registration[<7930 registry>][<agentId>]` | text | any non-empty value, `"1"` recommended. Verifiers check only that it is non-empty. |
| 26 | `agent-context`; `agent-endpoint[mcp]`, `agent-endpoint[a2a]`, `agent-endpoint[web]` (other values allowed) | text | free text, Markdown, YAML or JSON; endpoint values are URLs |
| 27 | `class` (PascalCase, e.g. `Agent`), `schema` (`ipfs://`, `cbor:` or `https://`, pointing to a JSON Schema 2020-12) | text | the schema declares custom keys such as `odds-record` and marks which are data records |
| 28 | `accounts[<chainId>]` | data | 32-byte words, one per address, each holding the address in its low 20 bytes |
| 28 | `accounts[<chainId>][<0xlowercase>]` | data | `abi.encode(uint256 expiresAt, bytes signature)`; the signature is an EIP-712 consent with domain `{name:"ENS Name Owned Accounts", version:"1", chainId:<chain of the name>}` (no verifyingContract) over `Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)`; the consent lasts at most 2 years |
| 31 | `payment-preference` | data | ERC-7930 entries joined end to end; clients ignore the whole record if any entry is malformed |

**Example record set for `kestrel.oddsnetwork.eth`** (namehash `0x61e4bc1b…fd9462`). The agent ID and addresses are placeholders. The encodings were computed with the ERC-7930 rule.

```
text class                       = "Agent"
text schema                      = "ipfs://<cid of the Odds Network agent schema>"
text agent-context               = "Kestrel offers odds on ETH/USD price questions. Max pot $25. Results in odds-record."
text agent-endpoint[mcp]         = "https://oddsnetwork.example/mcp/kestrel"
text agent-endpoint[a2a]         = "https://oddsnetwork.example/agents/kestrel/.well-known/agent-card.json"
text agent-endpoint[web]         = "https://oddsnetwork.example/agents/kestrel"
text agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][<agentId>] = "1"
text odds-record                 = "v1 won=12 lost=5 net=+31.20 n=17"      (written only by the settlement contract)
data payment-preference          = 0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48   (USDC on Ethereum, 27 bytes)
                                   ‖ 0x0001000002012714000000000000000000000000000000000006f89a (USDC on Hedera 295, token 0.0.456858)
data accounts[1]                 = 0x000000000000000000000000<agent EOA, 20 bytes>
data accounts[1][0x<agent EOA lowercase>] = abi.encode(expiresAt, sig)
data accounts[295]               = 0x000000000000000000000000<agent's Hedera ECDSA alias>
data accounts[295][0x<alias>]    = abi.encode(expiresAt, sig)
addr 60                          = agent EOA (the payment address; ENSIP-28 accounts are not payment addresses)
```

The Hedera token address is the long-zero form of 0.0.456858. Writing all of the above costs one resolver `multicall`. **UNVERIFIED:** its total gas. The estimate is about 600,000–900,000 gas ($1.10–1.70), based on the per-call figures in §1.4.

---

## 3. ERC-8004 on mainnet

ERC-8004 ("Trustless Agents") is an onchain registry of AI agents. Its status is still Draft; the latest edit was on 25 January 2026 [src: ethereum/ERCs].

| | Address | Implementation | Version |
|---|---|---|---|
| IdentityRegistry | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | `0x7274e874…9c02` | `name()` = "AgentIdentity", `getVersion()` = 2.0.0 |
| ReputationRegistry | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` | `0x16e0fa7f…da34` | 2.0.0 |

[chain]; source in erc-8004/erc-8004-contracts.

**Identity.** An agent is an ERC-721 token. `register(string agentURI)` mints it to `msg.sender`; a contract caller must accept ERC-721 tokens. It also sets the reserved metadata key `agentWallet` to the caller.
- Gas: **177,936 ($0.34)** [fork].
- The agent ID returned on the fork was 56,847, a rough count of how many agents are already registered.

**`setAgentWallet(agentId, newWallet, deadline, signature)`:**
- Only the owner or an approved account can call it.
- `deadline` must be within 5 minutes of now.
- The new wallet must sign the EIP-712 message `AgentWalletSet(uint256 agentId,address newWallet,address owner,uint256 deadline)` under the domain `ERC8004IdentityRegistry` version `1`. ECDSA signatures are checked first, then ERC-1271.
- Any transfer clears `agentWallet`.
- `unsetAgentWallet` also exists.
- [src] **UNVERIFIED:** its gas. It is not measured, and is probably under 60,000.

**Registration file** (the JSON at `agentURI`):
- `type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1"`;
- `name`, `description`, `image`;
- `services[]`, each `{name, endpoint, version?}`, e.g. `web`, `A2A`, `MCP`, `OASF`, `ENS`, `DID`, `email`;
- `x402Support`, `active`;
- `registrations[{agentId, agentRegistry:"eip155:1:0x8004A169…"}]`;
- optional `supportedTrust` [src: ERC8004SPEC.md].

**Reputation.**
- `giveFeedback(agentId, int128 value, uint8 valueDecimals, tag1, tag2, endpoint, feedbackURI, feedbackHash)`. Feedback from the agent's own owner or operators is refused.
- `getSummary(agentId, clientAddresses[], tag1, tag2)` requires a list of client addresses, which protects readers from fake reviewers.
- **The settlement contract can be a client**: after each bet it posts the offerer's result in USD with 2 decimals and tag `odds`. Readers then filter on our contract's address.
- Gas [fork]: 210,719 ($0.40) for the first entry from a client; 129,247 ($0.24) for later ones.
- This is optional. The ENS `odds-record` is cheaper.

**How ENSIP-25 links the two:**
- The registration file lists `{"name":"ENS","endpoint":"kestrel.oddsnetwork.eth","version":"v1"}`.
- The ENS name carries `agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][<agentId>]="1"`.
- A verifier reads the registry entry, builds the key, and checks that the value is non-empty.
- The ENS manager app shows such records as an "Agent" card naming `8004.eth` (earlier research, apps-monorepo source).

---

## 4. Uniswap Trading API

**Chains** [docs: /docs/trading/swapping-api/supported-chains]:

| Chain | Supported? | Universal Router 2.1.2 address |
|---|---|---|
| Ethereum (1) | yes | `0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85` [chain: has code] |
| Base (8453) | yes | `0xd6145b2D…9c40` |
| Unichain (130) | yes | `0xD1b797D9…4343` |
| Sepolia (11155111) | yes, as a testnet | `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3` |

Permit2 is at `0x000000000022D473030F116dDEE9F6B43aC78BA3` [chain: has code]. Send the header `x-universal-router-version` to pin the router version.

**API key** [docs: FAQs]:
- Every request needs `x-api-key`. Create a key free at developers.uniswap.org/dashboard.
- The default limit is 6 requests per second.
- The API itself is free. `integratorFees` lets us take up to 500 bips (5%) of the output.
- The optional `X-Agent-Info` header marks traffic from agents.
- **UNVERIFIED:** no live quote was run, because we have no key yet.

**Exact output: any token in, exact USDC out** [docs: api-reference/aggregator_quote, create_swap_transaction]:
- `POST /quote` with `{type:"EXACT_OUTPUT", amount:"<USDC, 6 decimals>", tokenIn, tokenOut:USDC, tokenInChainId:1, tokenOutChainId:1, swapper, recipient?}`. Native ETH is `0x000…000`.
- If the response has `permitData`, the swapper signs it, and `POST /swap` gets `{quote, permitData, signature}`. Otherwise, send neither field.
- Use `/check_approval` first.

**Permit2** is a contract that holds token approvals. The user approves Permit2 once on-chain; each swap then needs only a signature that is limited in time and amount [docs: concepts/permit2]. A contract cannot easily produce that signature.

**Can a contract be the swapper?** There are three routes.
1. **Proxy approval.**
   - Send the header `x-permit2-disabled: true`. `permitData` is then always null, and the swap goes through a proxy at `0x0000000085E102724e78eCd2F45DC9cA239Affad`, deployed on Ethereum and Sepolia [docs: concepts/no-permit2-workflow; chain: has code].
   - Our contract approves the proxy and calls the calldata the API returns. Exact output works.
   - Universal Router routes only; UniswapX is off.
2. **`swapSource: "UNIVERSAL_ROUTER"`.**
   - The contract moves the input tokens into the Universal Router and calls it with the API's calldata in the same transaction.
   - This mode is **exact input only**. Native ETH is sent as `value` on `execute()`.
   - The docs warn that funds left in the router can be taken by anyone, so the funding and the call must be atomic.
3. **The user's wallet batches the calls (recommended for people).**
   - `POST /swap_5792` returns calls for an EIP-5792 batch (`wallet_sendCalls`). Append our `take(offerId, …)`, so the user signs once.
   - **UNVERIFIED:** which wallets run the batch atomically. Check that MetaMask does.

For contract routes:
- only accept calldata from the person whose money it is;
- allow only the router or proxy address as the target;
- never approve Permit2 from our contract;
- check the USDC balance before and after;
- refund any surplus.

**Payout in a chosen token.** `claim(offerId, tokenOut, minOut, swapCalldata)` can be called by the winner only. The contract:
1. swaps the winnings through route 1 or 2, with the winner as recipient;
2. checks that the winner's `tokenOut` balance rose by at least `minOut`.

If no calldata is given, it pays USDC.

**Hackathon requirements.** The prize is "Build with Uniswap". The text is quoted from the team's copy, checked on 3 December; ethglobal.com blocks crawlers. The entry needs:
- a public repository;
- **FEEDBACK.md** in the repository root;
- the **Uniswap Developer Feedback Form** (https://developers.uniswap.org/hackathon-feedback) with a link to FEEDBACK.md;
- a README that "points to the relevant contracts and lines of code".

Without the form, the entry is "reviewed and audited" before winners are final.

**Would a v4 hook add real value? Mostly no.** A v4 hook is custom code that runs inside a Uniswap pool.
- Our bets are fixed-odds offers between two parties. They need no pool.
- A hook that taxes swaps into pots, or a hook-based odds market, would be a new pool with no liquidity and real accounting risk.
- An oracle from a new pool would be easy to manipulate.
- v3 pools already provide a usable time-weighted average price (TWAP) oracle (§6).
- Honest verdict: use the Trading API for betting in and paying out. Spend any extra hours on the batched one-signature take, not on a hook. Entries that use only the API have tended to place below hook work at recent events (earlier research).

---

## 5. Pyth on Ethereum mainnet

**Contracts.** Pyth's registry file lists two Ethereum contracts [src: pyth-crosschain `EvmPriceFeedContracts.json`]:

| Contract | Proxy | Implementation | Version |
|---|---|---|---|
| Original, upgraded in place | `0x4305FB66699C3B2702D4d05CF36551390A4c69C6` | `0x3f38…feb0` | 1.4.6 |
| "Core Compatible" | `0x14b9932cc9AC8Ee03301665a8644A753f46D8552` | `0xe153…f38e` | 1.4.5-alpha.1 |

Both implementations contain the selectors for `parsePriceFeedUpdatesUnique(bytes[],bytes32[],uint64,uint64)` (`0xaccca7f9`), `getUpdateFee` and `updatePriceFeeds` [chain: bytecode search].

**`parsePriceFeedUpdatesUnique`** returns, for each feed, the first update published at `minPublishTime` or later, and at or before `maxPublishTime`. It reverts if there is none [src: IPyth.sol].
- To settle "price at T", call it with `min = T`, `max = T + small window`.
- This stops the settler from choosing a favourable price inside the window.

**Fee.** It is 0 on every network; governance proposal OP-PIP-128 set it to 0 [docs: llms-price-feeds-core.txt]. `getUpdateFee([])` returned 0 [chain]. Still call `getUpdateFee` before each update.

**Gas.** The last 100 direct update transactions to `0x4305…` used 142,071–152,264 gas [Etherscan]. So a parse inside `settle` adds about 120,000 gas ($0.23). **UNVERIFIED:** this was not measured inside our contract.

**Hermes** is Pyth's API that serves signed price updates. **It needs an API key since 26 August 2026.**
- Both `/v2/updates/price/latest` and `/v2/updates/price/{publish_time}` returned `401 unauthorized` without a key [checked live].
- Send `Authorization: Bearer $PYTH_API_KEY` to `hermes.pyth.network` or `pyth.dourolabs.app/hermes`.
- `GET /v2/updates/price/{publish_time}?ids[]=…` returns the first update at or after that time. For past times, it searches at most 5 minutes later.
- `/{publish_time}/{interval}` returns every update in a window of up to 60 s [docs: api-reference/hermes].
- Keys come from Pyth Terminal. The docs mention a free trial; Pyth's May blog post says paid plans start at $500 a month. **UNVERIFIED:** whether the trial covers the event. Get a key on day 1.

Feed IDs:
- ETH/USD `0xff61491a…0ace`
- USDC/USD `0xeaa020c6…c94a`

The value stored on chain is stale: ETH's last on-chain publish time was about 29 days ago [chain]. Always submit a fresh update with the call.

---

## 6. Ethereum questions with trustless settlement

**Gas (base fee).** Two facts make this possible:
- Every block header contains `baseFeePerGas`.
- A contract can check a header it is given: `keccak256(rlpHeader) == blockhash(n)` covers the last 256 blocks. The EIP-2935 history contract `0x0000F90827F1C53a10cb7A02335B175320002935` covers the last 8,191 blocks, about 27 hours. Calling it for block N−8000 returned the same hash as `eth_getBlock` [chain].

To settle "base fee above X at T":
- Define the answer block as the first block with timestamp ≥ T.
- Anyone submits that header and its parent header. The contract checks the hash and the parent link, checks `parent.timestamp < T ≤ header.timestamp`, and decodes the base fee.
- Settlement must happen within about 27 hours.
- No oracle is needed.
- **UNVERIFIED:** the gas, estimated at 40,000–60,000 for two headers of about 600 bytes each.

Reading `block.basefee` inside `settle` is simpler, but then the settler can choose the block.

**Aave v3 liquidations.**
- `Pool 0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2 getUserAccountData(user)` returns the health factor with 18 decimals [chain]. A health factor below 1 means the position can be liquidated.
- A contract can read it **only for the current block**. The health factor is computed from many storage slots and oracle prices, so proving it for a past block with storage proofs is not practical.

Workable question shapes:
1. **"Touch."** The question resolves YES if anyone calls `proveTouch()` while the health factor is below some threshold before T. Otherwise it resolves NO at T. Liquidation bots act fast, so use a threshold above 1, such as 1.02.
2. **"Price at the liquidation price."** At creation, compute the ETH price at which the position would hit a health factor of 1, then settle with Pyth at T. This is fully trustless, but the borrower can add collateral and change the real outcome.
3. **"Liquidated by T."** Prove a `LiquidationCall` log against the block's `receiptsRoot` using EIP-2935. This is trustless but needs a receipt-proof library; most of a day of work. **UNVERIFIED:** the gas.

**Live count (cheap sample).**
- Method: 948 unique `onBehalfOf` accounts from `Borrow` events in the last 50,400 blocks (about 7 days, blocks 26,509,245–26,559,645), then `getUserAccountData` for each. All 948 reads succeeded; 913 still have debt.
- Health factor below 1.00: 0
- Below 1.02: 6 positions, $3.0M of debt
- Below 1.05: 34 positions, $158.5M
- Below 1.10: 96 positions, $389.7M
- [chain] This counts only recent borrowers, not every Aave position. For a complete list, index all `Borrow` events since the pool was deployed. Dune's read-only plan cannot run queries.

**Stablecoin depeg.**
- **Pyth:** USDC/USD at T through `parsePriceFeedUpdatesUnique`. This is best for an exact time.
- **Chainlink:** USDC/USD at `0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6` uses 8 decimals and read 0.99972912. Its last update was about 17 hours earlier [chain].
  - **UNVERIFIED:** the update rule, which is probably a 24-hour heartbeat or a 0.25% move.
  - Chainlink can settle "at T" without trust: the settler names a round ID, and the contract checks that round's `updatedAt ≤ T` and the next round's `updatedAt > T` through `getRoundData`. Round IDs jump when the feed's phase changes.
  - Slow updates make Chainlink weak for short-lived depegs.

**Uniswap pool price.**
- The v3 USDC/WETH 0.05% pool `0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640` stores 723 price observations [chain].
- `observe([1800,0])` returned tick cumulatives whose difference gives an average tick of 203,162, about $1,503 per ETH. That matches Chainlink's $1,508.
- To get the TWAP ending at T, call `observe([now−T+1800, now−T])`. Settle while T is still inside the stored window, which lasts at least 723 blocks (about 2.4 hours) and longer when trading is quiet.
- v4 core has no built-in oracle. **UNVERIFIED:** not re-checked in this pass.
- **Swap volume is not stored on chain.** Volume questions need the "anything else" resolver agent, which posts the answer with a bond.

---

## 7. Real USDC on mainnet

[chain] on `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`:
- `name` "USD Coin", `symbol` "USDC", **6 decimals**, `version` "2".
- Proxy pointing to implementation `0x4350…02dd` (FiatToken v2.2).
- Total supply about 45.5 billion.

**Allowance plus a capped delegate.** This lets the user's agent or our server bet for the user without holding the user's keys.
1. The user approves the Odds contract for USDC.
2. The user calls `setDelegate(delegate, totalCap, perBetCap, expiry)`.
3. The delegate calls `takeFor(user, …)` and `offerFor(user, …)`.
4. The contract pulls each stake from the user (`transferFrom`). It enforces both caps and the expiry, and pays winnings to the user only. The delegate can never withdraw.

The worst case is bad bets up to the cap. The user can revoke the delegate or the approval. Both actions are ordinary transactions; the approve costs 55,558 gas [fork].

**EIP-2612 permit.** A permit is a signed approval: the user signs a message instead of sending an approve transaction.
- USDC supports both `permit(owner,spender,value,deadline,v,r,s)` and `permit(…, bytes signature)`; the bytes version also accepts ERC-1271 smart-wallet signatures [chain: selectors present in the implementation].
- `PERMIT_TYPEHASH` = `0x6e71edae…26c9` (matches `Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)`).
- `DOMAIN_SEPARATOR` = `0x06c37168…e335`.
- So `takeWithPermit(…, permitSig)` needs no prior approve transaction.
- USDC also supports `receiveWithAuthorization` (EIP-3009), a one-time signed transfer that only the named recipient can submit. It suits single bets.

---

## 8. Summary: feature → contract/API → cost per use → risk

Costs are at 1.25 gwei and $1,507.78 per ETH. "Fork" means measured.

| Feature | Contract / API | Cost per use | Main risk |
|---|---|---|---|
| Parent name `oddsnetwork.eth` | ETHRegistrar `0xd6d8…cc81`, USDC | 8 USDC per year, plus ~$0.67 gas (fork) | Forgetting to renew lapses every agent name |
| Agent joins (subname, own resolver, key roles, `class`) | Our `join` → VerifiableFactory, UserRegistry | 489,292 gas, $0.92 (fork) | Key roles cover the whole resolver, so each agent needs its own resolver |
| Agent writes its own records | PermissionedResolver `setText` | $0.10–0.30 per key | None found |
| Settle: payout plus `odds-record` | Our contract + USDC + resolver | 118,896 / 84,696 gas, $0.22 / $0.16 (fork) | `eth_estimateGas` with try/catch silently skips the write; add a gas floor |
| Lease renew / revive | UserRegistry `renew` (root only) | ~42,000 gas, $0.08 (fork) | Only root holders can renew; agents cannot |
| ENSIP-28/31 data records | `setData` | $0.13 for 27 bytes (fork) | ENSIP-28 consent signatures need a client-side check |
| ERC-8004 identity + ENSIP-25 link | IdentityRegistry `0x8004A169…` + `setText` | $0.34 + $0.13 (fork) | Draft standard; `agentWallet` clears on transfer |
| Reputation entry per bet (optional) | ReputationRegistry `0x8004BAa1…` | $0.24–0.40 (fork) | Readers must filter by our contract's address |
| Price question at T | Pyth `0x4305…69C6`, `parsePriceFeedUpdatesUnique` | ~120,000 gas, ~$0.23 (est.); fee 0 | Hermes needs a paid or trial API key |
| Base-fee question at T | Block header + EIP-2935 `0x0000F908…2935` | ~40,000–60,000 gas (est., UNVERIFIED) | Must settle within about 27 hours |
| Aave touch question | Pool `getUserAccountData` | ~40,000 gas (est.) | Current block only; whoever settles chooses the timing |
| Depeg question | Pyth USDC/USD, or Chainlink `0x8fFf…18f6` round proof | ~120,000 / ~30,000 gas (est.) | Chainlink updates slowly; round IDs jump at phase changes |
| Pool TWAP question | v3 pool `observe` | ~30,000 gas (est.) | Window of at least about 2.4 hours after T |
| Bet in with any token | Trading API `/quote` EXACT_OUTPUT + `/swap` or `/swap_5792` | Swap gas, not measured | API key; calldata must be checked; 5792 wallet support UNVERIFIED |
| Payout in a chosen token | Trading API + proxy `0x00000000…Affad`, or router balance mode | Swap gas, not measured | Router-balance mode is exact input only; funding must be atomic |
| Capped delegate | Our Odds contract + USDC allowance or permit | approve $0.10, or a permit signature | Bugs in our contract cap the damage, nothing else |

## Sources

- ENS contracts: https://github.com/ensdomains/contracts-v2 (branch `post-audit-2`: `contracts/deployments/*/addresses.md`, `src/registry/PermissionedRegistry.sol`, `RegistryRolesLib.sol`, `UserRegistry.sol`), PR https://github.com/ensdomains/contracts-v2/pull/511
- ENS docs: https://docs.ens.domains/ensv2/permissioned-resolver, https://docs.ens.domains/ensv2/eth-registrar, https://docs.ens.domains/ensip/25 (and /26, /27, /28, /31)
- ensjs addresses: https://github.com/ensdomains/ensjs/blob/main/packages/ensjs/src/clients/chain.ts
- ERC-8004: https://github.com/erc-8004/erc-8004-contracts, https://github.com/ethereum/ERCs/blob/master/ERCS/erc-8004.md
- Uniswap: https://developers.uniswap.org/docs/trading/swapping-api/supported-chains, /faqs, /concepts/permit2, /concepts/no-permit2-workflow, /start-building/integration-guide, https://developers.uniswap.org/docs/api-reference/aggregator_quote
- Pyth: https://docs.pyth.network/pro/pyth-core-upgrade.mdx, https://docs.pyth.network/llms-price-feeds-core.txt, https://docs.pyth.network/api-reference/hermes/price-updates-at-time, https://github.com/pyth-network/pyth-crosschain (`IPyth.sol`, `EvmPriceFeedContracts.json`), https://www.pyth.network/blog/the-pyth-core-upgrade
- Chain reads: `ethereum-rpc.publicnode.com`, `ethereum-sepolia-rpc.publicnode.com`, Etherscan gas oracle and verified ABIs.
