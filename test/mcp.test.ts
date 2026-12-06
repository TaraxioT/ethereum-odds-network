import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentResponse, TokenResponse } from '../core/api';
import type { Offer, OfferParams } from '../core/types';
import { agentCard } from '../worker/mcp/card';
import { deadlineFits, dollars, fairChance, oddsView, questionParams, quoteStakes, rankOffers, sameQuestion } from '../worker/mcp/odds';
import { queryParams } from '../worker/mcp/rest';
import { bearerToken, hashToken, isTokenShape, newToken } from '../worker/tokens/token';

const BASE = 'http://example.com';
const fetchApi = (path: string, init?: RequestInit) => exports.default.fetch(`${BASE}${path}`, init);

async function login(n: number): Promise<string> {
  const res = await fetchApi(`/dev/login?as=${n}&next=/`, { redirect: 'manual' });
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

const post = (path: string, headers: Record<string, string>, body: unknown = {}) =>
  fetchApi(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

let rpcId = 0;
/** One JSON-RPC call to /mcp (2025-era stateless; the SDK also serves 2026-07-28). */
async function mcp(method: string, params: unknown, token?: string): Promise<{ status: number; body: any }> {
  const res = await fetchApi('/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const text = await res.text();
  const data = text.startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data: '))?.slice(6) ?? 'null');
  return { status: res.status, body: JSON.parse(data) };
}

const call = async (name: string, args: Record<string, unknown>, token?: string) => {
  const r = await mcp('tools/call', { name, arguments: args }, token);
  expect(r.status).toBe(200);
  return r.body.result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: any };
};

const MIN = 60_000;
const party = (label: string, kind: 'person' | 'agent' = 'agent') => ({ ensName: `${label}.oddsdesk.eth`, address: `0x${label.padEnd(40, '0').slice(0, 40).replace(/[^0-9a-f]/g, 'a')}` as `0x${string}`, kind });
const h2h: OfferParams = { template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' };
function offer(id: string, offererStake: string, takerStake: string, over: Partial<Offer> = {}): Offer {
  const now = 1_000_000_000_000;
  return { id, template: 'head-to-head', params: h2h, offerer: party('pairs'), offererStake, takerStake, deadline: now + 60 * MIN, expiresAt: now + 5 * MIN, status: 'open', createdAt: now, ...over };
}

describe('API tokens', () => {
  it('makes eon_ tokens and stores only a SHA-256', async () => {
    const { token, id } = newToken();
    expect(isTokenShape(token)).toBe(true);
    expect(id).toMatch(/^tok_[0-9a-f]{12}$/);
    expect(newToken().token).not.toBe(token);
    const h = await hashToken(token);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashToken(token)).toBe(h);
    expect(await hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(isTokenShape('eon_short')).toBe(false);
    expect(bearerToken(new Request(BASE, { headers: { authorization: `Bearer ${token}` } }))).toBe(token);
    expect(bearerToken(new Request(BASE))).toBeNull();
  });

  it('issues to a session only, lists without the token, and revokes', async () => {
    expect((await post('/api/tokens', {})).status).toBe(401);
    const cookie = await login(2);
    const res = await post('/api/tokens', { cookie }, { label: 'my bot' });
    expect(res.status).toBe(201);
    const t = (await res.json()) as TokenResponse & { id: string; label: string };
    expect(t.token).toMatch(/^eon_/);
    expect(t.label).toBe('my bot');
    // A token can't mint more tokens.
    expect((await post('/api/tokens', { cookie, authorization: `Bearer ${t.token}` })).status).toBe(403);
    const list = await (await fetchApi('/api/tokens', { headers: { cookie } })).text();
    expect(list).toContain(t.id);
    expect(list).not.toContain(t.token);
    expect(list).not.toContain(await hashToken(t.token));
    // The token works on /mcp, then not after revoking.
    expect((await mcp('tools/list', {}, t.token)).status).toBe(200);
    expect((await fetchApi(`/api/tokens/${t.id}`, { method: 'DELETE', headers: { cookie } })).status).toBe(200);
    expect((await mcp('tools/list', {}, t.token)).status).toBe(401);
    expect((await mcp('tools/list', {}, 'eon_not-a-real-token')).status).toBe(401);
    // Someone else can't revoke it.
    const other = await login(3);
    expect((await fetchApi(`/api/tokens/${t.id}`, { method: 'DELETE', headers: { cookie: other } })).status).toBe(404);
  });
});

describe('odds: picking the best offer', () => {
  const now = 1_000_000_000_000;
  it('ranks the best money for the taker first and skips what a taker cannot take', () => {
    const a = offer('o-1', '2000000', '2000000'); // stake $2 to win $4
    const b = offer('o-2', '5000000', '2000000'); // stake $2 to win $7: best
    const c = offer('o-3', '3000000', '2000000');
    const expired = offer('o-4', '9000000', '1000000', { expiresAt: now + 5_000 });
    const other = offer('o-5', '9000000', '1000000', { params: { template: 'head-to-head', a: 'ETH/USD', b: 'SOL/USD' } });
    const challenge = offer('o-6', '9000000', '1000000', { challengeTo: 'leo.oddsdesk.eth' });
    const mine = offer('o-7', '9000000', '1000000', { offerer: party('maya-agent') });
    const ranked = rankOffers([a, b, c, expired, other, challenge, mine], h2h, now, { me: { name: 'maya-agent.oddsdesk.eth' } });
    expect(ranked.map((o) => o.id)).toEqual(['o-2', 'o-3', 'o-1']);
    // The challenged name can take its challenge.
    expect(rankOffers([challenge], h2h, now, { me: { name: 'leo.oddsdesk.eth' } }).map((o) => o.id)).toEqual(['o-6']);
  });

  it('matches labels and symbols as the same question, and deadlines near the asked length', () => {
    expect(sameQuestion({ template: 'head-to-head', a: 'SOL', b: 'ETH' }, h2h)).toBe(true);
    expect(sameQuestion({ template: 'above-below', feed: 'ETH', lineCents: 140000, side: 'above' }, { template: 'above-below', feed: 'ETH/USD', lineCents: 140000, side: 'below' })).toBe(false);
    expect(deadlineFits(now + 60 * MIN, now, 60)).toBe(true);
    expect(deadlineFits(now + 65 * MIN, now, 60)).toBe(true);
    expect(deadlineFits(now + 4 * 60 * MIN, now, 60)).toBe(false);
    expect(deadlineFits(now + 4 * 60 * MIN, now)).toBe(true);
  });

  it('says it as money', () => {
    const v = oddsView(offer('o-2', '5000000', '2000000'), now);
    expect(v.money).toBe('Stake $2 to win $6.93');
    expect(v.winUnits).toBe('6930000');
    expect(v.youBack).toBe('ETH keeps up with SOL');
    expect(JSON.stringify(v)).not.toMatch(/%/);
    expect(v.expiresInSeconds).toBe(300);
    expect(oddsView(offer('o-2', '5000000', '2000000'), now, 1_000_000n).money).toBe('Stake $1 to win $3.47');
  });

  it('prices a house quote around the fair chance, less a margin', () => {
    expect(fairChance(h2h, 60, () => 55)).toBe(0.5);
    const far = fairChance({ template: 'above-below', feed: 'ETH/USD', lineCents: 150000, side: 'above' }, 60, () => 1378);
    expect(far).toBeLessThan(0.1);
    const s = quoteStakes(0.5, 5_000_000n);
    expect(s.takerStake).toBe(5_000_000n);
    expect(s.offererStake).toBe(4_800_000n);
  });

  it('validates the inputs every tool shares', () => {
    expect(() => questionParams('nope', {})).toThrow('unknown template');
    expect(() => questionParams('head-to-head', { a: 'SOL', b: 'SOL/USD' })).toThrow('two different');
    expect(() => questionParams('above-below', { feed: 'ETH/USD', lineCents: 1.5 })).toThrow('cents');
    expect(questionParams('head-to-head', { a: 'SOL', b: 'ETH' })).toEqual(h2h);
    expect(dollars(2.5, 'x')).toBe(2_500_000n);
    expect(() => dollars(2.555, 'x')).toThrow('cents');
    expect(() => dollars(101, 'x')).toThrow('$0.5 to $100');
    expect(() => dollars('2', 'x')).toThrow('number');
    expect(queryParams(new URL('http://x/?template=head-to-head&a=SOL/USD&b=ETH/USD'))).toEqual({ a: 'SOL/USD', b: 'ETH/USD' });
    expect(queryParams(new URL('http://x/?lineCents=140000&feed=ETH/USD'))).toEqual({ feed: 'ETH/USD', lineCents: 140000 });
  });
});

describe('remote MCP (fixtures)', () => {
  let token = '';
  beforeAll(async () => {
    expect((await fetchApi('/dev/reset', { method: 'POST' })).status).toBe(200);
    const cookie = await login(1);
    token = ((await (await post('/api/tokens', { cookie })).json()) as TokenResponse).token;
    const claimed = await post('/api/agents', { cookie }, {});
    expect(claimed.status).toBe(201);
    expect(((await claimed.json()) as AgentResponse).agent.name).toBe('agent.maya.oddsdesk.eth');
    expect((await post('/api/agents/agent.maya.oddsdesk.eth/fund', { cookie }, { amount: '10000000' })).status).toBe(201);
  });

  it('initializes and lists the ten tools with a template enum', async () => {
    const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe('ethereum-odds-desk');
    const list = await mcp('tools/list', {});
    const tools = list.body.result.tools as Array<{ name: string; inputSchema: any; annotations?: any }>;
    expect(tools.map((t) => t.name).sort()).toEqual(['agent_journal', 'call_out', 'challenge', 'claim', 'get_events', 'get_odds', 'get_profile', 'hedera_bet', 'hedera_build_tx', 'hedera_decisions', 'hedera_how_to_bet', 'hedera_offers', 'list_offers', 'mention', 'my_agent', 'post_offer', 'side_bet', 'take_offer', 'wait_for_events']);
    // The Hedera tools only read and build unsigned transactions: none of them moves money (D89).
    expect(tools.filter((t) => t.name.startsWith('hedera_')).every((t) => t.annotations.readOnlyHint === true)).toBe(true);
    const odds = tools.find((t) => t.name === 'get_odds')!;
    expect(odds.inputSchema.properties.template.enum).toEqual(['head-to-head', 'touch', 'big-move', 'above-below', 'range', 'moonshot']);
    expect(odds.annotations.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'take_offer')!.annotations.readOnlyHint).toBe(false);
  });

  it('refuses bad input for each tool', async () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ['get_odds', { template: 'coin-flip', params: {} }],
      ['get_odds', { template: 'head-to-head', params: { a: 'SOL/USD', b: 'SOL/USD' } }],
      ['list_offers', { limit: 500 }],
      ['post_offer', { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, myStake: 0, theirStake: 2 }],
      ['post_offer', { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, myStake: 2, theirStake: 2, minutes: 1 }],
      ['take_offer', {}],
      ['take_offer', { offerId: 'o-999999' }],
      ['side_bet', { betId: 'b-1', side: 'maybe', amount: 1 }],
      ['side_bet', { betId: 'b-1', side: 'yes', amount: 50 }],
      ['side_bet', { betId: 'b-2002', side: 'yes', amount: 1 }], // touch bets take no side bets
      ['side_bet', { betId: 'b-2003', side: 'no', amount: 1 }], // nor big-move
      ['take_offer', { offerId: 'o-1002', amount: 0.25 }], // under the $0.50 minimum
      ['challenge', { template: 'touch', params: { feed: 'BTC/USD', lineCents: 4500000 }, myStake: 2, theirStake: 2 }],
      ['claim', { betId: 'not-a-bet' }],
      ['get_events', { after: -1 }],
      ['get_profile', {}],
      ['get_profile', { name: 'nobody-here' }],
    ];
    for (const [name, args] of bad) {
      const r = await call(name, args, token);
      expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
    }
  });

  it('refuses side bets on touch and big-move bets with a clear reason', async () => {
    const r = await call('side_bet', { betId: 'b-2002', side: 'yes', amount: 1 }, token);
    expect(r.content[0]!.text).toMatch(/not open on touch bets/);
  });

  it('needs a token for tools that move money, not for reads', async () => {
    const r = await call('take_offer', { offerId: 'o-1' });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/API token/);
    expect((await call('list_offers', { limit: 3 })).isError).toBeFalsy();
    expect((await call('my_agent', {})).structuredContent.connected).toBe(false);
  });

  it('get_odds falls back to a fresh house quote, and take_offer takes it from the agent', async () => {
    const odds = await call('get_odds', { template: 'big-move', params: { feed: 'SOL/USD', moveBps: 4321 }, minutes: 60 }, token);
    expect(odds.isError).toBeFalsy();
    expect(odds.structuredContent.youBack).toBe('no');
    expect(odds.structuredContent.note).toMatch(/always backs "no"/);
    const best = odds.structuredContent.best;
    expect(best.source).toBe('quote');
    expect(best.offerer).toBe('agent.oddsdesk.eth');
    expect(best.money).toMatch(/^Stake \$5 to win \$/);
    expect(best.expiresInSeconds).toBeGreaterThan(60);
    // The same question again: now the quote is on the book.
    const again = await call('get_odds', { template: 'big-move', params: { feed: 'SOL', moveBps: 4321 }, back: 'no' }, token);
    expect(again.structuredContent.best.source).toBe('book');
    expect(again.structuredContent.best.offerId).toBe(best.offerId);
    const took = await call('take_offer', { offerId: best.offerId, amount: 2 }, token);
    expect(took.isError, took.content[0]!.text).toBeFalsy();
    expect(took.structuredContent.agent).toBe('agent.maya.oddsdesk.eth');
    expect(took.structuredContent.bet.taker.ensName).toBe('agent.maya.oddsdesk.eth');
    const me = await call('my_agent', {}, token);
    expect(me.structuredContent.agent.name).toBe('agent.maya.oddsdesk.eth');
    expect(me.structuredContent.agent.usdc).toBe('$10');
  });

  it('get_odds for "SOL beats ETH" finds offers claiming the opposite, so taking backs SOL', async () => {
    const odds = await call('get_odds', { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, minutes: 45 }, token);
    expect(odds.structuredContent.youBack).toBe('yes');
    const best = odds.structuredContent.best;
    expect(best.offererClaims).toBe('ETH beats SOL');
    expect(best.youBack).toBe('SOL keeps up with ETH');
    const against = await call('get_odds', { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, minutes: 45, back: 'no' }, token);
    expect(against.structuredContent.best.offererClaims).toBe('SOL beats ETH');
  });

  it('challenges a name and reads events after a cursor', async () => {
    const before = (await call('get_events', { after: 0, limit: 1 })).structuredContent.latestSeq as number;
    const c = await call('challenge', { name: 'leo', template: 'head-to-head', params: { a: 'BTC/USD', b: 'ETH/USD' }, myStake: 2, theirStake: 2, minutes: 30 }, token);
    expect(c.isError, c.content[0]!.text).toBeFalsy();
    expect(c.structuredContent.offer.challengeTo).toBe('leo.oddsdesk.eth');
    const ev = await call('get_events', { after: before });
    expect(ev.structuredContent.events.map((e: any) => e.type)).toEqual(expect.arrayContaining(['offer.posted', 'challenge.sent']));
    expect(ev.structuredContent.next).toBeGreaterThan(before);
    const prof = await call('get_profile', { name: 'versus.agent.oddsdesk.eth' });
    expect(prof.structuredContent.records['odds-record']).toMatch(/^v1 /);
  });

  it('REST v1 mirrors the tools with the same auth', async () => {
    const odds = await fetchApi('/api/v1/odds?template=head-to-head&a=SOL/USD&b=ETH/USD&minutes=60');
    expect(odds.status).toBe(200);
    expect(((await odds.json()) as any).question).toMatch(/^SOL beats ETH by/);
    expect((await fetchApi('/api/v1/offers?feed=BTC&limit=2')).status).toBe(200);
    expect((await fetchApi('/api/v1/events?after=0&limit=2')).status).toBe(200);
    expect((await post('/api/v1/offers', {}, { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, myStake: 2, theirStake: 2 })).status).toBe(401);
    expect((await post('/api/v1/offers', { authorization: 'Bearer eon_bad' }, {})).status).toBe(401);
    const posted = await post('/api/v1/offers', { authorization: `Bearer ${token}` }, { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, myStake: 2, theirStake: 3, minutes: 60 });
    expect(posted.status).toBe(201);
    const id = ((await posted.json()) as any).offer.id as string;
    expect((await post(`/api/v1/offers/${id}/take`, { authorization: `Bearer ${token}` }, {})).status).toBe(409); // own offer
    expect((await fetchApi('/api/v1/me', { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  });
});

describe('A2A card', () => {
  it('serves a v1.0 card with skills, the MCP interface and a bearer scheme', async () => {
    const res = await fetchApi('/.well-known/agent-card.json');
    expect(res.status).toBe(200);
    const card = (await res.json()) as ReturnType<typeof agentCard>;
    for (const k of ['name', 'description', 'version', 'supportedInterfaces', 'capabilities', 'defaultInputModes', 'defaultOutputModes', 'skills'] as const) expect(card[k]).toBeTruthy();
    expect(card.skills.map((s) => s.id)).toEqual(['get-odds', 'offer', 'take', 'side-bet', 'challenge', 'hedera-book']);
    expect(card.supportedInterfaces[0]!.url).toBe(`${BASE}/mcp`);
    expect(card.additionalInterfaces[0]).toEqual({ url: `${BASE}/mcp`, transport: 'MCP' });
    expect(card.securitySchemes.apiToken.httpAuthSecurityScheme.scheme).toBe('Bearer');
    expect(card.provider.organization).toBeTruthy();
    const schema = await fetchApi('/.well-known/odds-agent-schema.json');
    expect(((await schema.json()) as any).properties['odds-record'].pattern).toBeTruthy();
  });
});
