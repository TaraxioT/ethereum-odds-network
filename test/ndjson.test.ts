// The streamed answer of a money action (Plan 08 C): progress lines in order,
// the outcome last, the HTTP status 200 with the real one in the last line, and
// plain JSON for clients that don't ask for NDJSON.

import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { TxStreamEnd } from '../core/api';
import type { TxProgress } from '../core/grid';
import { isEnd, isProgress, jsonLines, NDJSON, readTxStream } from '../core/ndjson';
import { liveTakeOffer } from '../worker/live/actions';
import { endLine, streamed, wantsStream } from '../worker/live/stream';

const HASH = `0x${'ab'.repeat(32)}` as const;
const OP = `0x${'3f'.repeat(32)}` as const;

/** A byte stream that delivers `text` in the given chunk sizes (so lines arrive split). */
function chunked(text: string, sizes: number[]): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (at >= bytes.length) return c.close();
      const n = sizes[i++ % sizes.length]!;
      c.enqueue(bytes.slice(at, at + n));
      at += n;
    },
  });
}

async function lines(res: Response): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const l of jsonLines(res.body!)) out.push(l);
  return out;
}

describe('streamed()', () => {
  it('writes each phase as one JSON line, in order, then the result', async () => {
    const res = streamed(async (emit) => {
      emit({ phase: 'preparing', step: 1, total: 1, label: 'Take the bet' });
      emit({ phase: 'signing', step: 1, total: 1, label: 'Take the bet' });
      emit({ phase: 'sponsoring', step: 1, total: 1, label: 'Take the bet' });
      emit({ phase: 'submitted', step: 1, total: 1, label: 'Take the bet', userOpHash: OP });
      emit({ phase: 'mining', step: 1, total: 1, label: 'Take the bet', txHash: HASH });
      emit({ phase: 'confirmed', step: 1, total: 1, label: 'Take the bet', txHash: HASH, blockNumber: '12278907', gasPaid: '31000000000000' });
      return { status: 201, body: { ok: true, txHash: HASH, bet: { id: 'b-7' } } };
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain(NDJSON);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = new TextDecoder().decode(await res.arrayBuffer());
    expect(text.endsWith('\n')).toBe(true);
    const raw = text.trimEnd().split('\n');
    expect(raw).toHaveLength(7);
    const parsed = raw.map((l) => JSON.parse(l) as TxProgress | TxStreamEnd);
    expect(parsed.slice(0, 6).map((l) => (l as TxProgress).phase)).toEqual(['preparing', 'signing', 'sponsoring', 'submitted', 'mining', 'confirmed']);
    expect((parsed[3] as TxProgress).userOpHash).toBe(OP);
    expect((parsed[4] as TxProgress).txHash).toBe(HASH);
    expect(parsed[5]).toMatchObject({ blockNumber: '12278907', gasPaid: '31000000000000' });
    expect(parsed[6]).toEqual({ result: { ok: true, txHash: HASH, bet: { id: 'b-7' } }, status: 201 });
  });

  it('ends with an error line carrying the real status when refused', async () => {
    const res = streamed(async (emit) => {
      emit({ phase: 'preparing', step: 1, total: 1, label: 'Checking' });
      return { status: 409, body: { ok: false, error: 'this offer is no longer open' } };
    });
    expect(res.status).toBe(200);
    expect(await lines(res)).toEqual([{ phase: 'preparing', step: 1, total: 1, label: 'Checking' }, { error: 'this offer is no longer open', status: 409 }]);
  });

  it('turns a throw into a 502 last line, keeping the progress already sent', async () => {
    const res = streamed(async (emit) => {
      emit({ phase: 'signing', step: 1, total: 1, label: 'Side bet' });
      throw new Error('bundler unreachable');
    });
    const out = await lines(res);
    expect(out).toHaveLength(2);
    expect(isProgress(out[0] as TxProgress)).toBe(true);
    expect(out[1]).toMatchObject({ status: 502 });
    expect((out[1] as { error: string }).error).toContain('bundler unreachable');
  });
});

describe('endLine()', () => {
  it('keeps the body as the result below 400, and the error string at 400 and above', () => {
    expect(endLine({ status: 200, body: { ok: true, sign: { action: 'take' } } })).toEqual({ result: { ok: true, sign: { action: 'take' } }, status: 200 });
    expect(endLine({ status: 401, body: { ok: false, error: 'sign in first' } })).toEqual({ error: 'sign in first', status: 401 });
    expect(endLine({ status: 500, body: null })).toEqual({ error: 'failed (500)', status: 500 });
  });
});

describe('reading the stream', () => {
  const stream = [
    { phase: 'preparing', step: 1, total: 1, label: 'Checking' },
    { phase: 'mining', step: 1, total: 1, label: 'Side bet', txHash: HASH },
    { result: { ok: true, txHash: HASH }, status: 201 },
  ]
    .map((l) => JSON.stringify(l))
    .join('\n');

  it('joins lines split across chunks and hands progress over in order', async () => {
    for (const sizes of [[1], [3, 7], [17], [stream.length]]) {
      const seen: string[] = [];
      const end = await readTxStream(chunked(`${stream}\n`, sizes), (p) => seen.push(p.phase));
      expect(seen).toEqual(['preparing', 'mining']);
      expect(end).toEqual({ result: { ok: true, txHash: HASH }, status: 201 });
    }
  });

  it('reads a last line with no trailing newline, and several lines in one chunk', async () => {
    const end = await readTxStream(chunked(stream, [stream.length]));
    expect(isEnd(end)).toBe(true);
    expect(end).toMatchObject({ status: 201 });
  });

  it('says so when the stream stops before its last line', async () => {
    const cut = stream.slice(0, stream.lastIndexOf('\n'));
    expect(await readTxStream(chunked(cut, [5]))).toEqual({ error: 'the answer ended before the result', status: 502 });
  });
});

describe('a live action over HTTP', () => {
  const take = (accept?: string) =>
    liveTakeOffer(
      new Request('http://example.com/api/offers/o-1/take', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(accept ? { accept } : {}) },
        body: JSON.stringify({ amount: '1000000' }),
      }),
      env,
      'o-1',
    );

  it('asks for the stream only when the Accept header names NDJSON', () => {
    expect(wantsStream(new Request('http://x', { headers: { accept: `${NDJSON}, application/json` } }))).toBe(true);
    expect(wantsStream(new Request('http://x', { headers: { accept: 'application/json' } }))).toBe(false);
    expect(wantsStream(new Request('http://x'))).toBe(false);
  });

  it('streams a refusal as one end line with the real status', async () => {
    const res = await take(`${NDJSON}, application/json`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain(NDJSON);
    const out = await lines(res);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ status: 401 });
    expect(typeof (out[0] as { error: unknown }).error).toBe('string');
  });

  it('still answers plain JSON with the real status to a client that asks for JSON', async () => {
    const res = await take('application/json');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toMatchObject({ ok: false });
  });
});
