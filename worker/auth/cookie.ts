// Signed session cookies. The value is base64url(JSON payload) + "." +
// base64url(HMAC-SHA256(key, payload)), where key = HMAC-SHA256(ADMIN_TOKEN, "session").
// Signing is synchronous (noble) so `sessionUser()` stays a plain function.

import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { Hex } from '../../core/types';

export const SESSION_COOKIE = 'eon_session';
export const SESSION_MAX_AGE = 7 * 24 * 3600;

/** What a session records. */
export type SessionPayload =
  | {
      v: 1;
      /** A seed-derived test user (/dev/login?as=n), key index 1000+n. */
      k: 'test';
      n: number;
      /** The test user's address, when known (live mode). */
      a?: Hex;
      exp: number;
    }
  | {
      v: 1;
      /** A person signed in through Privy. */
      k: 'privy';
      /** Privy user id (did:privy:...). */
      sub: string;
      /** The embedded wallet address. */
      a: Hex;
      /** The person's full ENS name; empty until they mint one (POST /api/names). */
      name: string;
      exp: number;
    };

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Only used when ADMIN_TOKEN is missing and test login is on (local automation, CI). */
const DEV_ONLY_SECRET = 'eon-dev-only-session-secret';

const keyCache = new Map<string, Uint8Array>();

/** The HMAC key for sessions, derived from ADMIN_TOKEN with the label "session". */
export function sessionKey(env: Pick<Env, 'ADMIN_TOKEN' | 'ENABLE_TEST_LOGIN'>): Uint8Array | null {
  const secret = env.ADMIN_TOKEN || (env.ENABLE_TEST_LOGIN === 'true' ? DEV_ONLY_SECRET : '');
  if (!secret) return null;
  let key = keyCache.get(secret);
  if (!key) {
    key = hmac(sha256, enc.encode(secret), enc.encode('session'));
    keyCache.set(secret, key);
  }
  return key;
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function signSession(key: Uint8Array, payload: SessionPayload): string {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const mac = b64url(hmac(sha256, key, enc.encode(body)));
  return `${body}.${mac}`;
}

/** The payload if the signature is valid and the session has not expired, else null. */
export function verifySession(key: Uint8Array, value: string, now = Date.now()): SessionPayload | null {
  const dot = value.indexOf('.');
  if (dot <= 0) return null;
  const body = value.slice(0, dot);
  const mac = fromB64url(value.slice(dot + 1));
  if (!mac || !equal(mac, hmac(sha256, key, enc.encode(body)))) return null;
  const raw = fromB64url(body);
  if (!raw) return null;
  try {
    const p = JSON.parse(dec.decode(raw)) as SessionPayload;
    if (p.v !== 1 || typeof p.exp !== 'number' || p.exp * 1000 <= now) return null;
    if (p.k === 'test' && Number.isInteger(p.n)) return p;
    if (p.k === 'privy' && typeof p.sub === 'string' && typeof p.a === 'string' && typeof p.name === 'string') return p;
    return null;
  } catch {
    return null;
  }
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function sessionCookie(value: string, maxAge: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/** The verified session payload carried by a request, or null. */
export function readSession(request: Request, env: Env): SessionPayload | null {
  const value = readCookie(request, SESSION_COOKIE);
  const key = sessionKey(env);
  if (!value || !key) return null;
  return verifySession(key, value);
}

export const expiresIn = (seconds = SESSION_MAX_AGE): number => Math.floor(Date.now() / 1000) + seconds;
