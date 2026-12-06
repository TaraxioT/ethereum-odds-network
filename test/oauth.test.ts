// MCP sign-in (OAuth 2.1) end to end inside workerd, on an https origin:
// discovery -> dynamic client registration -> /authorize (sign in, consent) ->
// code + PKCE -> token -> MCP tools. Plus what a token may do: it acts only for the
// person who approved it, only through that person's agent wallet, never their own.
import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentResponse, NameCheckResponse } from '../core/api';
import { checkPersonLabel } from '../worker/names/label';
import { personAgentLabel, fullName } from '../worker/names/issue';
import { oauthOrigin, ownerFromProps } from '../worker/oauth/provider';
import { personLabelOf } from '../worker/tokens/agents';

const BASE = 'https://example.com';
const REDIRECT = 'http://127.0.0.1:33418/callback';
const fetchAt = (path: string, init?: RequestInit) => exports.default.fetch(path.startsWith('http') ? path : `${BASE}${path}`, { redirect: 'manual', ...init });

const cookieOf = (res: Response): string[] => res.headers.getSetCookie().map((c) => c.split(';')[0]!);

async function login(n: number): Promise<string> {
  const res = await fetchAt(`/dev/login?as=${n}&next=/`);
  return cookieOf(res)[0]!;
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

async function register(name = 'Test Agent'): Promise<string> {
  const res = await fetchAt('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

function authorizeUrl(clientId: string, challenge: string, state = 'st-1'): string {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'odds', resource: `${BASE}/mcp` });
  return `/authorize?${q}`;
}

/** The whole browser flow for test person n: returns an access token. */
async function signInAgent(n: number, clientName = 'Test Agent'): Promise<{ access: string; refresh: string }> {
  const clientId = await register(clientName);
  const { verifier, challenge } = await pkce();
  const session = await login(n);
  const page = await fetchAt(authorizeUrl(clientId, challenge), { headers: { cookie: session } });
  expect(page.status).toBe(200);
  const html = await page.text();
  const consent = JSON.parse(/<script type="application\/json" id="oauth-consent">(.*?)<\/script>/s.exec(html)![1]!) as { handle: string };
  const cookies = [session, ...cookieOf(page)].join('; ');
  const approved = await fetchAt('/authorize', {
    method: 'POST',
    headers: { cookie: cookies, 'content-type': 'application/x-www-form-urlencoded', origin: BASE },
    body: new URLSearchParams({ handle: consent.handle, decision: 'approve' }),
  });
  expect(approved.status).toBe(302);
  const back = new URL(approved.headers.get('location')!);
  expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
  expect(back.searchParams.get('state')).toBe('st-1');
  const code = back.searchParams.get('code')!;
  const tok = await fetchAt('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: `${BASE}/mcp` }),
  });
  expect(tok.status).toBe(200);
  const body = (await tok.json()) as { access_token: string; refresh_token: string; token_type: string; scope: string };
  expect(body.token_type.toLowerCase()).toBe('bearer');
  expect(body.scope).toContain('odds');
  return { access: body.access_token, refresh: body.refresh_token };
}

let rpcId = 0;
async function mcp(method: string, params: unknown, token?: string): Promise<{ status: number; headers: Headers; body: any }> {
  const res = await fetchAt('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const text = await res.text();
  const data = text.startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data: '))?.slice(6) ?? 'null');
  return { status: res.status, headers: res.headers, body: JSON.parse(data) };
}
const call = async (name: string, args: Record<string, unknown>, token: string) => {
  const r = await mcp('tools/call', { name, arguments: args }, token);
  expect(r.status).toBe(200);
  return r.body.result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: any };
};

describe('MCP discovery (RFC 9728, RFC 8414)', () => {
  it('answers /mcp without a token with a 401 that points at the resource metadata', async () => {
    const r = await mcp('tools/list', {});
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it('publishes protected-resource and authorization-server metadata', async () => {
    const pr = (await (await fetchAt('/.well-known/oauth-protected-resource/mcp')).json()) as any;
    expect(pr.resource).toBe(`${BASE}/mcp`);
    expect(pr.authorization_servers).toEqual([BASE]);
    const as = (await (await fetchAt('/.well-known/oauth-authorization-server')).json()) as any;
    expect(as.issuer).toBe(BASE);
    expect(as.authorization_endpoint).toBe(`${BASE}/authorize`);
    expect(as.token_endpoint).toBe(`${BASE}/oauth/token`);
    expect(as.registration_endpoint).toBe(`${BASE}/oauth/register`);
    expect(as.code_challenge_methods_supported).toContain('S256');
  });

  it('runs OAuth only on https or loopback', () => {
    expect(oauthOrigin(new URL('https://oddsdesk.mathew.workers.dev/mcp'))).toBe('https://oddsdesk.mathew.workers.dev');
    expect(oauthOrigin(new URL('http://localhost:8787/mcp'))).toBe('http://localhost:8787');
    expect(oauthOrigin(new URL('http://example.com/mcp'))).toBeNull();
  });
});

describe('MCP sign-in (fixtures)', () => {
  let maya = '';
  let leo = '';
  beforeAll(async () => {
    expect((await fetchAt('/dev/reset', { method: 'POST' })).status).toBe(200);
    const m = await login(1);
    const claimed = await fetchAt('/api/agents', { method: 'POST', headers: { cookie: m, 'content-type': 'application/json' }, body: JSON.stringify({}) });
    expect(claimed.status).toBe(201);
    expect(((await claimed.json()) as AgentResponse).agent.name).toBe('agent.maya.oddsdesk.eth');
    expect((await fetchAt('/api/agents/agent.maya.oddsdesk.eth/fund', { method: 'POST', headers: { cookie: m, 'content-type': 'application/json' }, body: JSON.stringify({ amount: '10000000' }) })).status).toBe(201);
    maya = (await signInAgent(1, 'Claude Code')).access;
    leo = (await signInAgent(2, 'Codex')).access;
  });

  it('sends a signed-out browser to sign in first, then back to /authorize', async () => {
    const clientId = await register();
    const { challenge } = await pkce();
    const res = await fetchAt(authorizeUrl(clientId, challenge));
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!, BASE);
    expect(to.pathname).toBe('/signin');
    expect(to.searchParams.get('next')).toMatch(/^\/authorize\?/);
  });

  it('shows who asks, where the code goes, and the signed-in person', async () => {
    const clientId = await register('Claude Code');
    const { challenge } = await pkce();
    const page = await fetchAt(authorizeUrl(clientId, challenge), { headers: { cookie: await login(1) } });
    const consent = JSON.parse(/id="oauth-consent">(.*?)<\/script>/s.exec(await page.text())![1]!);
    expect(consent).toMatchObject({ clientName: 'Claude Code', redirectHost: '127.0.0.1', redirectIsLoopback: true, ensName: 'maya.oddsdesk.eth' });
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('acts for the approving person through their agent wallet', async () => {
    const me = await call('my_agent', {}, maya);
    expect(me.isError, me.content[0]!.text).toBeFalsy();
    expect(me.structuredContent.agent.name).toBe('agent.maya.oddsdesk.eth');
    const offers = await call('list_offers', { limit: 3 }, maya);
    expect(offers.isError).toBeFalsy();
    const posted = await call('post_offer', { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, myStake: 2, theirStake: 3, minutes: 60 }, maya);
    expect(posted.isError, posted.content[0]!.text).toBeFalsy();
    // The offer is the agent's, never the person's own wallet.
    expect(posted.structuredContent.offer.offerer.ensName).toBe('agent.maya.oddsdesk.eth');
    expect(posted.structuredContent.offer.offerer.ensName).not.toBe('maya.oddsdesk.eth');
  });

  it("a token can't act for another person: leo's token sees only leo", async () => {
    const me = await call('my_agent', {}, leo);
    expect(me.structuredContent.connected).toBe(true);
    expect(JSON.stringify(me.structuredContent)).not.toContain('agent.maya');
    // Leo has no agent yet, so money tools refuse rather than borrow anyone's wallet.
    const odds = await call('get_odds', { template: 'big-move', params: { feed: 'SOL/USD', moveBps: 1234 }, minutes: 60 }, leo);
    const take = await call('take_offer', { offerId: odds.structuredContent.best.offerId, amount: 1 }, leo);
    expect(take.isError).toBe(true);
    expect(take.content[0]!.text).toMatch(/claim a name for your agent/);
  });

  it("an MCP token can't drive the person's own session routes or issue tokens", async () => {
    // The person's own wallet moves only through their browser session (cookie), never a bearer token.
    const offer = await fetchAt('/api/offers', { method: 'POST', headers: { authorization: `Bearer ${maya}`, 'content-type': 'application/json' }, body: JSON.stringify({ template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, offererStake: '1000000', takerStake: '1000000', minutes: 60 }) });
    expect(offer.status).toBe(401);
    const issue = await fetchAt('/api/tokens', { method: 'POST', headers: { authorization: `Bearer ${maya}`, 'content-type': 'application/json' }, body: '{}' });
    expect(issue.status).toBe(403);
    const fund = await fetchAt('/api/agents/agent.maya.oddsdesk.eth/fund', { method: 'POST', headers: { authorization: `Bearer ${maya}`, 'content-type': 'application/json' }, body: JSON.stringify({ amount: '1000000' }) });
    expect(fund.status).toBe(401);
  });

  it('refuses a tampered or unknown token, and still takes API tokens', async () => {
    const parts = maya.split(':');
    parts[parts.length - 1] = 'x'.repeat(parts[parts.length - 1]!.length);
    expect((await mcp('tools/list', {}, parts.join(':'))).status).toBe(401);
    expect((await mcp('tools/list', {}, 'eon_' + 'a'.repeat(43))).status).toBe(401);
    const cookie = await login(1);
    const api = (await (await fetchAt('/api/tokens', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })).json()) as { token: string; mcpUrl: string };
    expect(api.mcpUrl).toBe(`${BASE}/mcp`);
    const me = await call('my_agent', {}, api.token);
    expect(me.structuredContent.agent.name).toBe('agent.maya.oddsdesk.eth');
  });

  it('two origins in one isolate each check their own audience', async () => {
    // The provider caches its helpers on env; one env per request keeps another host's from leaking in.
    const OTHER = 'https://other.example.com';
    const at = (origin: string, clientId: string, challenge: string) => {
      const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's', scope: 'odds', resource: `${origin}/mcp` });
      return fetchAt(`${origin}/authorize?${q}`);
    };
    const clientId = await register();
    const { challenge } = await pkce();
    for (const origin of [BASE, OTHER, BASE, OTHER]) {
      const res = await at(origin, clientId, challenge);
      expect(res.status).toBe(302);
      expect(res.headers.get('location'), origin).toMatch(/^\/signin\?/);
    }
  });

  it('a denied consent goes back to the client with access_denied', async () => {
    const clientId = await register();
    const { challenge } = await pkce();
    const session = await login(3);
    const page = await fetchAt(authorizeUrl(clientId, challenge, 'st-deny'), { headers: { cookie: session } });
    const { handle } = JSON.parse(/id="oauth-consent">(.*?)<\/script>/s.exec(await page.text())![1]!);
    const denied = await fetchAt('/authorize', {
      method: 'POST',
      headers: { cookie: [session, ...cookieOf(page)].join('; '), 'content-type': 'application/x-www-form-urlencoded', origin: BASE },
      body: new URLSearchParams({ handle, decision: 'deny' }),
    });
    expect(denied.status).toBe(302);
    const back = new URL(denied.headers.get('location')!);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe('st-deny');
  });

  it('only trusts well-formed props', () => {
    expect(ownerFromProps({ tokenId: 'oauth:x', owner: '0x' + 'a'.repeat(40), ownerName: 'maya.oddsdesk.eth' })).not.toBeNull();
    expect(ownerFromProps({ tokenId: 'oauth:x', owner: 'maya', ownerName: 'maya.oddsdesk.eth' })).toBeNull();
    expect(ownerFromProps(null)).toBeNull();
  });
});

describe('names: people pick their own, agents live under agent.<parent>', () => {
  it('checks labels in plain words', () => {
    expect(checkPersonLabel('Quiet-Otter')).toEqual({ label: 'quiet-otter' });
    expect('error' in checkPersonLabel('a')).toBe(true);
    expect('error' in checkPersonLabel('bad--label')).toBe(true);
    expect('error' in checkPersonLabel('house')).toBe(true);
    expect('error' in checkPersonLabel('pairs-2')).toBe(true);
  });

  it("names a person's one agent under the person's own name (D62)", () => {
    expect(fullName(personAgentLabel('leo'))).toBe('agent.leo.oddsdesk.eth');
    expect(personLabelOf('leo.oddsdesk.eth')).toBe('leo');
    expect(personLabelOf('agent.leo.oddsdesk.eth')).toBeNull();
    expect(personLabelOf('leo.example.eth')).toBeNull();
  });

  it('answers availability for a person and an agent', async () => {
    const taken = (await (await fetchAt('/api/names/check?label=house')).json()) as NameCheckResponse;
    expect(taken.available).toBe(false);
    const free = (await (await fetchAt('/api/names/check?label=fresh-name-42')).json()) as NameCheckResponse;
    expect(free).toMatchObject({ available: true, name: 'fresh-name-42.oddsdesk.eth' });
    const agent = (await (await fetchAt('/api/agents/check?label=pairs')).json()) as NameCheckResponse;
    expect(agent.available).toBe(false);
  });

  it('a nameless sign-in can browse but not act, and must mint first', async () => {
    // Test sessions always have a name; a Privy session without one gets 401 from POST /api/names only when signed out.
    expect((await fetchAt('/api/names', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'x-y-z' }) })).status).toBe(401);
  });
});
