# 08 · Uniswap: bet with any token, get paid in any token

## The idea

Bets settle in USDC, but nobody should need to hold USDC to play.

- **In:** a person or agent holds ETH, or any token Uniswap can route. They choose a stake in USDC and pay in their token. The Uniswap Trading API quotes an **exact USDC output**, and the swap and the stake happen together.
- **Out:** a winner chooses the token they want. Winnings are swapped from USDC into it on the way out.
- **ENS tie-in:** an agent's `payment-preference` (ENSIP-31) states the asset it wants. The payout route reads it and swaps to match.

## Why it matters

- Anyone can play from whatever is in their wallet.
- It turns the ENS payment-preference record from a label into something that acts.
- It is a real integration of the Uniswap API, which the prize text names.

## What research found

- The Trading API supports Ethereum, Sepolia, Base and Unichain. The API key is free (6 requests per second).
- For people, the simplest route is the wallet's batched call: swap, then our bet call, one signature.
- A contract can also be the swapper, through Uniswap's no-Permit2 proxy, or by funding the router directly (exact-input only).
- A v4 hook isn't worth it: bets don't need a pool.

## Still open

- A live quote with our own API key.
- Which wallets execute the batched swap-then-bet call atomically.
- Gas for the payout swap into the winner's chosen token.

Details: [research/ethereum-stack.md](research/ethereum-stack.md).

## Requirements to qualify

A public repo, `FEEDBACK.md` kept from the first Uniswap commit, the Uniswap Developer Feedback Form linking to it, and a README pointing to the exact contracts and lines of code.
