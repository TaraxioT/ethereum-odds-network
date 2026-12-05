// Sessions. For now only the automation sign-in exists: /dev/login?as=<n>
// sets a cookie for fixture person n, and only when ENABLE_TEST_LOGIN=true.
// Privy sign-in (S3) will issue the same cookie after verifying a Privy token.

import { fixturePerson } from '../core/fixtures';
import type { Party } from '../core/types';
import { error, json } from './http';

const COOKIE = 'eon_session';
const MAX_AGE = 7 * 24 * 3600;

export function testLoginEnabled(env: Env): boolean {
  return env.ENABLE_TEST_LOGIN === 'true';
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** The signed-in party, or null. Test sessions count only while test login is on. */
export function sessionUser(request: Request, env: Env): Party | null {
  const value = readCookie(request, COOKIE);
  if (!value) return null;
  const m = /^test:(\d{1,3})$/.exec(value);
  if (m && testLoginEnabled(env)) return fixturePerson(Number(m[1]));
  return null;
}

function cookie(value: string, maxAge: number, secure: boolean): string {
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/** Only same-origin relative paths are allowed as a redirect target. */
function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  return next;
}

/** GET /dev/login?as=<n>&next=/path */
export function devLogin(request: Request, env: Env): Response {
  if (!testLoginEnabled(env)) return error(404, 'not found');
  const url = new URL(request.url);
  const n = Number(url.searchParams.get('as') ?? '1');
  const person = Number.isInteger(n) ? fixturePerson(n) : null;
  if (!person) return error(400, `no test user ${url.searchParams.get('as')}`);
  const headers = new Headers({
    location: safeNext(url.searchParams.get('next')),
    'set-cookie': cookie(`test:${n}`, MAX_AGE, url.protocol === 'https:'),
    'cache-control': 'no-store',
  });
  return new Response(null, { status: 302, headers });
}

/** POST /api/logout */
export function logout(request: Request): Response {
  const secure = new URL(request.url).protocol === 'https:';
  return json({ ok: true }, { headers: { 'set-cookie': cookie('', 0, secure) } });
}
