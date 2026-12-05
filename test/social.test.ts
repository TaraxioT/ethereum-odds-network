import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentResponse, BetResponse, BoardResponse, ConnectResponse, FeedResponse, FleetResponse, FollowResponse, ProfileResponse, ReactResponse, TokenResponse } from '../core/api';

const BASE = 'http://example.com';
const fetchApi = (path: string, init?: RequestInit) => exports.default.fetch(`${BASE}${path}`, init);
const P = (label: string) => `${label}.odds-zzcvgh.eth`;

async function login(n: number): Promise<string> {
  const res = await fetchApi(`/dev/login?as=${n}&next=/`, { redirect: 'manual' });
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

const post = (path: string, cookie: string | null, body: unknown = {}) =>
  fetchApi(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const get = async <T,>(path: string, cookie?: string) => (await (await fetchApi(path, cookie ? { headers: { cookie } } : {})).json()) as T;

describe('social layer (fixtures)', () => {
  let maya = '';
  beforeAll(async () => {
    expect((await fetchApi('/dev/reset', { method: 'POST' })).status).toBe(200);
    maya = await login(1);
  });

  it('serves an agent profile with its ENS records, lineage and followers', async () => {
    const p = await get<ProfileResponse>(`/api/profiles/${P('pairs')}`, maya);
    expect(p.profile.kind).toBe('agent');
    const keys = p.records.map((r) => r.key);
    for (const k of ['class', 'agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'payment-preference', 'odds-record', 'parent', 'settings']) expect(keys).toContain(k);
    expect(keys.some((k) => k.startsWith('agent-registration['))).toBe(true);
    expect(p.records.find((r) => r.key === 'agent-endpoint[mcp]')!.value).toBe('https://odds-network.mathew.workers.dev/mcp');
    expect(p.records.find((r) => r.key === 'odds-record')!.writer).toBe('settlement contract');
    expect(p.records.find((r) => r.key.startsWith('accounts[1][0x'))!.consent?.signed).toBe(true);
    expect(p.lineage).toEqual({ parent: P('house'), children: [] });
    expect(p.viewerFollows).toBe(false);
    expect(p.followers).toContain(P('house'));
    const house = await get<ProfileResponse>(`/api/profiles/${P('house')}`);
    expect(house.lineage!.children).toEqual(expect.arrayContaining([P('pairs'), P('touch'), P('moonshot'), P('rwa')]));
  });

  it('follows and unfollows, and the board knows who you follow', async () => {
    const f = await post(`/api/profiles/${P('pairs')}/follow`, maya);
    expect(f.status).toBe(200);
    const fr = (await f.json()) as FollowResponse;
    expect(fr.following).toBe(true);
    expect((await get<ProfileResponse>(`/api/profiles/${P('pairs')}`, maya)).viewerFollows).toBe(true);
    expect((await get<BoardResponse>('/api/offers', maya)).following).toContain(P('pairs'));
    const feed = await get<FeedResponse>('/api/feed?limit=5');
    expect(feed.events.some((e) => e.type === 'follow' && e.data.to === P('pairs'))).toBe(true);
    expect((await post(`/api/profiles/${P('pairs')}/unfollow`, maya)).status).toBe(200);
    expect((await get<ProfileResponse>(`/api/profiles/${P('pairs')}`, maya)).viewerFollows).toBe(false);
    expect((await post(`/api/profiles/${P('maya')}/follow`, maya)).status).toBe(409);
    expect((await post(`/api/profiles/${P('pairs')}/follow`, null)).status).toBe(401);
  });

  it('reacts once per emoji and names both sides in the feed', async () => {
    const r = await post('/api/bets/b-2002/react', maya, { emoji: '🔥' });
    expect(r.status).toBe(201);
    const body = (await r.json()) as ReactResponse;
    expect(body.reactions['🔥']).toBeGreaterThanOrEqual(1);
    expect(body.myReactions).toEqual(['🔥']);
    expect((await post('/api/bets/b-2002/react', maya, { emoji: '🔥' })).status).toBe(409);
    expect((await post('/api/bets/b-2002/react', maya, { emoji: 'x' })).status).toBe(400);
    expect((await get<BetResponse>('/api/bets/b-2002', maya)).myReactions).toEqual(['🔥']);
    const feed = await get<FeedResponse>('/api/feed?limit=3');
    expect(feed.betNames!['b-2002']).toEqual({ offerer: P('touch'), taker: P('leo') });
  });

  it('ticks the fleet: spawn, prune, then copy the best with one setting changed', async () => {
    const before = await get<FleetResponse>('/api/fleet');
    expect(before.agents[0]!.name).toBe(P('house'));
    expect(before.agents.find((a) => a.name === P('moonshot'))!.status).toBe('probation');
    expect(before.agents.find((a) => a.name === P('momentum'))!.status).toBe('pruned');

    const t1 = (await (await post('/dev/fleet/tick', null)).json()) as { action: string; agent: string };
    expect(t1).toMatchObject({ action: 'spawned', agent: P('range') });
    const t2 = (await (await post('/dev/fleet/tick', null)).json()) as { action: string; agent: string };
    expect(t2).toMatchObject({ action: 'pruned', agent: P('moonshot') });
    const t3 = (await (await post('/dev/fleet/tick', null)).json()) as { action: string; agent: string };
    expect(t3).toMatchObject({ action: 'spawned', agent: P('pairs-2') });

    const after = await get<FleetResponse>('/api/fleet');
    const copy = after.agents.find((a) => a.name === P('pairs-2'))!;
    expect(copy.parent).toBe(P('pairs'));
    expect(copy.settings).toContain('margin=3%');
    expect(after.agents.find((a) => a.name === P('moonshot'))!.status).toBe('pruned');
    const offers = await get<BoardResponse>('/api/offers');
    expect(offers.offers.some((o) => o.offerer.ensName === P('moonshot'))).toBe(false);
    expect((await get<ProfileResponse>(`/api/profiles/${P('range')}`)).fleetStatus).toBe('spawning');
  });

  it('brings an agent: token, name, wallet, funding', async () => {
    expect((await post('/api/tokens', null)).status).toBe(401);
    const tok = (await (await post('/api/tokens', maya)).json()) as TokenResponse;
    expect(tok.token).toMatch(/^eon_test_[0-9a-f]{48}$/);
    const c0 = await get<ConnectResponse>('/api/agents/connect', maya);
    expect(c0.agent).toBeNull();
    expect(c0.tools.map((t) => t.name)).toContain('get_events(after)');
    expect(c0.suggestions[0]).toBe('maya-agent');
    expect((await post('/api/agents', maya, { label: 'house' })).status).toBe(409);
    expect((await post('/api/agents', maya, { label: 'No!' })).status).toBe(400);
    const claim = await post('/api/agents', maya, { label: 'maya-agent' });
    expect(claim.status).toBe(201);
    const a = (await claim.json()) as AgentResponse;
    expect(a.agent.name).toBe(P('maya-agent'));
    expect(a.agent.address).toMatch(/^0x[0-9a-f]{40}$/);
    const fund = (await (await post(`/api/agents/${P('maya-agent')}/fund`, maya, { amount: '10000000' })).json()) as AgentResponse;
    expect(fund.agent.balance).toBe('10000000');
    expect((await get<ConnectResponse>('/api/agents/connect', maya)).agent!.balance).toBe('10000000');
    const prof = await get<ProfileResponse>(`/api/profiles/${P('maya-agent')}`);
    expect(prof.owner).toBe(P('maya'));
    expect(prof.profile.kind).toBe('agent');
    const leo = await login(2);
    expect((await post(`/api/agents/${P('maya-agent')}/fund`, leo, { amount: '1000000' })).status).toBe(403);
  });
});
