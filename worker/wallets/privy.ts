// Minimal Privy REST client for server wallets (decision D50).
// Every request uses Basic auth (app id + app secret) and the privy-app-id header.
// Requests that act on a wallet or policy we own also carry `privy-authorization-signature`:
// ECDSA P-256 / SHA-256 over the RFC 8785 canonical JSON of
// { version: 1, method, url, body, headers: { privy-app-id[, privy-idempotency-key] } },
// DER-encoded and base64'd (https://docs.privy.io/controls/authorization-keys/using-owners/sign/direct-implementation).
// WebCrypto returns raw r||s, so we re-encode to DER. Runs in Workers and in Node (scripts).
// Nothing here logs a key or a secret.

export const PRIVY_API = 'https://api.privy.io';

/** The secrets this client needs (Worker secrets; .env for scripts). */
export interface PrivyCreds {
  PRIVY_APP_ID: string;
  PRIVY_APP_SECRET: string;
  /** "wallet-auth:<base64 PKCS#8 P-256 private key>" (the prefix is optional). */
  PRIVY_AUTHORIZATION_KEY: string;
}

export class PrivyError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly body: string,
  ) {
    super(`Privy ${status} on ${path}: ${body.slice(0, 300)}`);
  }
}

/** RFC 8785 JSON canonicalisation (sorted keys, no whitespace). Enough for JSON request bodies. */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalize(v))).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
}

const b64 = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/\s+/g, '')), (c) => c.charCodeAt(0));

/** Raw IEEE P1363 r||s (64 bytes) -> ASN.1 DER ECDSA signature. */
export function rawSigToDer(raw: Uint8Array): Uint8Array {
  if (raw.length !== 64) throw new Error('expected a 64-byte P-256 signature');
  const int = (bytes: Uint8Array): number[] => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    const v = Array.from(bytes.slice(i));
    if (v[0]! & 0x80) v.unshift(0);
    return [0x02, v.length, ...v];
  };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}

interface KeyPair {
  raw: string;
  sign: CryptoKey;
  /** base64 DER SPKI public key, the form Privy's `owner.public_key` takes. */
  publicKey: string;
}
let keyCache: KeyPair | null = null;

async function authKey(creds: PrivyCreds): Promise<KeyPair> {
  const raw = creds.PRIVY_AUTHORIZATION_KEY;
  if (!raw) throw new Error('PRIVY_AUTHORIZATION_KEY is not set');
  if (keyCache?.raw === raw) return keyCache;
  const pkcs8 = unb64(raw.replace(/^wallet-auth:/, '').trim());
  const priv = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', priv)) as { x?: string; y?: string };
  const pub = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
  const spki = new Uint8Array((await crypto.subtle.exportKey('spki', pub)) as ArrayBuffer);
  const sign = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  keyCache = { raw, sign, publicKey: b64(spki) };
  return keyCache;
}

/** Our authorization key's public half (base64 DER SPKI), used as the owner of every wallet and policy. */
export async function authPublicKey(creds: PrivyCreds): Promise<string> {
  return (await authKey(creds)).publicKey;
}

/** A fresh P-256 authorization key, "wallet-auth:<base64 pkcs8>" (scripts/wallets/setup only). */
export async function generateAuthorizationKey(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as { privateKey: CryptoKey; publicKey: CryptoKey };
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  return `wallet-auth:${b64(pkcs8)}`;
}

/** The `privy-authorization-signature` value for one request. */
export async function authorizationSignature(
  creds: PrivyCreds,
  req: { method: string; url: string; body: unknown; idempotencyKey?: string },
): Promise<string> {
  const headers: Record<string, string> = { 'privy-app-id': creds.PRIVY_APP_ID };
  if (req.idempotencyKey) headers['privy-idempotency-key'] = req.idempotencyKey;
  const payload = { version: 1, method: req.method, url: req.url, body: req.body, headers };
  const { sign } = await authKey(creds);
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, sign, new TextEncoder().encode(canonicalize(payload))));
  return b64(rawSigToDer(raw));
}

export interface PrivyRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  /** Sign with our authorization key (wallet rpc, policy and wallet updates). */
  signed?: boolean;
  idempotencyKey?: string;
}

/** One Privy API call. Throws PrivyError on a non-2xx answer. */
export async function privy<T>(creds: PrivyCreds, req: PrivyRequest): Promise<T> {
  if (!creds.PRIVY_APP_ID || !creds.PRIVY_APP_SECRET) throw new Error('PRIVY_APP_ID / PRIVY_APP_SECRET are not set');
  const url = `${PRIVY_API}${req.path}`;
  const headers: Record<string, string> = {
    authorization: `Basic ${btoa(`${creds.PRIVY_APP_ID}:${creds.PRIVY_APP_SECRET}`)}`,
    'privy-app-id': creds.PRIVY_APP_ID,
  };
  if (req.body !== undefined) headers['content-type'] = 'application/json';
  if (req.idempotencyKey) headers['privy-idempotency-key'] = req.idempotencyKey;
  if (req.signed) {
    headers['privy-authorization-signature'] = await authorizationSignature(creds, {
      method: req.method,
      url,
      body: req.body ?? {},
      idempotencyKey: req.idempotencyKey,
    });
  }
  const res = await fetch(url, { method: req.method, headers, body: req.body === undefined ? undefined : JSON.stringify(req.body) });
  const text = await res.text();
  if (!res.ok) throw new PrivyError(res.status, req.path, text);
  return (text ? JSON.parse(text) : {}) as T;
}
