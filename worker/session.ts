// Sessions. One HttpOnly cookie, HMAC-signed (worker/auth/cookie.ts), for two kinds:
//  - test users: /dev/login?as=<n>, only while ENABLE_TEST_LOGIN=true. In DATA=live
//    the party is the Privy server wallet `test-<n>` (created on first use, D50);
//    in fixtures it is the fixture person n.
//  - people: POST /api/session with a Privy access token (worker/auth/session.ts).

import { fixturePerson } from '../core/fixtures';
import type { Party } from '../core/types';
import { SESSION_MAX_AGE, expiresIn, readSession, sessionCookie, sessionKey, signSession, type SessionPayload } from './auth/cookie';
import { error, json } from './http';
import { ensureWallet, testUserLabel } from './wallets';

export function testLoginEnabled(env: Env): boolean {
  return env.ENABLE_TEST_LOGIN === 'true';
}

/** The party for a verified session payload, or null (test sessions count only while test login is on). */
export function partyOf(p: SessionPayload, env: Env): Party | null {
  // A Privy session without a minted name can browse, but acts as nobody until it picks one.
  if (p.k === 'privy') return p.name ? { ensName: p.name, address: p.a, kind: 'person' } : null;
  if (!testLoginEnabled(env)) return null;
  const person = fixturePerson(p.n);
  if (!person) return null;
  if (env.DATA !== 'live') return person;
  // The wallet address is written into the cookie at /dev/login.
  if (!p.a) return null;
  return { ...person, address: p.a };
}

/** The signed-in party, or null. */
export function sessionUser(request: Request, env: Env): Party | null {
  const p = readSession(request, env);
  return p ? partyOf(p, env) : null;
}

/** Only same-origin relative paths are allowed as a redirect target. */
function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  return next;
}

/** GET /dev/login?as=<n>&next=/path */
export async function devLogin(request: Request, env: Env): Promise<Response> {
  if (!testLoginEnabled(env)) return error(404, 'not found');
  const url = new URL(request.url);
  const n = Number(url.searchParams.get('as') ?? '1');
  const person = Number.isInteger(n) ? fixturePerson(n) : null;
  if (!person) return error(400, `no test user ${url.searchParams.get('as')}`);
  const key = sessionKey(env);
  if (!key) return error(500, 'sessions are not configured');
  let address: Party['address'] | undefined;
  if (env.DATA === 'live') {
    try {
      address = (await ensureWallet(env, testUserLabel(n), 'test-user')).address;
    } catch (err) {
      return error(502, `could not open the test wallet: ${String(err).slice(0, 200)}`);
    }
  }
  const value = signSession(key, { v: 1, k: 'test', n, ...(address ? { a: address } : {}), exp: expiresIn() });
  const headers = new Headers({
    location: safeNext(url.searchParams.get('next')),
    'set-cookie': sessionCookie(value, SESSION_MAX_AGE, url.protocol === 'https:'),
    'cache-control': 'no-store',
  });
  return new Response(null, { status: 302, headers });
}

/** POST /api/logout */
export function logout(request: Request): Response {
  const secure = new URL(request.url).protocol === 'https:';
  return json({ ok: true }, { headers: { 'set-cookie': sessionCookie('', 0, secure) } });
}
