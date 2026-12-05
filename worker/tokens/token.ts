// API tokens: `eon_<43 base64url chars>` (32 random bytes). Only the SHA-256 of a
// token is stored; the token itself is shown once, when it is issued.
// Pure functions (Web Crypto only): tested in test/tokens.test.ts.

export const TOKEN_PREFIX = 'eon_';
const TOKEN_RE = /^eon_[A-Za-z0-9_-]{43}$/;

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A fresh token and its public id (`tok_` + 12 hex, safe to list and log). */
export function newToken(): { token: string; id: string } {
  const token = TOKEN_PREFIX + b64url(crypto.getRandomValues(new Uint8Array(32)));
  const id = `tok_${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  return { token, id };
}

/** Does this look like one of our tokens? (Cheap check before hashing.) */
export const isTokenShape = (s: string): boolean => TOKEN_RE.test(s);

/** Lowercase hex SHA-256 of the token: the only form stored. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The token from `Authorization: Bearer <token>`, or null when there is no bearer header. */
export function bearerToken(request: Request): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization') ?? '');
  return m ? m[1]! : null;
}

/** A short label: printable, trimmed, at most 40 characters. */
export function cleanLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const s = raw.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 40);
  return s || fallback;
}
