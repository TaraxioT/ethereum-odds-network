// The streamed answer of a money action (Plan 08 C), shared by the Worker that
// writes it (worker/live/stream.ts) and the browser that reads it
// (web/lib/ndjson.ts): one JSON object per line, each a TxProgress, then
// { result, status } or { error, status } last.

import type { TxStreamEnd, TxStreamLine } from './api';
import type { TxProgress } from './grid';

export const NDJSON = 'application/x-ndjson';

export const isProgress = (l: TxStreamLine): l is TxProgress => typeof (l as TxProgress).phase === 'string';
export const isEnd = (l: TxStreamLine): l is TxStreamEnd => typeof l === 'object' && l !== null && 'status' in l && ('result' in l || 'error' in l);

/** Split a byte stream into parsed JSON lines (a line may arrive in pieces, or several in one chunk). */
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
 * Read a streamed answer to its end: each progress line goes to `onProgress` in order, and the
 * last line ({ result, status } or { error, status }) is returned. A stream that stops before
 * its last line ends as a 502 error.
 */
export async function readTxStream(body: ReadableStream<Uint8Array>, onProgress?: (p: TxProgress) => void): Promise<TxStreamEnd> {
  for await (const raw of jsonLines(body)) {
    const line = raw as TxStreamLine;
    if (isEnd(line)) return line;
    if (isProgress(line)) onProgress?.(line);
  }
  return { error: 'the answer ended before the result', status: 502 };
}
