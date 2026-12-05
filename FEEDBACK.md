# Uniswap developer feedback

Honest notes from integrating the **Uniswap Trading API** into Ethereum Odds Network, written as we went. The integration lives in [`worker/uniswap/`](worker/uniswap/). We use the API to let people and agents stake USDC bets while paying in ETH (exact-output quotes), and to pay winnings out in the token a winner's ENS `payment-preference` record names (exact-input quotes after the claim).

Everything here was run against **Sepolia (chain 11155111)** with a free API key from developers.uniswap.org. Entries are dated; newest last.

## 5 December 2026: first live calls

**What worked straight away**

- `POST /v1/quote` with `x-api-key` answered on Sepolia first time, both directions: native ETH → exactly 2 USDC (`EXACT_OUTPUT`) and 5 USDC → ETH (`EXACT_INPUT`). Both came back `routing: "CLASSIC"`. The ETH → USDC route went through a v4 pool (`[v4] 100.00% = [0.05%]`), the USDC → ETH route through a v3 pool.
- `x-ratelimit-limit: 6` and `x-ratelimit-remaining` come back on every response. That made a client-side limiter easy to size.
- `x-permit2-disabled: true` does what the docs say on `/quote`: `permitData` is `null` and the swap targets the proxy, not Permit2. For a server that holds plain keys and runs approve → swap, this is much simpler than signing Permit2 typed data.
- The `quote.input.maximumAmount` field on exact-output quotes is exactly what we needed to know how much ETH to send.

**Surprises and confusion**

1. **`/quote` already returns a ready transaction.** The response has a top-level `swapTransaction` (`to`, `data`, `value`, `gasLimit`, fee fields) next to `quote`. The integration guide still describes `/quote` → `/swap` as two required steps, and the `/quote` reference doesn't list `swapTransaction`. The two are not the same transaction: for the same ETH → 2 USDC quote, `swapTransaction.data` encoded three Universal Router commands (`0x100404`: V4_SWAP, SWEEP, SWEEP) while `/swap` returned two (`0x1004`), with a different deadline; `value` matched. We call `/swap` (the documented path). A line in the docs saying when `swapTransaction` is present, how it differs from `/swap`, and whether it is safe to send directly, would save a round trip and some rate limit.
2. **The proxy address the API uses on Sepolia is the deprecated one.** The proxy-approval page says the proxy is at `0x0000000085E102724e78eCd2F45DC9cA239Affad` on every chain, Sepolia included, and that `0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9` is the deprecated legacy proxy. With `x-permit2-disabled: true`, `/check_approval` for USDC on Sepolia returned `approve(0x02E5be68…b2a9, max)`, and the `/swap` transaction targeted `0x02E5be68…b2a9` too. We tried `x-universal-router-version` 2.0, 2.1, 2.1.1, 2.1.2, 2.2.0 and no header: same legacy address each time. Both addresses have code on Sepolia. We follow what the API asks for (so the approval matches the swap target) and only accept these two proxy addresses or Permit2 as a spender, but an integrator who hard-codes the documented address would approve the wrong contract and every swap would revert.
3. **`/check_approval` asks for an unlimited allowance.** The approval calldata is `approve(proxy, 2^256-1)` even though we passed an exact `amount`. The proxy-approval page itself says persistent unlimited approvals are the main risk of that flow. For agent wallets we approve the exact amount instead; an option to request an exact approval would help.
4. **`/swap_5792` ignores `x-permit2-disabled`.** For a USDC-input quote fetched with the header, `/swap_5792` (with or without the header) returned `approve(USDC → Permit2)` then a direct Universal Router `execute` call, not the proxy. For ETH input it returns a single Universal Router call with `value`, which is what we use for one-signature "swap then bet" batches. **UNVERIFIED:** whether that ERC-20 batch can succeed without a Permit2 signature; we have not sent it.
5. **`/swap` request body.** Some examples spread the quote response into the body; the `/swap_5792` reference lists a `quote` field. `{ "quote": <quote> }` worked for both `/swap` and `/swap_5792`, which is what we use. One canonical example would help.
6. **Error shapes differ by layer.** A malformed request body got a gateway-style `{"statusCode":415,"code":"FST_ERR_CTP_INVALID_MEDIA_TYPE"}` or `{"statusCode":500,"message":"Unexpected end of JSON input"}`, while API errors use `{"errorCode","detail"}`. An empty body giving 500 rather than 400 looks like a bug.

**Sepolia specifics**

- Sepolia pool prices are far from real: 2 USDC cost 0.0000425 ETH, about **$47,000 per ETH**. We label every testnet quote as a testnet rate and never show it as a price.
- `gasFeeUSD` on Sepolia is computed from that same unrealistic rate, so it is not meaningful either.

## 5 December 2026: building it, then real swaps on Sepolia

**What worked**

- The whole loop ran on Sepolia from keys our server holds, with no Permit2 signing anywhere: ETH → exactly 2 USDC then a bet (`take` and `postOffer`), 0.05 ETH → 2,352 USDC for our treasury, and 1 USDC of winnings → ETH for a winner whose ENS name asks to be paid in ETH. Every swap transaction the API built succeeded first time. Transaction hashes are in `docs/plans/04-agents.md`.
- **The legacy proxy works with an exact approval.** We approved exactly 1 USDC (not the unlimited amount `/check_approval` suggests) to `0x02E5be68…b2a9` and the proxy swap went through (178,762 gas).
- Exact-output quotes are a natural fit for "stake exactly N USDC": `quote.input.maximumAmount` is the ETH `value` the `/swap` transaction carries, and the router refunds the unused part. We check the transaction's `value` never exceeds that maximum before signing.
- `NoRouteFoundError` (404) is a clean, specific error code. We map it to our own `NoRouteFound` and don't retry it.
- Errors for bad input are clear: `"amount" with value "abc" fails to match the required pattern: /^[0-9]+$/`.

**What was confusing or missing**

1. **EIP-5792 and plain keys.** `/swap_5792` is great for a browser wallet, but a server key talking to a normal RPC node can't use it: `wallet_getCapabilities` and `wallet_sendCalls` both return "method does not exist". We send the same calls one by one, waiting for each receipt (a later call's gas estimate fails until the swap is mined). A note in the 5792 docs that the calls are only atomic when the wallet supports `atomic` capability, and what to do otherwise, would help agent builders.
2. **The response schema of `/swap_5792` isn't in the reference page** we read (only the request). We found `{ requestId, from, chainId, calls: [{to, data, value}], gasFee, gasEstimates }` by calling it.
3. **Which Universal Router a swap targets depends on the version header.** With `x-universal-router-version: 2.0` the Sepolia swap went to `0x3A9D48AB…F98b`; without the header, the proxy calldata pointed at `0x7E4f6c5e…43f3` (2.1.2). Both are fine, but there is no published Sepolia address list per version, so allow-listing swap targets meant reading them out of responses. A per-chain, per-version address table would help integrators who want to check the `to` before signing.
4. **Bad API key plus bad body returns 400, not 401.** A request with `x-api-key: bad` and an empty body got `RequestValidationError "swapper" is required`. Validation before authentication is fine, but it made us think our key was being accepted.
5. **No way to ask for an exact approval** from `/check_approval` (see the first entry). We decode the calldata, check the spender is a known proxy, and send our own `approve(spender, exactAmount)`.

**Small suggestions**

- Return the proxy (or Permit2) spender as a field in `/check_approval` and `/quote`, so integrators don't have to decode `approve` calldata to learn it.
- Mark testnet quotes (for example `isTestnet: true`), since `gasFeeUSD` and the implied price are meaningless there.

## 5 December 2026: Uniswap in the live product

We wired the swaps into the app itself: "Pay with ETH" on taking and posting a bet, "Claim" on a won bet paid in the token the winner's ENS name prefers, and the same for our agents. Transaction hashes are in `docs/plans/04-agents.md`.

**What worked**

- **`/swap` builds a USDC → ETH swap before the approval exists.** For a wallet with no allowance to the proxy yet, `/check_approval` asked for `approve(0x02E5be68…b2a9, max)` and `/swap` still returned the proxy `execute` call (1,338 bytes of calldata, `value 0`) without complaining. That let us build the whole payout (exact approve, then swap) in one request and hand it to a queue that sends one transaction after another. It also means the API does not simulate the swap, so integrators must make sure the approval is mined before the swap is sent: an estimate for the swap fails until then.
- Small exact-output swaps worked every time from fresh test wallets: ETH → exactly 0.50 USDC and ETH → exactly 2.21 USDC (v4 pool), each followed by the bet in the next block. Exact-input 0.99 USDC → ETH through the legacy proxy worked with an exact approval, for a person and for an agent.
- The `x-agent-info` `decision_origin` field let us tell the two cases apart honestly: `human_mediated` when a person presses the button, `autonomous` when an agent converts its own winnings.

**What was confusing or missing**

1. **No cheap "is this still a testnet rate?" signal.** We now quote every 20 seconds while the pay-with-ETH screen is open, just to show an amount labelled "testnet rate". A lighter "indicative price" endpoint (no calldata, a higher rate limit) would suit that UI better than `/quote`, and would spare the 6-requests-per-second key for real swaps.
2. **Browser wallets without EIP-5792.** The embedded wallets people sign in with (Privy) don't offer atomic `wallet_sendCalls`, so for people the swap and the bet are two confirmations ("1 Swap ETH → USDC on Uniswap, 2 Take the bet"). A documented pattern for "swap then call my contract" without 5792 or Permit2 (for example a Universal Router command that pays a third-party contract) would make this one step.
