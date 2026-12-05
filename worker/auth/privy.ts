// Privy access tokens and users. The access token is an ES256 JWT signed with the
// app's key; its JWKS is https://auth.privy.io/api/v1/apps/<app-id>/jwks.json,
// issuer "privy.io", audience = the app id, subject = the Privy user id (did:privy:...).
// The token proves who signed in; it never moves money on its own. The embedded wallet
// address and the X handle come from Privy's REST API (app id + app secret).

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Hex } from '../../core/types';

export const PRIVY_ISSUER = 'privy.io';

const jwksCache = new Map<string, JWTVerifyGetKey>();

export function privyJwks(appId: string): JWTVerifyGetKey {
  let jwks = jwksCache.get(appId);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${encodeURIComponent(appId)}/jwks.json`), {
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
    jwksCache.set(appId, jwks);
  }
  return jwks;
}

export interface PrivyClaims {
  /** Privy user id, did:privy:... */
  userId: string;
  sessionId: string | null;
  expiresAt: number;
}

/** Verify a Privy access token. Throws when the signature, issuer, audience or expiry is wrong. */
export async function verifyPrivyToken(token: string, appId: string, keys: JWTVerifyGetKey = privyJwks(appId)): Promise<PrivyClaims> {
  if (!appId) throw new Error('PRIVY_APP_ID is not set');
  const { payload } = await jwtVerify(token, keys, {
    issuer: PRIVY_ISSUER,
    audience: appId,
    algorithms: ['ES256'],
    requiredClaims: ['sub', 'exp', 'iat'],
    clockTolerance: 30,
  });
  if (typeof payload.sub !== 'string' || !payload.sub.startsWith('did:privy:')) throw new Error('unexpected subject');
  return { userId: payload.sub, sessionId: typeof payload.sid === 'string' ? payload.sid : null, expiresAt: payload.exp! };
}

export interface PrivyUserInfo {
  id: string;
  /** The Privy embedded Ethereum wallet, if created yet. */
  embeddedWallet: Hex | null;
  /** X username without "@", if X is linked. */
  twitter: string | null;
}

type LinkedAccount = Record<string, unknown> & { type?: string };

/** Pull the embedded Ethereum wallet and the X handle out of a Privy user object. */
export function readPrivyUser(user: { id?: unknown; linked_accounts?: unknown }): PrivyUserInfo {
  const accounts = Array.isArray(user.linked_accounts) ? (user.linked_accounts as LinkedAccount[]) : [];
  const embedded = accounts.find(
    (a) =>
      a.type === 'wallet' &&
      (a.chain_type === undefined || a.chain_type === 'ethereum') &&
      (a.wallet_client_type === 'privy' || a.wallet_client === 'privy' || a.walletClient === 'privy' || a.connector_type === 'embedded') &&
      typeof a.address === 'string' &&
      /^0x[0-9a-fA-F]{40}$/.test(a.address),
  );
  const x = accounts.find((a) => a.type === 'twitter_oauth' && typeof a.username === 'string');
  return {
    id: String(user.id ?? ''),
    embeddedWallet: embedded ? (embedded.address as Hex) : null,
    twitter: x ? (x.username as string) : null,
  };
}

/** GET https://api.privy.io/v1/users/{id} with the app secret. */
export async function fetchPrivyUser(env: Env, userId: string): Promise<PrivyUserInfo> {
  if (!env.PRIVY_APP_ID || !env.PRIVY_APP_SECRET) throw new Error('Privy is not configured');
  const res = await fetch(`https://api.privy.io/v1/users/${encodeURIComponent(userId)}`, {
    headers: {
      authorization: `Basic ${btoa(`${env.PRIVY_APP_ID}:${env.PRIVY_APP_SECRET}`)}`,
      'privy-app-id': env.PRIVY_APP_ID,
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Privy users API answered ${res.status}`);
  return readPrivyUser((await res.json()) as { id?: unknown; linked_accounts?: unknown });
}
