// MCP authorization (OAuth 2.1, the MCP 2026-07-28 authorization spec) inside the one Worker,
// with Cloudflare's workers-oauth-provider in its combined shape: this Worker is both the
// authorization server and its only protected resource, /mcp.
//
//   /mcp                                        protected: an OAuth access token, or an eon_ API token
//   /mcp/<ens name>                             one agent's own MCP server (worker/mcp/agent.ts). The provider
//                                               prefix-matches it, so a request WITH a token (or ?signin=1) is
//                                               checked here like /mcp (the token's resource <origin>/mcp covers
//                                               it); worker/index.ts sends signed-out readers straight to the app
//   /.well-known/oauth-protected-resource/mcp   RFC 9728 metadata (served by the provider)
//   /.well-known/oauth-authorization-server     RFC 8414 metadata (served by the provider)
//   /oauth/register                             RFC 7591 dynamic client registration
//   /oauth/token                                code (PKCE S256) and refresh exchange, revocation
//   /authorize                                  ours: Privy sign-in, then the consent screen (worker/oauth/authorize.ts)
//
// A token is bound to one resource, `<origin>/mcp`, so the provider is built per origin (the
// deployed host, or http://localhost:8787 under wrangler dev). Plain http on any other host has
// no OAuth (OAuth 2.1 needs https there); /mcp then takes API tokens as before.
//
// What a token can do: its props are a TokenOwner (the signed-in person's address and name),
// written by the consent screen from the person's own session. Every money tool acts through
// that person's AGENT wallet only (worker/mcp/service.ts requireAgent), never the person's own
// wallet, and the agent wallet's balance is its spending limit.

import { OAuthProvider, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { handleMcp } from '../mcp/server';
import { handleAgentMcp } from '../mcp/agent';
import type { TokenOwner } from '../tokens/store';
import { lookupApiToken } from '../tokens/routes';

/** The one scope: act for your agent on the network. */
export const OAUTH_SCOPE = 'odds';

export type OAuthEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

/** The origin OAuth can run on for this URL (https anywhere, http only on loopback), or null. */
export function oauthOrigin(url: URL): string | null {
  if (url.protocol === 'https:') return url.origin.toLowerCase();
  if (url.protocol === 'http:' && LOOPBACK.test(url.hostname)) return url.origin.toLowerCase();
  return null;
}

export const resourceFor = (origin: string): string => `${origin}/mcp`;

/** "/mcp/versus.agent.oddsdesk.eth" -> "versus.agent.oddsdesk.eth"; null for /mcp itself or anything else. */
export function agentMcpName(pathname: string): string | null {
  const m = /^\/mcp\/([^/]+)\/?$/.exec(pathname);
  return m ? m[1]! : null;
}

/** Where a request goes: per-agent MCP reads without a token skip the provider so they work signed out. */
export function bypassProvider(request: Request, url: URL): boolean {
  if (agentMcpName(url.pathname) === null) return false;
  if (request.method === 'OPTIONS') return false;
  return !request.headers.has('authorization') && !url.searchParams.has('signin');
}

/** RFC 9728 path-derived metadata for /mcp/<name>: the base resource's own document (its resource covers the sub-path). */
export const PRM_PREFIX = '/.well-known/oauth-protected-resource';
export function agentMetadataPath(pathname: string): boolean {
  return pathname.startsWith(`${PRM_PREFIX}/mcp/`);
}

/** Props for a request that reached /mcp through the provider (OAuth or API token). */
export function ownerFromProps(props: unknown): TokenOwner | null {
  if (!props || typeof props !== 'object') return null;
  const p = props as Partial<TokenOwner>;
  if (typeof p.tokenId !== 'string' || typeof p.owner !== 'string' || typeof p.ownerName !== 'string') return null;
  if (!/^0x[0-9a-f]{40}$/.test(p.owner)) return null;
  return { tokenId: p.tokenId, owner: p.owner, ownerName: p.ownerName };
}

const mcpApi: ExportedHandler<Env> & { fetch: NonNullable<ExportedHandler<Env>['fetch']> } = {
  async fetch(request, env, ctx) {
    const owner = ownerFromProps((ctx as ExecutionContext & { props?: unknown }).props);
    // The provider only calls us with a validated token, so missing props is a bug, not a visitor.
    if (!owner) return new Response(JSON.stringify({ ok: false, error: 'token without an owner' }), { status: 401, headers: { 'content-type': 'application/json' } });
    const agent = agentMcpName(new URL(request.url).pathname);
    if (agent !== null) return handleAgentMcp(request as Request, env, agent, owner);
    return handleMcp(request as Request, env, owner);
  },
};

const providers = new Map<string, OAuthProvider<Env>>();

/** The provider for this origin, wrapping the app's own router as the default handler. */
export function providerFor(origin: string, app: ExportedHandler<Env>): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (p) return p;
  const resource = resourceFor(origin);
  p = new OAuthProvider<Env>({
    apiRoute: '/mcp',
    apiHandler: mcpApi,
    defaultHandler: app,
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    scopesSupported: [OAUTH_SCOPE, 'offline_access'],
    requiredScopes: [OAUTH_SCOPE],
    // Dynamic client registration only. Client ID Metadata Documents are off: Codex's document
    // (chatgpt.com) answers a Worker's fetch with 403 (checked 5 Dec 2026), and clients that see
    // CIMD advertised pick it over DCR. Claude Code and Codex both register dynamically.
    clientIdMetadataDocumentEnabled: false,
    accessTokenTTL: 3600,
    refreshTokenTTL: 30 * 24 * 3600,
    resourceMetadata: { resource, authorization_servers: [origin], bearer_methods_supported: ['header'], resource_name: 'Ethereum Odds Desk' },
    // The API tokens issued on /agents/connect keep working on /mcp.
    resolveExternalToken: async ({ token, env }) => {
      const owner = await lookupApiToken(env as Env, token);
      return owner ? { props: owner, audience: resource } : null;
    },
    onError: ({ code, description, status, internal }) => {
      if (status >= 500 || code === 'server_error') console.error(JSON.stringify({ msg: 'oauth error', code, description, internal }));
    },
  });
  providers.set(origin, p);
  return p;
}
