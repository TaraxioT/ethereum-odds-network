// How a stake is paid is not chosen in the UI (decision D52). The Worker reads the
// person's ENS name: its ENSIP-31 payment-preference if set and payable, else USDC
// if the wallet holds enough, else ETH swapped to exactly the stake through Uniswap
// (worker/live/pay.ts payRoute). The browser only sends the steps it is given and
// says afterwards what happened, in money.

import type { TakeResponse } from '../../core/api';
import { formatUsd } from '../../core/money';

/** "Paid with 0.000043 ETH, swapped to $2 USDC on Uniswap (testnet rate). " or "". */
export function swapWords(swap: TakeResponse['swap'] | undefined): string {
  if (!swap) return '';
  return `Paid with ${swap.ethIn} ETH, swapped to ${formatUsd(swap.usdcOut)} USDC on Uniswap (${swap.rateLabel ?? 'estimate'}). `;
}
