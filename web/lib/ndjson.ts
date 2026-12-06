// Reading a money action's streamed answer (Plan 08 C, worker/live/stream.ts):
// one JSON object per line, each a TxProgress, then { result, status } or
// { error, status } last. Old-style plain JSON answers (fixtures mode, or a
// Worker that doesn't stream) are read as before.

import type { TxStreamEnd, TxStreamLine } from '../../core/api';
import type { TxProgress } from '../../core/grid';
import { ApiError } from './api';

export const NDJSON = 'application/x-ndjson';

export const isProgress = (l: TxStreamLine): l is TxProgress => typeof (l as TxProgress).phase === 'string';
export const isEnd = (l: TxStreamLine): l is TxStreamEnd => 'status' in l && ('result' in l || 'error' in l);

/** Split a text chunk stream into JSON lines (a line may arrive in pieces). */
export async function* jsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    buf += done ? dec.decode() : dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield JSON.parse(line) as unknown;
    }
    if (done) break;
  }
  const rest = buf.trim();
  if (rest) yield JSON.parse(rest) as unknown;
}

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
  for await (const raw of jsonLines(res.body)) {
    const line = raw as TxStreamLine;
    if (isEnd(line)) {
      if ('error' in line) throw new ApiError(line.status, line.error);
      return line.result as T;
    }
    if (isProgress(line)) onProgress?.(line);
  }
  throw new ApiError(502, 'the answer ended before the result');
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
