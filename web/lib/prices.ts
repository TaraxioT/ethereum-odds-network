// Price history for the trail, from GET /api/prices, polled while live.

import { useEffect, useState } from 'react';
import type { PricesResponse } from '../../core/api';
import { getJson } from './api';
import { serverNow } from './time';

export function usePrices(symbols: string[], from: number, to: number | null, pollMs = 3_000): PricesResponse['series'] {
  const [series, setSeries] = useState<PricesResponse['series']>({});
  const key = symbols.join(',');
  useEffect(() => {
    if (!key || !from) return;
    let stop = false;
    const ctrl = new AbortController();
    const load = () => {
      const end = Math.min(serverNow(), to ?? Infinity);
      const span = Math.max(60_000, end - from);
      const step = Math.max(1_000, Math.floor(span / 300));
      getJson<PricesResponse>(`/api/prices?symbols=${encodeURIComponent(key)}&from=${Math.floor(from)}&to=${Math.floor(end)}&step=${step}`, ctrl.signal)
        .then((r) => {
          if (!stop) setSeries(r.series);
        })
        .catch(() => {});
    };
    load();
    const done = to !== null && serverNow() > to;
    const t = done ? undefined : setInterval(load, pollMs);
    return () => {
      stop = true;
      ctrl.abort();
      clearInterval(t);
    };
  }, [key, from, to, pollMs]);
  return series;
}
