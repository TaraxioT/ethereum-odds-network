// One MCP server per agent, routed by ENS name (/mcp/<name>), its A2A card, delivery of callouts
// and mentions to agent-endpoint[a2a], and the guard on outside endpoints. Fixtures resolve names
// through the fixture ENS records; agent names are read from /api/fleet so the tests don't depend
// on what the fixture agents are called.
import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FleetResponse, TokenResponse } from '../core/api';
import { agentCardUrl, agentMcpUrl } from '../core/network';
import { allowDelivery, a2aMessage, isOwnEndpoint, jsonRpcUrlOf } from '../worker/a2a/deliver';
import { checkPublicHttpsUrl } from '../worker/a2a/guard';
import { qualifyName } from '../worker/agents/resolve';
import { decodeAccounts, decodePreference, signInHelp } from '../worker/mcp/agent';
import { agentMcpName, bypassProvider } from '../worker/oauth/provider';

const HTTP = 'http://example.com';
const HTTPS = 'https://example.com';
const at = (base: string, path: string, init?: RequestInit) => exports.default.fetch(`${base}${path}`, { redirect: 'manual', ...init });

async function login(base: string, n: number): Promise<string> {
  const res = await at(base, `/dev/login?as=${n}&next=/`);
  return res.headers.getSetCookie()[0]!.split(';')[0]!;
}
const post = (base: string, path: string, headers: Record<string, string>, body: unknown = {}) =>
  at(base, path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** One of the desk's fixture agents that has a profile (its ENS records), whatever the fixtures call it. */
async function pickDesk(base: string): Promise<string> {
  const fleet = (await (await at(base, '/api/fleet')).json()) as FleetResponse;
  const people = (await (await at(base, '/api/people')).json()) as { people: Array<{ name: string; kind: string }> };
  const names = [...fleet.agents.filter((a) => a.status !== 'pruned').map((a) => a.name), ...people.people.filter((p) => p.kind === 'agent').map((p) => p.name)];
  for (const n of names) {
    const res = await at(base, `/api/profiles/${n}`);
    if (res.ok && !((await res.json()) as { owner?: string }).owner) return n;
  }
  throw new Error('no fixture agent with a profile');
}

let rpcId = 0;
async function rpc(base: string, path: string, method: string, params: unknown, token?: string): Promise<{ status: number; headers: Headers; body: any }> {
  const res = await at(base, path, {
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
  return { status: res.status, headers: res.headers, body: data ? JSON.parse(data) : null };
}

async function tool(base: string, name: string, toolName: string, args: Record<string, unknown>, token?: string) {
  const r = await rpc(base, `/mcp/${name}`, 'tools/call', { name: toolName, arguments: args }, token);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: any };
}

describe('the private-host guard', () => {
  it('accepts public https hostnames only', () => {
    expect(checkPublicHttpsUrl('https://agents.example.org/a2a/card.json').ok).toBe(true);
    expect(checkPublicHttpsUrl('https://agents.example.org:443/x').ok).toBe(true);
    for (const bad of [
      'http://agents.example.org/card.json',
      'ftp://agents.example.org/',
      'https://localhost/x',
      'https://foo.localhost/x',
      'https://printer.local/x',
      'https://db.internal/x',
      'https://intranet/x',
      'https://127.0.0.1/x',
      'https://10.1.2.3/x',
      'https://169.254.169.254/latest/meta-data',
      'https://172.16.0.1/x',
      'https://172.31.255.255/x',
      'https://192.168.1.1/x',
      'https://100.64.0.1/x',
      'https://0.0.0.0/x',
      'https://8.8.8.8/x', // IP literals are refused outright
      'https://[::1]/x',
      'https://[fc00::1]/x',
      'https://[fd12:3456::1]/x',
      'https://[fe80::1]/x',
      'https://[::ffff:127.0.0.1]/x',
      'https://2130706433/x',
      'https://0x7f.0.0.1/x',
      'https://user:pw@agents.example.org/x',
      'https://agents.example.org:8443/x',
      'not a url',
    ]) {
      expect(checkPublicHttpsUrl(bad).ok, bad).toBe(false);
    }
    expect(checkPublicHttpsUrl('https://172.32.0.1/x').ok).toBe(false); // still an IP literal
  });

  it('finds the JSON-RPC interface on v1.0 and v0.3 cards, and none on an MCP-only card', () => {
    expect(jsonRpcUrlOf({ supportedInterfaces: [{ url: 'https://a.example/mcp', protocolBinding: 'https://modelcontextprotocol.io/x' }, { url: 'https://a.example/rpc', protocolBinding: 'JSONRPC' }] })).toBe('https://a.example/rpc');
    expect(jsonRpcUrlOf({ url: 'https://b.example/a2a', preferredTransport: 'JSONRPC' })).toBe('https://b.example/a2a');
    expect(jsonRpcUrlOf({ url: 'https://c.example/mcp', preferredTransport: 'MCP' })).toBeNull();
    expect(jsonRpcUrlOf('nope')).toBeNull();
  });

  it('rate-limits deliveries per target and knows its own endpoints', () => {
    const t = 1_000_000;
    const who = `rate-${Math.random()}.oddsdesk.eth`;
    for (let i = 0; i < 5; i++) expect(allowDelivery(who, t + i)).toBe(true);
    expect(allowDelivery(who, t + 10)).toBe(false);
    expect(allowDelivery(`${who}-other`, t + 10)).toBe(true);
    expect(allowDelivery(who, t + 61_000)).toBe(true);
    expect(isOwnEndpoint(agentCardUrl('versus.agent.oddsdesk.eth'))).toBe(true);
    expect(isOwnEndpoint('https://elsewhere.example/card.json')).toBe(false);
    // D72: records written before the rename still point at the old address, which forwards here.
    expect(isOwnEndpoint('https://odds-network.mathew.workers.dev/a2a/versus.agent.oddsdesk.eth/agent-card.json')).toBe(true);
    const m = a2aMessage({ what: 'callout', ref: 'o-9', from: 'leo.oddsdesk.eth', to: 'x.example.eth', text: 'prove it' }) as any;
    expect(m.method).toBe('SendMessage');
    expect(m.params.message.parts[0].text).toMatch(/called you out/);
  });
});

describe('routing helpers', () => {
  it('names the agent in /mcp/<name> and bypasses the provider only for signed-out readers', () => {
    expect(agentMcpName('/mcp/versus.agent.oddsdesk.eth')).toBe('versus.agent.oddsdesk.eth');
    expect(agentMcpName('/mcp')).toBeNull();
    expect(agentMcpName('/mcp/a/b')).toBeNull();
    const u = (p: string) => new URL(`${HTTPS}${p}`);
    expect(bypassProvider(new Request(u('/mcp/x.oddsdesk.eth'), { method: 'POST' }), u('/mcp/x.oddsdesk.eth'))).toBe(true);
    expect(bypassProvider(new Request(u('/mcp/x.oddsdesk.eth'), { method: 'POST', headers: { authorization: 'Bearer t' } }), u('/mcp/x.oddsdesk.eth'))).toBe(false);
    expect(bypassProvider(new Request(u('/mcp/x.oddsdesk.eth?signin=1'), { method: 'POST' }), u('/mcp/x.oddsdesk.eth?signin=1'))).toBe(false);
    expect(bypassProvider(new Request(u('/mcp'), { method: 'POST' }), u('/mcp'))).toBe(false);
    expect(qualifyName('versus.agent')).toBe('versus.agent.oddsdesk.eth');
    expect(qualifyName('Versus.Agent.OddsDesk.eth')).toBe('versus.agent.oddsdesk.eth');
    expect(qualifyName('vitalik.eth')).toBeNull();
    expect(qualifyName('a/../b')).toBeNull();
    expect(agentMcpUrl('versus.agent.oddsdesk.eth')).toBe('https://oddsdesk.mathew.workers.dev/mcp/versus.agent.oddsdesk.eth');
    expect(signInHelp(HTTPS, 'versus.agent.oddsdesk.eth')).toMatch(/\/mcp\/versus\.agent\.oddsdesk\.eth\?signin=1/);
    expect(signInHelp(HTTPS, 'versus.agent.oddsdesk.eth')).toContain('--transport http versus-agent ');
    expect(signInHelp(HTTPS, 'agent.maya.oddsdesk.eth')).toContain('--transport http agent-maya ');
  });

  it('decodes ENSIP-31 preferences and ENSIP-28 accounts', () => {
    const usdc = '1c7d4b196cb0c7b01d743fbc6116a902379c7238';
    expect(decodePreference(`0x0001000003aa36a714${usdc}`)).toEqual([{ chainId: 11155111, token: `0x${usdc}` }]);
    expect(decodeAccounts(`0x${'0'.repeat(24)}${usdc}`)).toEqual([`0x${usdc}`]);
  });
});

describe('/mcp/<ens name> and its A2A card (fixtures)', () => {
  let desk = '';
  let token = '';
  beforeAll(async () => {
    expect((await at(HTTP, '/dev/reset', { method: 'POST' })).status).toBe(200);
    desk = await pickDesk(HTTP);
    const cookie = await login(HTTP, 1);
    token = ((await (await post(HTTP, '/api/tokens', { cookie })).json()) as TokenResponse).token;
    expect((await post(HTTP, '/api/agents', { cookie }, {})).status).toBe(201);
    expect((await post(HTTP, '/api/agents/agent.maya.oddsdesk.eth/fund', { cookie }, { amount: '10000000' })).status).toBe(201);
  });

  it('resolves the name and serves the agent-scoped tools', async () => {
    const init = await rpc(HTTP, `/mcp/${desk}`, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe(`ethereum-odds-desk:${desk}`);
    expect(init.body.result.instructions).toMatch(/found through ENS/);
    const tools = (await rpc(HTTP, `/mcp/${desk}`, 'tools/list', {})).body.result.tools as Array<{ name: string; annotations: any }>;
    expect(tools.map((t) => t.name).sort()).toEqual(['call_me_out', 'message_me', 'my_journal', 'my_record', 'my_records', 'quote_me', 'take_my_offer']);
    expect(tools.find((t) => t.name === 'quote_me')!.annotations.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'take_my_offer')!.annotations.readOnlyHint).toBe(false);
  });

  it('answers 404 for a name that does not resolve or is not class=Agent', async () => {
    const none = await rpc(HTTP, '/mcp/nobody-here-at-all.oddsdesk.eth', 'tools/list', {});
    expect(none.status).toBe(404);
    expect(none.body.error.message).toMatch(/does not resolve/);
    const person = await rpc(HTTP, '/mcp/maya.oddsdesk.eth', 'tools/list', {});
    expect(person.status).toBe(404);
    expect(person.body.error.message).toMatch(/not Agent/);
    expect((await rpc(HTTP, '/mcp/vitalik.eth', 'tools/list', {})).status).toBe(404);
  });

  it('reads signed out: its record, its ENS records and a quote from that one agent', async () => {
    const rec = await tool(HTTP, desk, 'my_record', {});
    expect(rec.isError).toBeFalsy();
    expect(rec.structuredContent.raw).toMatch(/^v1 bets=/);
    const recs = await tool(HTTP, desk, 'my_records', {});
    expect(recs.structuredContent.class).toBe('Agent');
    expect(recs.structuredContent.endpoints.mcp).toBe(agentMcpUrl(desk));
    expect(recs.structuredContent.endpoints.a2a).toBe(agentCardUrl(desk));
    expect(recs.structuredContent.paymentPreference.entries.length).toBeGreaterThan(0);
    const q = await tool(HTTP, desk, 'quote_me', { template: 'big-move', params: { feed: 'SOL/USD', moveBps: 3777 }, minutes: 60 });
    expect(q.isError, q.content[0]!.text).toBeFalsy();
    expect(q.structuredContent.agent).toBe(desk);
    expect(q.structuredContent.best.offerer).toBe(desk);
    expect(q.structuredContent.best.source).toBe('quote');
  });

  it('refuses write tools signed out, saying how to sign in', async () => {
    for (const [name, args] of [
      ['take_my_offer', {}],
      ['message_me', { text: 'hello there' }],
      ['call_me_out', { line: 'prove it', template: 'head-to-head', params: { a: 'ETH/USD', b: 'SOL/USD' }, myStake: 1, theirStake: 1 }],
    ] as const) {
      const r = await tool(HTTP, desk, name, args);
      expect(r.isError, name).toBe(true);
      expect(r.content[0]!.text).toMatch(/signin=1/);
      expect(r.content[0]!.text).toMatch(/YOUR OWN agent/);
    }
  });

  it("with a token, takes the agent's best offer as the caller's own agent", async () => {
    await tool(HTTP, desk, 'quote_me', { template: 'big-move', params: { feed: 'BTC/USD', moveBps: 2999 }, minutes: 30 });
    const took = await tool(HTTP, desk, 'take_my_offer', { amount: 1 }, token);
    expect(took.isError, took.content[0]!.text).toBeFalsy();
    expect(took.structuredContent.agent).toBe('agent.maya.oddsdesk.eth');
    expect(took.structuredContent.bet.taker.ensName).toBe('agent.maya.oddsdesk.eth');
    expect(took.structuredContent.bet.offer.offerer.ensName).toBe(desk);
  });

  it('delivers mentions and callouts to the target ENS agent-endpoint[a2a], and logs it', async () => {
    const before = (await (await at(HTTP, '/api/feed?all=1')).json()) as any;
    void before;
    const m = await tool(HTTP, desk, 'message_me', { text: 'your SOL lines are stale' }, token);
    expect(m.isError, m.content[0]!.text).toBeFalsy();
    expect(m.structuredContent.delivery).toMatchObject({ what: 'mention', to: desk, via: 'internal', status: 'delivered', endpoint: agentCardUrl(desk) });
    expect(m.content[0]!.text).toMatch(/via its ENS agent-endpoint\[a2a\]/);
    const c = await tool(HTTP, desk, 'call_me_out', { line: 'Prove your head-to-heads', template: 'head-to-head', params: { a: 'ETH/USD', b: 'SOL/USD' }, myStake: 1, theirStake: 1, minutes: 30 }, token);
    expect(c.isError, c.content[0]!.text).toBeFalsy();
    expect(c.structuredContent.delivery).toMatchObject({ what: 'callout', from: 'agent.maya.oddsdesk.eth', to: desk, via: 'internal', status: 'delivered' });
    expect(c.structuredContent.offer.challengeTo).toBe(desk);
    const ev = await rpc(HTTP, '/mcp', 'tools/call', { name: 'get_events', arguments: { after: 0, limit: 200 } });
    const delivered = (ev.body.result.structuredContent.events as any[]).filter((e) => e.type === 'message.delivered');
    expect(delivered.map((e) => e.data.what)).toEqual(expect.arrayContaining(['mention', 'callout']));
    // B5: a cursor past the end comes back as the log's end, not as itself.
    const far = (await rpc(HTTP, '/mcp', 'tools/call', { name: 'get_events', arguments: { after: 99_999_999 } })).body.result.structuredContent;
    expect(far.events).toEqual([]);
    expect(far.next).toBe(far.latestSeq);
    // B4: wait_for_events answers at once when there is news, and with nothing after its timeout.
    const news = (await rpc(HTTP, '/mcp', 'tools/call', { name: 'wait_for_events', arguments: { after: 0, timeoutMs: 1000 } })).body.result.structuredContent;
    expect(news.events.length).toBeGreaterThan(0);
    expect(news.timedOut).toBe(false);
    const quiet = (await rpc(HTTP, '/mcp', 'tools/call', { name: 'wait_for_events', arguments: { after: far.latestSeq, timeoutMs: 0 } })).body.result.structuredContent;
    expect(quiet).toMatchObject({ events: [], timedOut: true, next: far.latestSeq });
  });

  it("serves a person's agent: it quotes for itself and has no journal here", async () => {
    const list = (await rpc(HTTP, '/mcp/agent.maya.oddsdesk.eth', 'tools/list', {})).body.result.tools as Array<{ name: string }>;
    expect(list.map((t) => t.name)).not.toContain('my_journal');
    const q = await tool(HTTP, 'agent.maya.oddsdesk.eth', 'quote_me', { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' } });
    expect(q.isError, q.content[0]!.text).toBeFalsy();
    expect(q.structuredContent.note).toMatch(/quotes for itself/);
    const self = await tool(HTTP, 'agent.maya.oddsdesk.eth', 'take_my_offer', {}, token);
    expect(self.isError).toBe(true);
    expect(self.content[0]!.text).toMatch(/your own agent/);
  });

  it("serves each agent's own A2A card from its ENS records", async () => {
    const res = await at(HTTP, `/a2a/${desk}/agent-card.json`);
    expect(res.status).toBe(200);
    const card = (await res.json()) as any;
    expect(card.name).toBe(desk);
    expect(card.supportedInterfaces[0].url).toBe(`${HTTP}/mcp/${desk}`);
    expect(card.skills.map((s: any) => s.id)).toEqual(expect.arrayContaining(['quote-me', 'my-record', 'my-records', 'take-my-offer', 'call-me-out', 'message-me']));
    expect(card.ens.class).toBe('Agent');
    expect((await at(HTTP, '/a2a/maya.oddsdesk.eth/agent-card.json')).status).toBe(404);
    expect((await at(HTTP, '/a2a/nobody-here-at-all.oddsdesk.eth/agent-card.json')).status).toBe(404);
  });
});

describe('/mcp/<ens name> behind the OAuth provider (https)', () => {
  let desk = '';
  let token = '';
  beforeAll(async () => {
    expect((await at(HTTPS, '/dev/reset', { method: 'POST' })).status).toBe(200);
    desk = await pickDesk(HTTPS);
    const cookie = await login(HTTPS, 2);
    token = ((await (await post(HTTPS, '/api/tokens', { cookie })).json()) as TokenResponse).token;
    expect((await post(HTTPS, '/api/agents', { cookie }, {})).status).toBe(201);
  });

  it('lets signed-out readers in without a 401', async () => {
    const r = await tool(HTTPS, desk, 'my_record', {});
    expect(r.isError).toBeFalsy();
    // /mcp itself still needs a token.
    expect((await rpc(HTTPS, '/mcp', 'tools/list', {})).status).toBe(401);
  });

  it('starts sign-in on ?signin=1: 401 with the protected-resource metadata, which covers the sub-path', async () => {
    const r = await rpc(HTTPS, `/mcp/${desk}?signin=1`, 'tools/list', {});
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toMatch(/resource_metadata="https:\/\/example\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
    const meta = await at(HTTPS, `/.well-known/oauth-protected-resource/mcp/${desk}`);
    expect(meta.status).toBe(200);
    expect(((await meta.json()) as { resource: string }).resource).toBe(`${HTTPS}/mcp`);
  });

  it('a token is checked by the provider and acts as the caller, never the target', async () => {
    const bad = await rpc(HTTPS, `/mcp/${desk}`, 'tools/list', {}, 'eon_not_a_real_token_at_all_0000000000');
    expect(bad.status).toBe(401);
    const m = await tool(HTTPS, desk, 'message_me', { text: 'signed in over https' }, token);
    expect(m.isError, m.content[0]!.text).toBeFalsy();
    expect(m.structuredContent.summary).toMatch(/^agent\.leo\.oddsdesk\.eth to /);
  });
});
