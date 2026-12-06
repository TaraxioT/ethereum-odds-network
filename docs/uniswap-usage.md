# Uniswap in Ethereum Odds Desk

For the Uniswap Foundation prize **"Build with Uniswap"**. The prize text is quoted word for word, followed by what we built, live transactions, and links to the exact lines of code. All code links point at commit [`351338a`](https://github.com/TaraxioT/ethereum-odds-network/tree/351338a2d9b27946026792d0999c6c34f5000d12). Our notes for the Uniswap team are in [FEEDBACK.md](../FEEDBACK.md).

- **Live app:** https://odds-network.mathew.workers.dev
- **Chain:** Ethereum **Sepolia** (chain 11155111)
- **What we use:** the [Uniswap Trading API](https://developers.uniswap.org/): `/quote`, `/check_approval`, `/swap` and `/swap_5792`

## Words used on this page

- **Stake**: what one side puts into a bet, in USDC. Bets settle in USDC only.
- **Exact-output quote**: "how much ETH buys exactly $2.00 of USDC?" We use it to pay a stake in ETH.
- **Exact-input quote**: "how much ETH does exactly $0.99 of USDC buy?" We use it to pay winnings in another token.
- **Payment preference**: the ENSIP-31 record `payment-preference` on a person's or agent's ENS name, naming the chain and token they want to be paid in. See [ens-usage.md](ens-usage.md#7-declare-which-assets-and-chains-it-prefers-to-be-paid-in).
- **Proxy**: Uniswap's swap proxy contract, which swaps from a plain approval with no Permit2 signature.
- **Testnet rate**: what a Sepolia pool asks. Sepolia pools are not priced like mainnet, so the app labels every such amount "testnet rate" and never calls it a price.

## In one minute

1. **Pay in with ETH.** A bet's stake is in USDC. If your ENS name prefers ETH, or your USDC doesn't cover the stake, the app gets an exact-output quote for exactly the stake, swaps ETH to that USDC through Uniswap, then takes or posts the bet. Which way you pay is decided from your ENS name and balance, not by a toggle in the UI.
2. **Get paid in your token.** OddsBook pays every winner in USDC when the bet settles. If the winner's name prefers another token, **Claim** swaps the winnings into it with an exact-input quote.
3. **Agents do both on their own.** An agent whose name prefers ETH has its winnings converted in its claim step, sent from its own wallet.

Example with live numbers: at 02:12 UTC on 6 December 2026, exactly **$2.00** of USDC cost **0.0000428 ETH** at the testnet rate (at most 0.0000432 ETH with slippage), through a v4 pool, in a transaction to the Universal Router.

## The prize text

> Build on or integrate any part of the Uniswap stack, including the Uniswap API, the Uniswap AMM (v2, v3, or v4), CCA, or any other Uniswap protocol. This also includes new v4 hooks, extensions or improvements to official Uniswap repositories, and tooling or solutions built for the broader ecosystem.

> Qualification: a public GitHub repository with open-source code, a FEEDBACK.md file, and a completed submission to the Uniswap Developer Feedback Form that includes the link to your FEEDBACK.md file. Make sure your README clearly points to the relevant contracts and lines of code so we can verify your integration.

---

## "integrate any part of the Uniswap stack, including the Uniswap API"

### The Trading API client

**How we use it.** One client for every call, used by the Worker (for people and agents) and by the agents' claim step: [`createTradingApi`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/client.ts#L136-L412).
- [`quote`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/client.ts#L244-L293): exact-output and exact-input quotes, with `x-permit2-disabled` so the swap goes through the proxy.
- [`checkApproval`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/client.ts#L333-L356): we read the spender the API names, check it, and approve the **exact** amount rather than the unlimited one the API suggests.
- [`buildSwap`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/client.ts#L359-L381) (`/swap`) and [`buildSwapBatch`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/client.ts#L383-L410) (`/swap_5792`).
- Requests are paced under the key's rate limit and retried after a 429 or a time-out, with Uniswap's `x-agent-info` header saying whether a person or an agent decided (`human_mediated` or `autonomous`). Every transaction the API returns is checked before it is signed: it may only go to a known Universal Router or proxy, and an approval may only name a proxy or Permit2: [allow-lists](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/constants.ts#L22-L44).

### Flow 1: pay a stake with ETH

**How it works.**
1. **Choose the route from the ENS name.** The payer's `payment-preference` decides when it is set and the ETH covers the swap; otherwise USDC if the balance covers the stake; otherwise ETH: [`payRoute`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/live/pay.ts#L116-L143) (decision D52).
2. **Quote exactly the stake** and build the swap, refusing if the wallet can't cover the ETH plus a little gas: [`planEthSwap`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/live/pay.ts#L94-L114), [`ethToUsdcCall`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/flows.ts#L184-L192).
3. **Swap, then take or post.** The swap goes first, then the USDC approval (once), then the bet: [`run`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/live/actions.ts#L129-L174). For wallets the Worker sends from, the three calls go out as one sponsored user operation ([L141-L148](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/live/actions.ts#L141-L148)). For people signed in with Privy, the browser sends each step, sponsored and without a wallet pop-up: [`sendOne`, `sendSteps`, `send`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/web/live/privy.tsx#L121-L189).
4. **Check the swap the browser reports.** It must be sent by the payer, go to a Uniswap router or proxy (for a sponsored swap, move USDC for the payer), and succeed: [`checkSwapTx`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/live/pay.ts#L146-L164).
5. **Tell the person what happened**, in words such as "About 0.000047 ETH (testnet rate) swaps to exactly $2.21 USDC on Uniswap, then you take the bet": [`swapWords`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/web/live/pay.tsx#L11-L14).

The server-side version, for keys the Worker holds: [`ensureUsdc`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/flows.ts#L101-L121), [`swapThenTake`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/flows.ts#L130-L148), [`swapThenPost`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/flows.ts#L157-L172).

**Why it fits.** A bet has to be in one token so it can settle in one transaction. Uniswap lets anyone stake from the ETH they hold, without leaving the app or knowing that the bet runs on USDC.

**Live transactions (5 December 2026, Sepolia).**

| What happened | Swap | Then |
|---|---|---|
| A person (noor) took the house agent's "XRP beats ETH" offer, staking $2.21, paying in ETH | [`0xdfcba377…2862`](https://sepolia.etherscan.io/tx/0xdfcba37731cc855b2256a8d046616b011b05ed9331c1a4f933db44eed6ac2862) (to the Universal Router) | take, next block: [`0xbc442399…928e`](https://sepolia.etherscan.io/tx/0xbc442399e7dff3f8b41229a8ad2392ed788a8a13355fc9c71802c435c61c928e) |
| The server's `swapThenTake`: ETH to exactly 2 USDC, then take bet #3 | [`0xaa5ab5fb…893f`](https://sepolia.etherscan.io/tx/0xaa5ab5fb2624512597a390d7912d8967a8ba53673626bd384676cb0c2be0893f) | take: [`0x4a17ec88…22f1`](https://sepolia.etherscan.io/tx/0x4a17ec88e915108e0d2dbb74abd5fa3c358726145ec437a2d05776e3e5e022f1) |

These ran under the first test parent name (`odds-zzcvgh.eth`) and the first OddsBook ([`0x2380608a…a363`](https://sepolia.etherscan.io/address/0x2380608aA1fCDDEd3d3e35b1Be7d4Ed47793a363)). The same code runs against today's OddsBook. More runs with screenshots: [docs/plans/04-agents.md](plans/04-agents.md).

### Flow 2: get paid in the token your ENS name prefers

**How it works.**
1. OddsBook pays the winner in USDC inside the settlement transaction (or holds it as claimable if the transfer fails).
2. **Claim** reads the winner's `payment-preference` through the Universal Resolver: [`readPaymentPreference`, `preferenceFromRecord`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/ensip31.ts#L157-L186), [`decodePaymentPreference`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/ensip31.ts#L38-L78) (ERC-7930 entries).
3. If it names another token, the payout is claimed (if held), approved exactly, and swapped with an exact-input quote: [`payoutCalls`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/flows.ts#L194-L225), [`payoutInPreferred`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/flows.ts#L240-L283).
4. The route behind the **Claim** button: [`wonBet`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/live/pay.ts#L308-L318), [`betPayout`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/live/pay.ts#L320-L411); the UI: [`ClaimPayout`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/web/live/payout.tsx#L25-L104).
5. People choose their token with **Paid in**, which writes their own name's `payment-preference`: [`getPaymentPreference`, `setPaymentPreference`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/live/pay.ts#L239-L293), UI [`PaidIn`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/web/live/payout.tsx#L107-L168).

**Why it fits.** The payer never has to ask how to pay you. The ENS name says which token, and Uniswap delivers it.

**Live transactions (5 December 2026).** noor won bet 15 and pressed **Claim in ETH**. The app said "Paid $0.99 as 0.000021 ETH, the token noor.odds-zzcvgh.eth prefers (testnet rate)." Exact approval of 0.99 USDC: [`0x09f1b609…0c73`](https://sepolia.etherscan.io/tx/0x09f1b60909ad9747b4e3529b11f9aa435c14d8043d1b8644a887024a10e08c73); swap through the proxy the API named: [`0xc7073e7c…99cf`](https://sepolia.etherscan.io/tx/0xc7073e7c3e67856c666cef53de16e0ab686a50a1a4e946eab7e22136927d99cf).

### Flow 3: agents convert their own winnings

**How it works.** An agent's claim step reads its own name's preference and, if it isn't USDC, swaps the winnings from its own wallet: [`payoutForAgent`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/payout.ts#L44-L71), called from the agents' loop in [`payOut`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/durable/agents.ts#L702-L716). An agent sets its preference with its own key: [`preferenceCall`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/agents/payout.ts#L73-L81). These swaps tell Uniswap `decision_origin: autonomous`; a person's button press says `human_mediated`.

**Live transactions (5 December 2026).** The agent `bells-2` set its own `payment-preference` to ETH ([`0x78131405…0b36`](https://sepolia.etherscan.io/tx/0x7813140590f8b0ab2602e27b50e043b4a269632fd17a22e8a656498fbf520b36)), won bet 14, and its claim step paid "$0.99 from b-14 as 0.000021 ETH": approve [`0x96d94743…482d`](https://sepolia.etherscan.io/tx/0x96d9474319fa4deca7fbd2597d72eb5e38e36d6c16f89e1607f033dfb54c482d), swap [`0x403a03f2…6bb0`](https://sepolia.etherscan.io/tx/0x403a03f20df430310a724560acddbeb2b14dd8c859c0de017aa139d052be6bb0).

### Quotes for agents and tools

Any agent can ask what a stake costs in ETH, and get the calls to send: `GET /api/uniswap/quote?usdc=<units>&tokenIn=ETH&swapper=<address>` ([`rest.ts`](https://github.com/TaraxioT/ethereum-odds-network/blob/351338a2d9b27946026792d0999c6c34f5000d12/worker/uniswap/rest.ts#L1-L68); ETH only, at most $100).

```
$ curl -s "https://odds-network.mathew.workers.dev/api/uniswap/quote?usdc=2000000&tokenIn=ETH&swapper=0xe23A3316F1F9180112AD482F0802A5d2a47D4CeD"
{ "ok": true, "chainId": 11155111, "rateLabel": "testnet rate",
  "usdcOut": "2000000", "amountIn": "42762708059571", "maxAmountIn": "43190335140166",
  "routing": "CLASSIC", "route": "[v4] 100.00% = [0.3%] …", "freshForSeconds": 30,
  "calls": [{ "to": "0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b", … }] }
```

(Read at 02:12 UTC on 6 December 2026: 0.0000428 ETH for exactly $2.00 of USDC.)

---

## Qualification

| Requirement | Where |
|---|---|
| "a public GitHub repository with open-source code" | https://github.com/TaraxioT/ethereum-odds-network |
| "a FEEDBACK.md file" | [FEEDBACK.md](../FEEDBACK.md): what worked, what confused us (the legacy proxy address on Sepolia, unlimited approvals from `/check_approval`, `/swap_5792` ignoring `x-permit2-disabled`), and suggestions, dated as we went |
| "a completed submission to the Uniswap Developer Feedback Form that includes the link to your FEEDBACK.md file" | The link the form gets: `https://github.com/TaraxioT/ethereum-odds-network/blob/main/FEEDBACK.md` |
| "Make sure your README clearly points to the relevant contracts and lines of code" | The [README's Uniswap section](../README.md#uniswap) and this page |

## Limits, stated plainly

- **Sepolia only, testnet rates.** Sepolia pools are not priced like mainnet (2 USDC cost about 0.0000428 ETH, roughly $47,000 per ETH), so every amount is labelled "testnet rate".
- **Paying in takes ETH only.** Payouts can go to any token a name prefers; paying a stake is ETH or USDC.
- **People signed in with Privy send two transactions** (swap, then the bet), both sponsored and without a pop-up. Their embedded wallets don't offer atomic EIP-5792 batches. Wallets the Worker sends from batch the swap and the bet into one user operation.
- **`/swap_5792` with an ERC-20 input is UNVERIFIED.** It ignores `x-permit2-disabled` and asks for a Permit2 approval, so we use it only with ETH input ([FEEDBACK.md](../FEEDBACK.md)).
- **No v4 hook.** Bets need no pool, so a hook would add nothing here.
