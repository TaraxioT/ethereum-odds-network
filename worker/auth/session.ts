// People's sessions: POST /api/session (Privy access token -> signed cookie),
// GET /api/names/check and POST /api/names (the person picks and mints their own
// name; until then they can browse but not act), GET /api/config, the name fields
// of GET /api/me, and the dev-only POST /dev/issue-name.

import type { ConfigResponse, MeResponse, MintNameResponse, NameCheckResponse, SessionResponse } from '../../core/api';
import { SEPOLIA } from '../../core/chain';
import type { Hex } from '../../core/types';
import { getMe } from '../api';
import { NAMES_NAME } from '../durable/names';
import { LIVE_LOG_NAME } from '../durable/event-log';
import { bearerMatches, error, json } from '../http';
import { ensureWallet, testUserLabel } from '../wallets';
import { balancesOf } from '../live/pay';
import { testLoginEnabled } from '../session';
import { checkPersonLabel } from '../names/label';
import { fullName } from '../names/issue';
import { SESSION_MAX_AGE, expiresIn, readSession, sessionCookie, sessionKey, signSession } from './cookie';
import { fetchPrivyUser, verifyPrivyToken } from './privy';

const names = (env: Env) => env.NAMES.getByName(NAMES_NAME);

/** GET /api/config */
export function getConfig(env: Env): Response {
  const body: ConfigResponse = {
    privyAppId: env.PRIVY_APP_ID || null,
    data: env.DATA,
    chainId: Number(env.CHAIN_ID) || SEPOLIA.chainId,
    contracts: {
      oddsBook: SEPOLIA.oddsBook,
      usdc: SEPOLIA.usdc,
      ensRecordHook: SEPOLIA.ensRecordHook,
      universalResolver: SEPOLIA.universalResolver,
    },
    ensParent: SEPOLIA.ensParent,
    testLogin: testLoginEnabled(env),
  };
  return json(body, { headers: { 'cache-control': 'public, max-age=60' } });
}

/** POST /api/session { accessToken } */
export async function createSession(request: Request, env: Env): Promise<Response> {
  let token: unknown;
  try {
    token = ((await request.json()) as { accessToken?: unknown }).accessToken;
  } catch {
    return error(400, 'expected a JSON body');
  }
  if (typeof token !== 'string' || token.length < 20 || token.length > 4096) return error(400, 'accessToken is required');
  if (!env.PRIVY_APP_ID) return error(503, 'Privy sign-in is not configured');
  const key = sessionKey(env);
  if (!key) return error(500, 'sessions are not configured');

  let userId: string;
  try {
    userId = (await verifyPrivyToken(token, env.PRIVY_APP_ID)).userId;
  } catch {
    return error(401, 'the Privy access token is not valid');
  }
  let user;
  try {
    user = await fetchPrivyUser(env, userId);
  } catch (err) {
    console.error(JSON.stringify({ msg: 'privy user lookup failed', error: String(err) }));
    return error(502, 'could not read your Privy account; try again');
  }
  if (!user.embeddedWallet) return error(409, 'wallet-not-ready');

  // A returning person keeps their name (a failed issuance resumes); a new person picks one next.
  const existing = await names(env).get(user.embeddedWallet);
  const name = existing ? await names(env).ensure({ address: user.embeddedWallet, privyId: userId }) : null;
  const value = signSession(key, { v: 1, k: 'privy', sub: userId, a: user.embeddedWallet, name: name?.name ?? '', exp: expiresIn() });
  const body: SessionResponse = name
    ? { ok: true, user: { ensName: name.name, address: user.embeddedWallet, kind: 'person' }, name }
    : { ok: true, user: null, name: null, needsName: true };
  return json(body, { headers: { 'set-cookie': sessionCookie(value, SESSION_MAX_AGE, new URL(request.url).protocol === 'https:') } });
}

/** GET /api/names/check?label=  (a person's own name; agents use /api/agents/check) */
export async function checkName(request: Request, env: Env): Promise<Response> {
  const raw = new URL(request.url).searchParams.get('label') ?? '';
  const checked = checkPersonLabel(raw);
  const label = 'label' in checked ? checked.label : raw.trim().toLowerCase();
  const body: NameCheckResponse =
    'error' in checked
      ? { label, name: fullName(label), available: false, reason: checked.error }
      : (await names(env).available(label, env.DATA === 'live'))
        ? { label, name: fullName(label), available: true }
        : { label, name: fullName(label), available: false, reason: `${fullName(label)} is taken` };
  return json(body, { headers: { 'cache-control': 'no-store' } });
}

/** POST /api/names { label }: mint the signed-in person's own name; the session then carries it. */
export async function mintName(request: Request, env: Env): Promise<Response> {
  const session = readSession(request, env);
  if (!session || session.k !== 'privy') return error(401, 'sign in first');
  const key = sessionKey(env);
  if (!key) return error(500, 'sessions are not configured');
  let raw: unknown;
  try {
    raw = ((await request.json()) as { label?: unknown }).label;
  } catch {
    return error(400, 'expected a JSON body');
  }
  let name = await names(env).get(session.a);
  if (!name) {
    const checked = checkPersonLabel(raw);
    if ('error' in checked) return error(400, checked.error);
    try {
      name = await names(env).ensure({ address: session.a, label: checked.label, privyId: session.sub });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return error(/taken/.test(msg) ? 409 : 502, msg.slice(0, 200));
    }
  }
  const value = signSession(key, { ...session, name: name.name, exp: expiresIn() });
  const body: MintNameResponse = { ok: true, user: { ensName: name.name, address: session.a, kind: 'person' }, name };
  return json(body, { status: 201, headers: { 'set-cookie': sessionCookie(value, SESSION_MAX_AGE, new URL(request.url).protocol === 'https:') } });
}

/** GET /api/me: the fixtures answer plus the session kind and name issuance progress. */
export async function getMeWithName(request: Request, env: Env): Promise<Response> {
  const base = (await (await getMe(request, env)).json()) as MeResponse;
  const session = readSession(request, env);
  if (session?.k === 'privy' && !base.user) {
    // Signed in, no name yet (or the session predates the mint): show the pick-a-name step.
    const name = await names(env).get(session.a);
    return json({ ...base, session: 'privy', needsName: !name, address: session.a, name, nameReady: name?.status === 'ready' } satisfies MeResponse);
  }
  if (!base.user || !session) return json(base);
  const body: MeResponse = { ...base, session: session.k };
  if (session.k === 'privy') {
    const name = await names(env).get(session.a);
    body.name = name;
    body.nameReady = name?.status === 'ready';
  } else {
    // Test users' names are created once by the setup scripts.
    body.name = null;
    body.nameReady = true;
  }
  if (env.DATA === 'live') {
    // The signed-in name's record: the same ENS odds-record every other surface reads.
    const [balances, person] = await Promise.all([
      balancesOf(env, base.user.address),
      env.EVENT_LOG.getByName(LIVE_LOG_NAME)
        .livePerson(base.user.ensName)
        .catch(() => null),
    ]);
    if (balances) body.balances = balances;
    if (person?.ok && person.value) body.profile = person.value;
  }
  return json(body);
}

/**
 * POST /dev/issue-name { n, handle? } (test login on, ADMIN_TOKEN bearer): issue a name for test
 * user n's Privy server wallet `test-<n>`, as a first sign-in does (the relayer holds the token).
 * `keyIndex: 1000 + n` is still accepted.
 * Call again to read progress.
 */
export async function devIssueName(request: Request, env: Env): Promise<Response> {
  if (!testLoginEnabled(env)) return error(404, 'not found');
  if (!(await bearerMatches(request, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  let body: { n?: unknown; keyIndex?: unknown; handle?: unknown; label?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return error(400, 'expected a JSON body');
  }
  const n = typeof body.n === 'number' ? body.n : typeof body.keyIndex === 'number' ? body.keyIndex - 1000 : NaN;
  if (!Number.isInteger(n) || n < 0 || n > 999) return error(400, 'n must be a test user number (0-999)');
  let address: Hex;
  try {
    address = (await ensureWallet(env, testUserLabel(n), 'test-user')).address;
  } catch (err) {
    return error(502, `could not open the test wallet: ${String(err).slice(0, 200)}`);
  }
  // `label` (admin only) issues exactly that label, reserved words included (the test people maya, leo,
  // priya and noor), and replaces a finished name the wallet already had.
  if (body.label !== undefined) {
    if (typeof body.label !== 'string' || !/^[a-z0-9]([a-z0-9-]{1,30}[a-z0-9])?$/.test(body.label)) return error(400, 'label must be 3-32 lowercase letters, digits or hyphens');
    try {
      return json({ ok: true, name: await names(env).reissue({ address, label: body.label, held: true }) });
    } catch (err) {
      return error(409, (err instanceof Error ? err.message : String(err)).slice(0, 200));
    }
  }
  const name = await names(env).ensure({
    address,
    handle: typeof body.handle === 'string' ? body.handle : null,
    held: true,
  });
  return json({ ok: true, name });
}
