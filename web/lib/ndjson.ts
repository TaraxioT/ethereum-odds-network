// Reading a money action's streamed answer (Plan 08 C, worker/live/stream.ts):
// one JSON object per line, each a TxProgress, then { result, status } or
// { error, status } last. Old-style plain JSON answers (fixtures mode, or a
// Worker that doesn't stream) are read as before.

import type { TxProgress } from '../../core/grid';
import { NDJSON, isEnd, isProgress, jsonLines, readTxStream } from '../../core/ndjson';
import { ApiError } from './api';

export { NDJSON, isEnd, isProgress, jsonLines };

/**
 * The answer of a POST that may stream: progress lines go to `onProgress`, and the
 * result (or the refusal, thrown as ApiError) comes back as from postJson.
 */
export async function readTxAnswer<T>(res: Response, onProgress?: (p: TxProgress) => void): Promise<T> {
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes(NDJSON) || !res.body) {
    const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok) throw new ApiError(res.status, body?.error ?? `${res.status} ${res.statusText}`);
    return body as T;
  }
  const end = await readTxStream(res.body, onProgress);
  if ('error' in end) throw new ApiError(end.status, end.error);
  return end.result as T;
}

/** POST JSON, asking for the streamed answer. */
export async function postTx<T>(url: string, body: unknown, onProgress?: (p: TxProgress) => void): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: `${NDJSON}, application/json` },
    body: JSON.stringify(body),
  });
  return readTxAnswer<T>(res, onProgress);
}
