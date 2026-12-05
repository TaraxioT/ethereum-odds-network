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
