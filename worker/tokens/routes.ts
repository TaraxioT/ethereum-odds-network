// API tokens over HTTP, for a signed-in person (session cookie only, never a token):
//   POST   /api/tokens       { label? } -> TokenResponse (the token, shown once)
//   GET    /api/tokens       -> { tokens: TokenInfo[] }
//   DELETE /api/tokens/:id   -> { ok, token: TokenInfo }   (revoke)
// And the bearer check every agent route uses: tokenOwner(request, env).

import type { TokenResponse } from '../../core/api';
import { MCP_URL } from '../../core/network';
import { error, json } from '../http';
import { sessionUser } from '../session';
import { TOKENS_NAME, type TokenInfo, type TokenOwner } from './store';
import { bearerToken, cleanLabel, hashToken, isTokenShape, newToken } from './token';

export const tokens = (env: Env) => env.TOKENS.getByName(TOKENS_NAME);

/** The owner of a live eon_ API token, or null. */
export async function lookupApiToken(env: Env, token: string): Promise<TokenOwner | null> {
  if (!isTokenShape(token)) return null;
  return tokens(env).lookup(await hashToken(token));
}

/** The token's owner; null when there is no bearer header; "invalid" when one is sent but isn't a live token. */
export async function tokenOwner(request: Request, env: Env): Promise<TokenOwner | null | 'invalid'> {
  const token = bearerToken(request);
  if (token === null) return null;
  return (await lookupApiToken(env, token)) ?? 'invalid';
}

/** The MCP address on this origin (local dev, previews) or the network's. */
export function mcpUrlFor(request: Request): string {
  const url = new URL(request.url);
  // Tokens are bound to the origin they were issued on, so point agents at this one (https, or loopback in dev).
  return url.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(url.hostname) ? `${url.origin}/mcp` : MCP_URL;
}

/** POST /api/tokens */
export async function issueApiToken(request: Request, env: Env): Promise<Response> {
  if (request.headers.has('authorization')) return error(403, 'tokens are issued to a signed-in person, not to another token');
  const user = sessionUser(request, env);
  if (!user) return error(401, 'sign in first');
  let label: unknown;
  try {
    const text = await request.text();
    label = text ? (JSON.parse(text) as { label?: unknown }).label : undefined;
  } catch {
    return error(400, 'expected a JSON body');
  }
  const { token, id } = newToken();
  const stored = await tokens(env).issue({ id, hash: await hashToken(token), owner: user.address, ownerName: user.ensName, label: cleanLabel(label, 'agent') });
  if ('error' in stored) return error(409, stored.error);
  const body: TokenResponse & { id: string; label: string } = { ok: true, token, mcpUrl: mcpUrlFor(request), createdAt: stored.createdAt, id, label: stored.label };
  return json(body, { status: 201, headers: { 'cache-control': 'no-store' } });
}

/** GET /api/tokens */
export async function listApiTokens(request: Request, env: Env): Promise<Response> {
  const user = sessionUser(request, env);
  if (!user) return error(401, 'sign in first');
  const list: TokenInfo[] = await tokens(env).list(user.address);
  return json({ tokens: list });
}

/** DELETE /api/tokens/:id */
export async function revokeApiToken(request: Request, env: Env, id: string): Promise<Response> {
  const user = sessionUser(request, env);
  if (!user) return error(401, 'sign in first');
  const t = await tokens(env).revoke(user.address, id);
  if (!t) return error(404, `no token ${id}`);
  return json({ ok: true, token: t });
}
