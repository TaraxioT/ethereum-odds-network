import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const BASE = 'http://example.com';

describe('/api/health', () => {
  it('returns the health shape and never throws', { timeout: 20_000 }, async () => {
    const res = await exports.default.fetch(`${BASE}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      commit: 'test',
      data: 'fixtures',
      network: 'sepolia',
      chainId: 11155111,
      contracts: {
        oddsBook: '0x05fE7f3A2c344A7Cd706Ff992BCf0D1f2Cfa4061',
        headToHeadSource: '0x6fCf517c5Cf43Fb692Bb66023e3070F03a864777',
        atTimeSource: '0xF0bc6E79414e59Bfe0B0B616B48B31A7d70e7029',
        touchSource: '0x33319336A17971BEE32b21763584215Af2056D2E',
        ensRecordHook: '0xc16E1ABf0aC683D01D0E0A5e3e701a5b599789F9',
      },
      ensParent: 'odds-zzcvgh.eth',
    });
    expect(body.rpcBlock === null || typeof body.rpcBlock === 'number').toBe(true);
    expect(typeof body.hermes).toBe('boolean');
  });
});

describe('/admin/status', () => {
  it('is 401 without the admin token', async () => {
    const res = await exports.default.fetch(`${BASE}/admin/status`);
    expect(res.status).toBe(401);
    const wrong = await exports.default.fetch(`${BASE}/admin/status`, { headers: { authorization: 'Bearer nope' } });
    expect(wrong.status).toBe(401);
  });

  it('returns the status shape with the token', async () => {
    const res = await exports.default.fetch(`${BASE}/admin/status`, {
      headers: { authorization: 'Bearer test-admin-token' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { keeper: Record<string, unknown> };
    expect(body).toMatchObject({ data: 'fixtures', agents: [], settlements: [] });
    // In fixtures mode the keeper never runs: no alarm, no attempts.
    expect(body.keeper).toMatchObject({ enabled: false, attempts: [], pending: [], poke: { enabled: false, alarmAt: null } });
    expect(body).toHaveProperty('parties');
  });
});

describe('fixtures API', () => {
  it('serves the feed newest first', async () => {
    const res = await exports.default.fetch(`${BASE}/api/feed`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { latestSeq: number; events: Array<{ seq: number }> };
    expect(body.events.length).toBeGreaterThan(20);
    expect(body.events[0]!.seq).toBe(body.latestSeq);
    for (let i = 1; i < body.events.length; i++) expect(body.events[i]!.seq).toBeLessThan(body.events[i - 1]!.seq);
  });

  it('serves offers, a bet and a profile, and 404s unknown ids', async () => {
    const offers = (await (await exports.default.fetch(`${BASE}/api/offers`)).json()) as { offers: unknown[] };
    expect(offers.offers.length).toBeGreaterThan(0);

    const bet = await exports.default.fetch(`${BASE}/api/bets/b-2001`);
    expect(bet.status).toBe(200);
    expect(((await bet.json()) as { bet: { id: string } }).bet.id).toBe('b-2001');
    expect((await exports.default.fetch(`${BASE}/api/bets/nope`)).status).toBe(404);

    const profile = await exports.default.fetch(`${BASE}/api/profiles/house.odds-zzcvgh.eth`);
    expect(profile.status).toBe(200);
    expect((await exports.default.fetch(`${BASE}/api/profiles/nobody.eth`)).status).toBe(404);
  });

  it('404s unknown routes', async () => {
    expect((await exports.default.fetch(`${BASE}/api/nope`)).status).toBe(404);
  });
});
