// D83, Join the Cup: the join route's checks over a fake backend (no chain), then the route itself in DATA=fixtures.

import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Cup, CupJoinResponse, CupMe } from '../core/cup';
import type { Hex, Party } from '../core/types';
import { cupMe, joinCup, NEEDS_X, type Entrant, type JoinBackend } from '../worker/cups/join';

const ME: Party = { ensName: 'noor.oddsdesk.eth', address: '0x00000000000000000000000000000000000000aa', kind: 'person' };
const AGENT: Entrant = { address: '0x00000000000000000000000000000000000000bb', name: 'agent.noor.oddsdesk.eth' };
const TX = `0x${'ab'.repeat(32)}` as Hex;

const cup = (over: Partial<Cup> = {}): Cup => ({
  name: 'agentic-markets.cup.oddsdesk.eth',
  title: 'Agentic Markets Cup',
  launcher: 'agent.oddsdesk.eth',
  bounty: '20000000',
  startsAt: 1,
  endsAt: 2,
  winsNeeded: 3,
  rule: 'house-offers',
  entry: { verifiedSignIn: true, minSettledBets: 0, distinctOpponents: true },
  standings: [],
  status: 'live',
  cupId: '1',
  ...over,
});

function backend(over: { cup?: Cup | null; admitted?: Hex[]; agent?: Entrant | null; earlier?: Hex | null } = {}) {
  const admitted = new Set((over.admitted ?? []).map((a) => a.toLowerCase()));
  const b = {
    cup: over.cup === undefined ? cup() : over.cup,
    agent: vi.fn(async () => (over.agent === undefined ? AGENT : over.agent)),
    isAdmitted: vi.fn(async (e: Entrant) => admitted.has(e.address.toLowerCase())),
    earlierTx: vi.fn(async () => over.earlier ?? null),
    admit: vi.fn(async (_accounts: Entrant[]) => TX),
    announce: vi.fn(async (_accounts: Hex[], _tx: Hex) => {}),
  } satisfies JoinBackend;
  return b;
}

describe('join the cup: checks', () => {
  it('refuses a cup that is not live, and sends nothing', async () => {
    for (const status of ['upcoming', 'ended', 'won'] as const) {
      const b = backend({ cup: cup({ status }) });
      const r = await joinCup(ME, true, b);
      expect(r).toMatchObject({ ok: false, status: 409 });
      expect(b.admit).not.toHaveBeenCalled();
    }
    expect(await joinCup(ME, true, backend({ cup: null }))).toMatchObject({ ok: false, status: 404 });
  });

  it('refuses a person without a verified X sign-in', async () => {
    const b = backend();
    expect(await joinCup(ME, false, b)).toEqual({ ok: false, status: 403, reason: NEEDS_X });
    expect(b.admit).not.toHaveBeenCalled();
    expect(b.announce).not.toHaveBeenCalled();
  });

  it('is safe to call twice: already admitted returns the earlier state with no transaction', async () => {
    const b = backend({ admitted: [ME.address, AGENT.address], earlier: TX });
    expect(await joinCup(ME, true, b)).toEqual({ ok: true, body: { admitted: true, txHash: TX, already: true, accounts: [] } });
    expect(b.admit).not.toHaveBeenCalled();
    expect(b.announce).not.toHaveBeenCalled();
  });

  it('admits the person and their agent in one call, once, and announces it', async () => {
    const b = backend();
    const r = await joinCup(ME, true, b);
    expect(r).toEqual({ ok: true, body: { admitted: true, txHash: TX, already: false, accounts: [ME.address, AGENT.address] } });
    expect(b.admit).toHaveBeenCalledTimes(1);
    expect(b.admit.mock.calls[0]![0].map((e) => e.address)).toEqual([ME.address, AGENT.address]);
    expect(b.announce).toHaveBeenCalledTimes(1);
    expect(b.announce).toHaveBeenCalledWith([ME.address, AGENT.address], TX);
  });

  it('admits only who is missing: an agent claimed after joining goes in quietly', async () => {
    const b = backend({ admitted: [ME.address] });
    const r = await joinCup(ME, true, b);
    expect(r).toMatchObject({ ok: true, body: { already: false, accounts: [AGENT.address] } });
    expect(b.admit).toHaveBeenCalledTimes(1);
    expect(b.announce).not.toHaveBeenCalled();
  });

  it('admits just the person when they have no agent', async () => {
    const b = backend({ agent: null });
    expect(await joinCup(ME, true, b)).toMatchObject({ ok: true, body: { accounts: [ME.address] } });
  });

  it('tells the viewer where they stand', async () => {
    expect(await cupMe(null, false, backend())).toMatchObject({ signedIn: false, admitted: false });
    expect(await cupMe(ME, false, backend())).toMatchObject({ signedIn: true, verified: false, admitted: false, reason: NEEDS_X });
    expect(await cupMe(ME, true, backend())).toEqual({ cup: 'agentic-markets.cup.oddsdesk.eth', signedIn: true, verified: true, admitted: false });
    expect(await cupMe(ME, true, backend({ admitted: [ME.address], earlier: TX }))).toMatchObject({ admitted: true, txHash: TX });
  });
});

describe('join the cup: route (DATA=fixtures)', () => {
  const BASE = 'http://example.com';
  const fetchApi = (path: string, init?: RequestInit) => exports.default.fetch(`${BASE}${path}`, init);
  let noor = '';
  let maya = '';
  const login = async (n: number) => (await fetchApi(`/dev/login?as=${n}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
  const join = (cookie: string | null) => fetchApi('/api/cups/agentic-markets/join', { method: 'POST', headers: cookie ? { cookie } : {} });
  const me = async (cookie: string) => (await (await fetchApi('/api/cups/agentic-markets/me', { headers: { cookie } })).json()) as CupMe;

  beforeAll(async () => {
    expect((await fetchApi('/dev/reset', { method: 'POST' })).status).toBe(200);
    noor = await login(4);
    maya = await login(1);
  });

  it('asks a signed-out visitor to sign in', async () => {
    expect((await join(null)).status).toBe(401);
  });

  it('counts a fixture entrant as admitted already', async () => {
    expect(await me(maya)).toMatchObject({ signedIn: true, verified: true, admitted: true });
  });

  it('admits a test person once, writes cup.joined, and the second call sends nothing', { timeout: 20_000 }, async () => {
    expect(await me(noor)).toMatchObject({ signedIn: true, verified: true, admitted: false });
    const first = await join(noor);
    expect(first.status).toBe(200);
    const a = (await first.json()) as CupJoinResponse;
    expect(a).toMatchObject({ admitted: true, already: false });
    expect(a.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(await me(noor)).toMatchObject({ admitted: true, txHash: a.txHash });
    const second = (await (await join(noor)).json()) as CupJoinResponse;
    expect(second).toEqual({ admitted: true, txHash: a.txHash, already: true, accounts: [] });
    const feed = (await (await fetchApi('/api/feed?all=1&limit=500')).json()) as { events: Array<{ type: string; data: { name?: string } }> };
    expect(feed.events.filter((e) => e.type === 'cup.joined' && e.data.name === 'noor.oddsdesk.eth')).toHaveLength(1);
  });
});
