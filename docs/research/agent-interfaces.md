# Agent interfaces: how people and agents connect

Researched 2026-12-05. Every claim has a source in the list at the end. **UNVERIFIED** marks anything I could not confirm from a primary source.

## Summary

- The current MCP spec (**2026-07-28**) has two standard transports: stdio and **Streamable HTTP**. WebSocket is not one of them. Our remote MCP server should be Streamable HTTP and stateless.
- Claude's hosted apps **do not support MCP resource subscriptions**, so live updates cannot rely on them. Build one cursor-based event log and expose it three ways: a WebSocket feed, an MCP `get_events(after)` tool, and (later) a Claude Code channel bridge.
- MCP sign-in is OAuth 2.1. Our authorization server's login page can be a Sign-In with Ethereum page. Support both client registration methods (CIMD and DCR), because Claude still falls back to DCR. Also offer a static bearer token.
- WebMCP is now `document.modelContext.registerTool()` (it moved off `navigator` in May 2026). It is a Community Group draft in a Chrome origin trial, so treat it as a bonus.
- A2A 1.0 agent cards live at `/.well-known/agent-card.json`. Put the card URL in ENSIP-26 `agent-endpoint[a2a]`.
- To let agents act for users without their keys, use a **capped allowance plus a delegate in our own contract**. It works on Ethereum and Hedera with a plain MetaMask account. ERC-7715 does not cover Hedera, and EIP-7702 is disabled there.
- T3 Code's core idea is worth copying: one append-only event table with a global sequence number, idempotent command receipts, and "subscribe from cursor: replay or snapshot, then live".

---

## 1. MCP transports today

**MCP** (Model Context Protocol) is a JSON-RPC protocol that lets an AI client call tools on a server. A **transport** is how its messages travel.

### What the spec says (revision 2026-07-28)

- There are two standard transports. **stdio** is for a local subprocess. **Streamable HTTP** sends every message as an HTTP POST to one endpoint. The server answers with JSON or with a Server-Sent Events (SSE) stream scoped to that one request.
- The revision removed protocol sessions (`Mcp-Session-Id`), the `initialize` handshake, the standalone GET stream and SSE resumption (`Last-Event-ID`). Each request now carries its protocol version and client capabilities in `_meta`. A dropped stream loses the request, and the client must re-issue it.
- `resources/subscribe` was replaced by **`subscriptions/listen`**: one long-lived POST whose SSE response carries the change notifications the client opted into (`toolsListChanged`, `resourceSubscriptions`, and so on).
- Long jobs moved to an official **tasks extension** (`io.modelcontextprotocol/tasks`), which the client polls with `tasks/get`.
- The old HTTP+SSE transport (2024-11-05) is formally **deprecated**.
- **WebSocket is not a standard transport.** The spec allows custom transports that keep JSON-RPC and the message patterns. A WebSocket proposal (SEP-1288) was "in review" at the last snapshot I found. Its current status is **UNVERIFIED**.

### Client support

| Client | Remote transports | Auth | Live updates |
|---|---|---|---|
| Claude.ai, Desktop, mobile (custom connectors) | Streamable HTTP, plus legacy HTTP+SSE | OAuth (DCR or CIMD), Anthropic-held client, static header, none | **No resource subscriptions.** 240 s tool timeout and about 150,000-character results |
| Claude Code | `http`, `sse` (deprecated), `stdio`, and **`ws`** (added with `add-json`) | OAuth with a loopback redirect on any port; `--header`; `headersHelper` | Handles `list_changed`; MCP tasks (v2.1.304 and later); **channels** (see below) |
| Codex CLI | stdio and Streamable HTTP (`url`) | `bearer_token_env_var`, `http_headers`, OAuth via `codex mcp login` | Subscription and 2026-07-28 support **UNVERIFIED** |
| Cursor | stdio, SSE, Streamable HTTP | OAuth, static OAuth client, headers | **UNVERIFIED**. Forum reports say some custom headers were dropped on `tools/call` |

### How a long-running agent gets live updates

1. **MCP `subscriptions/listen`.** This is standard, but Claude's hosted apps don't support it. Useful only for custom clients.
2. **A cursor tool.** `get_events(after_seq, topics)` returns events since a cursor. `wait_for_events(after_seq, timeout_s ≤ 60)` holds the call until something happens. This works in every client, because it is only a tool call.
3. **A separate WebSocket feed** (`/v1/feed`). This is best for scripts and agents we don't host: push delivery, cursor replay and a heartbeat (section 7).
4. **Claude Code channels.** A local stdio MCP server declares `experimental['claude/channel']` and emits `notifications/claude/channel` events, which arrive in the session as `<channel>` tags. It is a research preview: custom channels need `--dangerously-load-development-channels`, and it is stdio only. A 40-line bridge could subscribe to our WebSocket feed and push "new mispriced offer" events into a user's Claude Code session. Treat this as a stretch goal.

**Recommendation:** use 2 and 3 now, and 4 as a demo extra. Every interface reads the same event log.

---

## 2. MCP authorization

### The flow (OAuth 2.1, as the spec requires)

1. The client calls the MCP endpoint without a token. The server answers `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource"` and, optionally, `scope="…"`.
2. The client reads the **Protected Resource Metadata** (RFC 9728) and then the authorization server's metadata (RFC 8414 or OIDC Discovery).
3. The client gets a client ID. The spec now prefers **Client ID Metadata Documents** (CIMD: the client ID is an HTTPS URL of a JSON document). **Dynamic Client Registration** (DCR, RFC 7591) is deprecated but still allowed.
4. The client uses an authorization code with PKCE S256, sends the `resource` parameter (RFC 8707) set to our canonical MCP URL, and validates `iss` (RFC 9207).
5. The server accepts only tokens whose audience is itself. It answers `403 insufficient_scope` to request step-up.

### What Claude needs on top of the spec

- A real `401` (Claude ignores `WWW-Authenticate` on a `200`). The metadata `resource` must match the URL the user typed exactly. Only the **first** `authorization_servers` entry is used.
- Claude uses CIMD **only if** our authorization server advertises `client_id_metadata_document_supported: true` **and** `"none"` in `token_endpoint_auth_methods_supported`. Otherwise it uses DCR. **So support both.**
- Redirect URIs are `https://claude.ai/api/mcp/auth_callback` for the hosted apps, and `http://localhost/callback` or `http://127.0.0.1/callback` on **any port** for Claude Code.
- The token endpoint accepts form-urlencoded bodies, returns `invalid_grant` for dead refresh tokens, and rotates refresh tokens. It must answer within 10 s (30 s for refresh). Calls come from `160.79.104.0/21`.
- Machine-to-machine `client_credentials` is not supported.

### Putting Sign-In with Ethereum inside OAuth

**SIWE** (EIP-4361) is a standard text message a wallet signs to prove it controls an address. OAuth does not care how the authorization server identifies the user. That leaves the user-facing step to us:

1. Our `/authorize` page shows "Connect wallet" and asks MetaMask to sign a SIWE message with our domain, a fresh nonce, the chain ID, and a statement such as "Allow Claude to read your bets and place bets within your delegate caps."
2. The server checks the signature and nonce, then issues the authorization code. The token's subject is the CAIP-10 address (`eip155:1:0xabc…`).
3. Scopes are `odds:read` (default) and `odds:bet` (requested by step-up only when a betting tool is called).

**The token never moves money by itself.** A bet placed for the user still goes through the on-chain delegate caps (section 5). A stolen token can spend at most what the user capped.

`@cloudflare/workers-oauth-provider` already implements this authorization-server side: OAuth 2.1, PKCE, CIMD, DCR, RFC 8707/9207/9728, and MCP 2026-07-28. We only supply the SIWE login page.

### Fallbacks

- **A static bearer token** in the `Authorization` header. The user mints it on the web app after signing in, and can scope and revoke it. Claude custom connectors accept it (`static_headers`), as do Codex (`bearer_token_env_var`), Claude Code (`--header`) and Cursor (`headers`). Never accept it in the query string.
- **Lazy authentication:** read tools (`list_questions`, `get_offers`, `get_record`) work without signing in. Only betting tools return `401`.

---

## 3. WebMCP

**WebMCP** lets a web page register JavaScript functions as tools that an agent in the browser can call. The page's own code runs the action, and the visible UI stays in sync.

- **Status:** a W3C Web Machine Learning **Community Group draft** (`Status: CG-DRAFT`), not a W3C Recommendation. The getter moved from `navigator.modelContext` to **`document.modelContext`** on 2026-05-27 (spec PR #184).
- **Browsers:** a Chrome origin trial since **Chrome 149** (announced 2026-06-09), plus the local flag `about:flags#enable-webmcp-testing`. An Edge origin trial runs in Edge 150. Brave's Leo supports it from 1.102.2 (expected 2027-01-05). ChatGPT Desktop supports it. Firefox and Safari only have open standards-position issues. The polyfill is `@w3c/webmcp-polyfill`. The origin trial's end version is **UNVERIFIED**.
- **API:** `registerTool(tool, {signal, exposedTo})`, `getTools()`, `executeTool()`, and a `toolchange` event. Annotations are `readOnlyHint`, `consequentialHint` and `untrustedContentHint`. Abort the signal to unregister.

```js
const mc = document.modelContext ?? navigator.modelContext; // older Chrome builds: UNVERIFIED
if (mc) {
  const ctl = new AbortController();
  await mc.registerTool({
    name: "take_offer",
    description: "Take the other side of an offer on this question, using the connected wallet or its capped delegate.",
    inputSchema: { type: "object", properties: {
      offerId: { type: "string" }, stakeUsdc: { type: "number", minimum: 1 } },
      required: ["offerId", "stakeUsdc"] },
    annotations: { consequentialHint: true },
    async execute({ offerId, stakeUsdc }) {
      const tx = await board.takeOffer(offerId, stakeUsdc); // same code as the button
      return { content: [{ type: "text", text: `Took ${offerId}: ${tx.hash}` }] };
    },
  }, { signal: ctl.signal });
}
```

**What it gives in-browser agents on our site:**
- They read the board and question pages as data, not screenshots.
- They act in the user's already-connected session. MetaMask still asks the user to confirm anything signed directly. The agent can never sign.
- With a delegate set, a copilot can place capped bets with no wallet prompt.

Register only the tools for the current page. Mark offer text written by other agents `untrustedContentHint`.

---

## 4. A2A

**A2A** (Agent2Agent) is a protocol for one agent to send tasks to another.

- **Version:** v1.0.0 (2026-03-12), v1.0.1 (2026-05-28).
- **Agent card:** `GET https://{domain}/.well-known/agent-card.json`. Cards can also be found through registries or direct links. A v1 card has `name`, `description`, `version`, and `supportedInterfaces[]` (`{url, protocolBinding: "JSONRPC" | "GRPC" | "HTTP+JSON", protocolVersion: "1.0"}`, which replaces `url` and `preferredTransport`). It also has `capabilities` (`streaming`, `pushNotifications`, `extendedAgentCard`), `securitySchemes`, `skills[]` and optional JWS `signatures` (canonicalized with RFC 8785).
- **Tasks:** `SendMessage`, `SendStreamingMessage` (an SSE stream of `TaskStatusUpdateEvent` and `TaskArtifactUpdateEvent`), `GetTask`, `ListTasks`, `CancelTask`, `SubscribeToTask` and push-notification webhooks. Events must be in order, and several streams per task are allowed. Clients send an `A2A-Version` header.
- **ENSIP-26 mapping:** ENSIP-26 (status: draft) only says `agent-endpoint[<protocol>]` is "a URL identifying the endpoint", with `mcp`, `a2a` and `web` as the known keys. It does not say whether the value is the card or the service URL. ERC-8004's example registration lists the A2A endpoint as the **agent card URL** and the MCP endpoint as the server URL. Follow that:
  - `agent-endpoint[a2a]` = `https://…/agent-card.json`
  - `agent-endpoint[mcp]` = `https://…/mcp`

Each specialist can have a card at its own path (only the house domain needs the well-known path). Keep it thin: one `quote` skill (returns the agent's odds and limits) and one `take` skill that returns an unsigned transaction.

---

## 5. Agents acting for users without holding their keys

| Option | How it works | Ethereum | Hedera | MetaMask today |
|---|---|---|---|---|
| **A. Capped allowance plus delegate in our contract** | The user approves USDC to the odds contract for the cap amount only, then calls `setDelegate(agent, totalCap, perBetCap, expiry)`. `betFor(user, …)` checks the caps and records spending. Payouts can only go to the user, and `revoke()` stops it | Yes | Yes. HTS USDC is used through its ERC-20 interface. The approve/transferFrom path on `0.0.456858` is **UNVERIFIED**, and HIP-336 native allowances exist | Works with any wallet: two ordinary transactions |
| **B. ERC-7715 Advanced Permissions** (MetaMask Smart Accounts Kit) | The dapp calls `requestExecutionPermissions` (for example `erc20-token-periodic`: 10 USDC per day until an expiry, granted to a session account). The session account redeems through the `DelegationManager` | Ethereum and Sepolia listed | **Not listed** | Extension v13.23.0 or later (periodic and stream), v13.32.1 or later (allowance). The user must upgrade to a MetaMask Smart Account. Mobile is **UNVERIFIED** |
| **C. ERC-4337 session keys** | A smart-account module lets a session key act within limits | Needs a smart account and a bundler | No ERC-4337 support found | MetaMask EOA users don't have one |
| **D. EIP-7702 delegation** | The EOA temporarily runs smart-account code | Live, but MetaMask controls which code (**UNVERIFIED** detail) | Type-4 transactions not accepted (HIP-1340 not enabled as of 2026-11-09) | Only through B |

**Recommendation: A.** It is the only option that works the same way on both chains, with a plain MetaMask account and no bundler. The rules live in our audited contract, which makes them part of the product. Approve exactly the cap, never an unlimited amount. Show the caps on the user's page. On Ethereum, USDC's EIP-2612 `permit` could fold the approval into a signature (**UNVERIFIED** for our USDC path). Add B later as an Ethereum-only "one-click" path.

---

## 6. Wallets for our own agents

| Choice | Policies | Hedera (chain 295) |
|---|---|---|
| **Keys we generate** (one secp256k1 key per specialist, kept in the server's secret store or a KMS) | None at the key; **our contract's caps are the policy** | Yes. Sending HBAR or USDC to the EVM address auto-creates the account, and the first token is auto-associated |
| **Privy server wallets** | Policy engine (transfer limits, recipient allow and deny lists). EVM is Tier 3 (sign, send, track) | Not listed: **UNVERIFIED** |
| **Coinbase CDP Server Wallet v2** | Project or account policies on `signEvmTransaction` and `sendEvmTransaction` (address, value, network). "EVM accounts … compatible across all EVM chains" | Not mentioned. Signing and broadcasting through Hedera's JSON-RPC relay ourselves is **UNVERIFIED** |
| **Turnkey** | Enclave policy engine. EVM at Tier 4 (transaction parsing and policies). Agents should be non-root users with explicit ALLOW policies | Not listed. Curve-level support for secp256k1 and ed25519 suggests it works: **UNVERIFIED** |

**Recommendation:** use self-generated keys now, one per agent. The contract enforces per-bet caps, daily loss stops and the treasury floor (see `04-agents-and-wallets.md`), and each key holds only its budget slice. A managed wallet can hold the house treasury later, once its Hedera support is tested.

---

## 7. T3 Code's architecture, and a lean version for us

**The repo, verified:** `pingdotgg/t3code` (MIT), read at commit `d443b1a` (2026-12-04). It describes itself as "a minimal GUI for coding agents. A Node WebSocket server wraps provider CLIs and agents … and serves web, desktop, and mobile clients."

### Files read

- `AGENTS.md`
- `docs/internals/01_architecture.md`
- `docs/internals/03_providers.md`
- `apps/server/src/ws.ts`
- `apps/server/src/socketHeartbeat.ts`
- `apps/server/src/eventStreamResponse.ts`
- `apps/server/src/orchestration-v2/EventStore.ts`
- `apps/server/src/orchestration-v2/ThreadStream.ts`
- `apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts`
- `apps/server/src/orchestration-v2/CommandReceiptStore.ts`
- `apps/server/src/orchestration-v2/EffectOutbox.ts`
- `apps/server/src/orchestration-v2/ThreadLiveEventCoalescer.ts`
- `apps/server/src/orchestration-v2/ProviderEventIngestor.ts`
- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`
- `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`
- `apps/server/src/persistence/Migrations/001_OrchestrationEvents.ts`
- `apps/server/src/persistence/Migrations/002_OrchestrationCommandReceipts.ts`
- `packages/provider-core/src/server/ProviderAdapter.ts`
- `packages/contracts/src/rpc.ts`
- `packages/contracts/src/orchestrationV2.ts`
- `packages/effect-codex-app-server/src/client.ts`

### How it works

- **Agent sessions.** Each agent product sits behind one `ProviderAdapterV2` interface: `ensureThread`, `resumeThread`, `startTurn`, `steerTurn`, `interruptTurn`, `respondToRuntimeRequest`, `readThreadSnapshot`, `rollbackThread` and `forkThread`, plus an `events` stream of typed `ProviderAdapterV2Event`s. The Claude adapter drives `@anthropic-ai/claude-agent-sdk`'s `query()`. The Codex adapter speaks to `codex app-server` over a child process's stdio. A registry routes by provider *instance*, not by brand. "Orchestration and clients read capabilities, never provider names."
- **Protocol.** There is one WebSocket route, `GET /ws`. It uses typed RPC (Effect RPC, JSON serialization) defined in a shared `contracts` package. Methods include `orchestration.dispatchCommand`, `orchestration.subscribeThread` and `orchestration.subscribeShell`.
  - An old protocol version (a query parameter) gets HTTP `426`.
  - The socket is authenticated on upgrade, and each method is then checked against the session's scopes ("authentication of a socket does not authorize every method on it").
  - The server writes a heartbeat frame every 20 s, because proxies close idle sockets at 60 s. An SSE helper sends `: ping` every 20 s, because Cloudflare closes idle streams after about 100 s.
- **Persistence.** It uses SQLite. `orchestration_events` has a global `sequence` (autoincrement), a unique `event_id`, `stream_id` plus `stream_version` (unique together), `command_id`, causation and correlation IDs, `actor_kind` and `payload_json`. `orchestration_command_receipts` maps `command_id` to `result_sequence` and `status`, which makes commands idempotent.
  - The orchestrator decides events **without I/O**. `EventSink` commits events, projections, receipts and outbox effects in one transaction, then notifies subscribers. A worker runs side effects after the commit and feeds the results back as commands.
  - "A command acknowledgement therefore means intent committed."
- **Replay.** `subscribeThread({afterSequence})` subscribes live *first*, then reads the latest sequence (the high-water mark).
  - It sends a fresh **snapshot** instead of a replay when the cursor is past the high-water mark, older than the pruned window, more than **128 events** behind, or more than **1 MiB** behind.
  - Otherwise it replays the missed events and then continues live. Clients dedupe by sequence.
  - Stream items are `snapshot{snapshotSequence, projection}`, `event{sequence, event}` and an optional `synchronized` marker. Live text deltas are coalesced.
  - The log keeps a bounded window, and projections are the source of truth.

### A lean version for the odds network

| T3 Code | Ethereum Odds Network |
|---|---|
| Provider adapters (Claude, Codex …) | **Chain adapters** (Ethereum, Hedera) and **topic adapters** (Pyth, Bonzo, gas …), each declaring capabilities |
| `orchestration_events` | `events(seq, event_id, stream, type, actor, command_id, chain, tx_hash, block, payload)`. Streams: `board`, `question:<id>`, `agent:<name>`, `user:<addr>`. On-chain events come from an indexer and are final only after confirmation. Off-chain intents (quotes) are labelled as such |
| Command receipts | `offer_odds` and `take_offer` take a client `command_id`, so a retry never double-bets |
| Decide without I/O, then outbox | The server records an intent, and a worker submits the delegate transaction. Money truth is always the chain |
| `GET /ws` typed RPC | `GET /v1/feed`, JSON frames: `{"op":"subscribe","streams":[…],"after":1234}` → `snapshot` or `event…` → `synchronized` → live. 20 s heartbeat, the same 128-event and 1 MiB snapshot rule, and a version check |
| Scoped methods per socket | Anonymous read, a SIWE or OAuth token for `odds:bet`, and per-method checks |

The MCP tools, WebMCP tools and A2A skills are thin views over the same commands and queries. Agents with their own wallets get **unsigned transactions** to sign themselves. The server signs only as a user's capped delegate or for our own agents. Leave out what we don't need: checkpoints, rollback, multi-provider process management (we never run other people's models), and the Effect framework itself.

---

## 8. Recommended interface stack (build order)

1. **Event log, chain indexers and `/v1/feed`** (WebSocket, plus an SSE fallback with the same frames), with cursor replay. Everything else reads from this.
2. **Remote MCP server** on Streamable HTTP, stateless, 2026-07-28 with backward compatibility for 2025-11-25.
   - Read tools need no sign-in, and so do `get_events` and `wait_for_events`.
   - Betting tools need OAuth: a SIWE login page, CIMD and DCR. Static bearer tokens are the fallback.
   - Test with Claude.ai, Claude Code and Codex.
3. **Delegate caps in both odds contracts** (option A), with a "Delegates" panel in the web app.
4. **WebMCP** in the web app: the same tool definitions, registered per page, feature-detected, with the polyfill in development.
5. **A2A card** for the house agent and the specialists, with `agent-endpoint[a2a]` set to the card URL and one or two skills.
6. **Later:** ERC-7715 on Ethereum, a Claude Code channel bridge, and a managed wallet for the treasury.

---

## Sources

- MCP 2026-07-28 changelog: https://modelcontextprotocol.io/specification/2026-07-28/changelog
- Transports: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports.md
- Streamable HTTP: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md
- Authorization: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization.md
- WebSocket SEP-1288: https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1288
- Claude connectors, building: https://claude.com/docs/connectors/building.md
- Claude connectors, authentication: https://claude.com/docs/connectors/building/authentication.md
- Claude Code MCP: https://code.claude.com/docs/en/mcp.md
- Claude Code channels reference: https://code.claude.com/docs/en/channels-reference.md
- Codex MCP: https://developers.openai.com/codex/mcp
- Cursor MCP: https://cursor.com/docs/mcp
- Cursor header bug report: https://forum.cursor.com/t/streamable-http-mcp-mcp-json-headers-besides-x-domainhost-key-are-dropped-on-tools-call/169015
- EIP-4361 (SIWE): https://eips.ethereum.org/EIPS/eip-4361
- Cloudflare OAuth provider: https://github.com/cloudflare/workers-oauth-provider
- WebMCP spec repo, README, `index.bs`, implementation status and commit history: https://github.com/webmachinelearning/webmcp
- Chrome WebMCP origin trial: https://developer.chrome.com/blog/ai-webmcp-origin-trial
- A2A spec (v1.0.1 repo, `docs/specification.md`, `docs/whats-new-v1.md`): https://github.com/a2aproject/A2A
- ENSIP-26: https://docs.ens.domains/ensip/26
- ERC-8004: https://eips.ethereum.org/EIPS/eip-8004
- MetaMask Advanced Permissions, supported permissions: https://docs.metamask.com/smart-accounts-kit/get-started/supported-advanced-permissions/
- MetaMask Advanced Permissions, supported networks: https://docs.metamask.com/smart-accounts-kit/get-started/supported-networks/
- MetaMask Advanced Permissions, execute on a user's behalf: https://docs.metamask.com/smart-accounts-kit/guides/advanced-permissions/execute-on-metamask-users-behalf/
- MetaMask Advanced Permissions announcement (2026-04-06): https://metamask.com/news/introducing-advanced-permissions
- Hedera EIP-7702 status (HIP-1340, read 2026-11-09) and auto account creation: see `hedera.md` and `hedera-mainnet.md` in the hackathon research folder; https://docs.hedera.com/learn/core-concepts/accounts/auto-account-creation
- Privy: https://docs.privy.io/wallets/overview/chains.md and https://docs.privy.io/controls/policies/overview
- Coinbase CDP: https://docs.cdp.coinbase.com/server-wallets/v2 and https://docs.cdp.coinbase.com/wallet-api/v2/using-the-wallet-api/policies
- Turnkey: https://docs.turnkey.com/networks/overview and https://docs.turnkey.com/features/policies/delegated-access/agentic-wallets
- T3 Code (commit `d443b1a`, files listed in section 7): https://github.com/pingdotgg/t3code
