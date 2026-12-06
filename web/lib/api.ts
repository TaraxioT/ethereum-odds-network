// The web app's only data source: the REST API and the WebSocket feed.
// Never import core/fixtures here; DATA=live swaps the source behind the API.

import { useCallback, useEffect, useRef, useState } from 'react';
import { singleFlight } from '../../core/single-flight';
import { subscribe } from './live';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function parse<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new ApiError(res.status, body?.error ?? `${res.status} ${res.statusText}`);
  return body as T;
}

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return parse<T>(await fetch(url, { signal: signal ?? null, credentials: 'same-origin' }));
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  return parse<T>(
    await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

/** The longest one useLive request may take before it is abandoned and the next refresh may run. */
const REQUEST_DEADLINE_MS = 20_000;

export type Load<T> =
  | { state: 'loading' }
  | { state: 'ready'; value: T }
  | { state: 'error'; message: string; status?: number };

/**
 * Fetch a resource and keep it fresh: it reloads whenever the event feed
 * delivers an event (debounced), on reconnect, and every `refreshMs`.
 * Refreshes are single-flight (see `singleFlight`); a request is aborted only
 * on unmount or when the url changes.
 */
export function useLive<T>(url: string | null, refreshMs = 15_000): Load<T> & { reload: () => void } {
  const [load, setLoad] = useState<Load<T>>({ state: 'loading' });
  const flight = useRef<{ trigger: () => void; stop: () => void } | null>(null);

  const reload = useCallback(() => flight.current?.trigger(), []);

  useEffect(() => {
    setLoad({ state: 'loading' });
    if (!url) return;
    const f = singleFlight(async (signal) => {
      try {
        // Each run has its own deadline, so a request that never settles (a sleeping laptop, a hung
        // server) cannot hold every later refresh behind it.
        const value = await getJson<T>(url, AbortSignal.any([signal, AbortSignal.timeout(REQUEST_DEADLINE_MS)]));
        if (!signal.aborted) setLoad({ state: 'ready', value });
      } catch (err: unknown) {
        if (signal.aborted) return;
        // Keep showing the last good value on a transient error.
        setLoad((prev) =>
          prev.state === 'ready'
            ? prev
            : { state: 'error', message: err instanceof Error ? err.message : String(err), ...(err instanceof ApiError ? { status: err.status } : {}) },
        );
      }
    });
    flight.current = f;
    f.trigger();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(f.trigger, 120);
    });
    const every = setInterval(f.trigger, refreshMs);
    return () => {
      unsub();
      clearTimeout(timer);
      clearInterval(every);
      f.stop();
      if (flight.current === f) flight.current = null;
    };
  }, [url, refreshMs]);

  return { ...load, reload };
}

/** How long a 404 for something just made is read as "the indexer hasn't caught up" rather than "no such thing". */
export const CHAIN_WAIT_MS = 120_000;

/**
 * A new offer or bet 404s until the indexer reads its block. While a 404 is younger than CHAIN_WAIT_MS since the
 * page opened, this says "waiting" and reloads every 3 s; after that a 404 is a real "not found".
 */
export function useChainWait(load: Load<unknown> & { reload: () => void }): boolean {
  const [opened] = useState(() => Date.now());
  const [, tick] = useState(0);
  const missing = load.state === 'error' && load.status === 404;
  const waiting = missing && Date.now() - opened < CHAIN_WAIT_MS;
  const { reload } = load;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      reload();
      tick((n) => n + 1);
    }, 3_000);
    return () => clearInterval(t);
  }, [waiting, reload]);
  return waiting;
}
