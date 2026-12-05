// Pay with ETH through Uniswap (DATA=live): the ETH amount from
// GET /api/uniswap/quote, always labelled "testnet rate" on Sepolia (never a
// price); the default to "Pay with ETH" when the person's USDC is short; the
// numbered steps; and the announcer's words for a swap.

import { useEffect, useState } from 'react';
import type { MeResponse, TakeResponse } from '../../core/api';
import { formatEth, formatUsd } from '../../core/money';
import { getJson } from '../lib/api';

/** Pick "Pay with ETH" when the signed-in person can't cover `stake` in USDC (until they choose). */
export function usePayDefault(me: MeResponse | null, stake: string | bigint | null, touched: boolean, setPay: (p: 'usdc' | 'eth') => void): void {
  const usdc = me?.balances?.usdc;
  const need = stake === null ? null : String(stake);
  useEffect(() => {
    if (touched || usdc === undefined || need === null) return;
    setPay(BigInt(usdc) < BigInt(need) ? 'eth' : 'usdc');
  }, [touched, usdc, need, setPay]);
}

export interface EthQuote {
  /** Short ETH amount ("0.000043"). */
  eth: string;
  rateLabel: string;
}

/** The ETH a swap to exactly `usdc` USDC costs now, refreshed every 20 s. Null while loading or when unavailable. */
export function useEthQuote(usdc: string | bigint | null, swapper: string | null): EthQuote | null {
  const [quote, setQuote] = useState<EthQuote | null>(null);
  const units = usdc === null ? null : String(usdc);
  useEffect(() => {
    setQuote(null);
    if (!units || !swapper) return;
    const ctrl = new AbortController();
    const load = () =>
      getJson<{ amountIn: string; rateLabel: string }>(`/api/uniswap/quote?usdc=${units}&tokenIn=ETH&swapper=${swapper}`, ctrl.signal)
        .then((q) => setQuote({ eth: formatEth(q.amountIn), rateLabel: q.rateLabel }))
        .catch(() => undefined);
    const t = setTimeout(load, 250);
    const every = setInterval(load, 20_000);
    return () => {
      ctrl.abort();
      clearTimeout(t);
      clearInterval(every);
    };
  }, [units, swapper]);
  return quote;
}

/** "1 Swap ETH → USDC on Uniswap, 2 Take the bet", with the current step lit. */
export function PaySteps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="pay-steps" aria-label="Steps" data-state={current > 0 ? 'running' : 'ready'}>
      {steps.map((s, i) => (
        <li key={s} data-step={i + 1} data-state={current === 0 ? 'todo' : i + 1 < current ? 'done' : i + 1 === current ? 'active' : 'todo'}>
          <span className="num">{i + 1}</span> {s}
        </li>
      ))}
    </ol>
  );
}

/** "Swapped 0.000043 ETH to $2 USDC on Uniswap (testnet rate). " or "". */
export function swapWords(swap: TakeResponse['swap'] | undefined): string {
  if (!swap) return '';
  return `Swapped ${swap.ethIn} ETH to ${formatUsd(swap.usdcOut)} USDC on Uniswap (${swap.rateLabel ?? 'estimate'}). `;
}
