// A money action's answer as it happens (Plan 08 C): when the request accepts
// `application/x-ndjson`, the answer is one JSON object per line, each a real
// TxProgress phase from the sender (preparing, signing, sponsoring, submitted
// with the user-operation hash, mining with the transaction hash, confirmed
// with the block and the gas the sponsor paid), and the outcome last:
//
//   {"phase":"preparing","step":1,"total":1,"label":"Take the bet","at":…}
//   {"phase":"signing",…}
//   …
//   {"result":{"ok":true,"txHash":"0x…","bet":{"id":"b-…"}},"status":201}
//
// or, when it was refused, {"error":"this offer is no longer open","status":409}
// last. The HTTP status is 200 once the stream starts; the real one is in the
// last line. Clients that ask for `application/json` get the plain answer.

import type { TxStreamEnd } from '../../core/api';
import type { TxProgress } from '../../core/grid';
import { NDJSON } from '../../core/ndjson';

export { NDJSON };

/** True when the client asked for the streamed answer. */
export function wantsStream(request: Request): boolean {
  return (request.headers.get('accept') ?? '').toLowerCase().includes(NDJSON);
}

/** What an action ends with: a status and a JSON body (an error body has `error`). */
export interface Outcome {
  status: number;
  body: unknown;
}

/** The last line for an outcome. */
export function endLine(out: Outcome): TxStreamEnd {
  if (out.status < 400) return { result: out.body, status: out.status };
  const b = out.body as { error?: unknown } | null;
  return { error: typeof b?.error === 'string' ? b.error : `failed (${out.status})`, status: out.status };
}

/**
 * Answer with NDJSON: `run` reports progress through `emit` while it works and returns the outcome,
 * which is written last. A throw from `run` ends the stream with a 502 line. Lines are written in order.
 */
export function streamed(run: (emit: (p: TxProgress) => void) => Promise<Outcome>): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  let chain: Promise<void> = Promise.resolve();
  let open = true;
  const write = (obj: unknown): Promise<void> => {
    chain = chain.then(async () => {
      if (!open) return;
      try {
        await writer.write(enc.encode(`${JSON.stringify(obj)}\n`));
      } catch {
        open = false; // the client went away; keep running, stop writing
      }
    });
    return chain;
  };
  void (async () => {
    let out: Outcome;
    try {
      out = await run((p) => void write(p));
    } catch (err) {
      out = { status: 502, body: { ok: false, error: `that did not go through: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` } };
    }
    await write(endLine(out));
    await chain;
    if (open) await writer.close().catch(() => undefined);
  })();
  return new Response(readable, {
    status: 200,
    headers: { 'content-type': `${NDJSON}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}
