// The web app's only data source: the REST API and the WebSocket feed.
// Never import core/fixtures here; DATA=live swaps the source behind the API.

import { useCallback, useEffect, useRef, useState } from 'react';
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

export type Load<T> =
  | { state: 'loading' }
  | { state: 'ready'; value: T }
  | { state: 'error'; message: string; status?: number };

/**
 * Fetch a resource and keep it fresh: it reloads whenever the event feed
 * delivers an event (debounced), on reconnect, and every `refreshMs`.
 */
export function useLive<T>(url: string | null, refreshMs = 15_000): Load<T> & { reload: () => void } {
  const [load, setLoad] = useState<Load<T>>({ state: 'loading' });
  const ctrl = useRef<AbortController | null>(null);

  const reload = useCallback(() => {
    if (!url) return;
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    getJson<T>(url, c.signal)
      .then((value) => {
        if (!c.signal.aborted) setLoad({ state: 'ready', value });
      })
      .catch((err: unknown) => {
        if (c.signal.aborted) return;
        // Keep showing the last good value on a transient error.
        setLoad((prev) =>
          prev.state === 'ready'
            ? prev
            : { state: 'error', message: err instanceof Error ? err.message : String(err), ...(err instanceof ApiError ? { status: err.status } : {}) },
        );
      });
  }, [url]);

  useEffect(() => {
    setLoad({ state: 'loading' });
    reload();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(reload, 120);
    });
    const every = setInterval(reload, refreshMs);
    return () => {
      unsub();
      clearTimeout(timer);
      clearInterval(every);
      ctrl.current?.abort();
    };
  }, [reload, refreshMs]);

  return { ...load, reload };
}
