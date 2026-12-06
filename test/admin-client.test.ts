// D71: the /control page reaches the admin routes only through adminCall (web/lib/admin.ts). Every request
// carries the token as `Authorization: Bearer`, and every answer comes back as one log line, never a throw.
import { describe, expect, it } from 'vitest';
import { adminCall } from '../web/lib/admin';

type Seen = { url: string; method: string; headers: Record<string, string>; body?: string };

function fakeFetch(status: number, body: unknown, seen: Seen[]) {
  return async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    seen.push({ url, method: init.method, headers: init.headers, ...(init.body !== undefined ? { body: init.body } : {}) });
    return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
}

describe('adminCall (the /control page)', () => {
  it('sends the token as a bearer header, and JSON bodies as JSON', async () => {
    const seen: Seen[] = [];
    const r = await adminCall(fakeFetch(200, { ok: true, count: 6 }, seen), '  team-token  ', 'POST', '/admin/minds/pause-all', { why: 'test' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('/admin/minds/pause-all');
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.headers.authorization).toBe('Bearer team-token');
    expect(seen[0]!.headers['content-type']).toBe('application/json');
    expect(JSON.parse(seen[0]!.body!)).toEqual({ why: 'test' });
    expect(r).toMatchObject({ ok: true, status: 200, missing: false, summary: '200 OK', body: { ok: true, count: 6 } });
  });

  it('a GET carries the header and no body', async () => {
    const seen: Seen[] = [];
    await adminCall(fakeFetch(200, { on: false }, seen), 't', 'GET', '/admin/evolution');
    expect(seen[0]!.headers).toEqual({ authorization: 'Bearer t' });
    expect(seen[0]!.body).toBeUndefined();
  });

  it('says "not available yet (404)" for a route that is not there, and names other failures', async () => {
    expect((await adminCall(fakeFetch(404, { error: 'not found' }, []), 't', 'GET', '/admin/minds')).summary).toBe('not available yet (404)');
    expect((await adminCall(fakeFetch(404, null, []), 't', 'GET', '/admin/minds')).missing).toBe(true);
    // A 404 about a name is an answer, not a missing route.
    const named = await adminCall(fakeFetch(404, { error: 'ghost is not one of the network’s agents' }, []), 't', 'POST', '/admin/minds/ghost/poke');
    expect(named).toMatchObject({ missing: false, summary: '404: ghost is not one of the network’s agents' });
    expect((await adminCall(fakeFetch(401, { error: 'unauthorized' }, []), 'bad', 'GET', '/admin/status')).summary).toBe('token refused (401)');
    expect((await adminCall(fakeFetch(409, { error: 'live only' }, []), 't', 'POST', '/admin/minds/versus/poke')).summary).toBe('409: live only');
  });

  it('never throws when the request fails', async () => {
    const r = await adminCall(
      async () => {
        throw new Error('offline');
      },
      't',
      'GET',
      '/admin/status',
    );
    expect(r).toMatchObject({ ok: false, status: 0, summary: 'no answer: offline' });
  });
});
