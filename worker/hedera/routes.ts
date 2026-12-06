// HTTP routes for the Hedera desk (plan 07, D58).
//   GET  /api/hedera/desk            public: is the desk running, the waiting bet, fuel, recent lines; and
//                                    whether the caller may press the owner's buttons
//   POST /api/hedera/owner/:action   approve | deny | halt | resume, for the owner only
//   POST /admin/hedera/desk          {on: boolean}, admin only
//   GET  /admin/hedera/check         admin only: can this server reach Hedera and sign?
//   and the open book's routes, at the end of this file (D89)
import { erc20Abi } from 'viem';
import { HEDERA } from '../../core/hedera';
import { asServiceError } from '../mcp/service';
import { readSession } from '../auth/cookie';
import { HEDERA_DESK_NAME, OWNER_ACTIONS, type OwnerAction } from '../durable/hedera';
import { bearerMatches, error, json } from '../http';
import { hbarBalance, pub } from './chain';
import { DRIP_HBAR } from './drip';
import { checkNetwork } from './hcs';
import { issueHederaNames } from './names';
import {
  HEDERA_AGENTS,
  HEDERA_AGENT_ROLES,
  HEDERA_DEPT_NAME,
  HEDERA_IDENTITY_REGISTRY,
  hederaAgentByLeaf,
  hederaRegistrationFile,
  hederaRegistrationUrl,
  registeredOf,
} from '../../core/hedera-identity';
import { buildHederaTx, hederaBet, hederaDecisions, hederaHowTo, hederaOffers, type BuildInput } from './public';

const desk = (env: Env) => env.HEDERA.getByName(HEDERA_DESK_NAME);

/**
 * Who may press the owner's buttons:
 *   - a person signed in with Privy whose ENS name or address is listed in HEDERA_OWNERS (test logins never count);
 *   - the bearer HEDERA_OWNER_PASS (the owner's private link, /hedera#owner=<pass>);
 *   - the admin token.
 */
export async function isHederaOwner(req: Request, env: Env): Promise<boolean> {
  if (await bearerMatches(req, env.ADMIN_TOKEN)) return true;
  if (await bearerMatches(req, env.HEDERA_OWNER_PASS)) return true;
  const s = readSession(req, env);
  if (!s || s.k !== 'privy') return false;
  const allowed = ownerList(env.HEDERA_OWNERS);
  return [s.name, s.a].some((x) => typeof x === 'string' && allowed.has(x.toLowerCase()));
}

export const ownerList = (raw: string | undefined): Set<string> =>
  new Set(
    (raw ?? '')
      .split(/[\s,]+/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  );

export async function getDesk(req: Request, env: Env): Promise<Response> {
  const [status, owner] = await Promise.all([desk(env).status(), isHederaOwner(req, env)]);
  return json({ ...status, owner, topic: HEDERA.topic });
}

export async function postOwner(req: Request, env: Env, action: string): Promise<Response> {
  if (!OWNER_ACTIONS.includes(action as OwnerAction)) return error(404, 'not found');
  if (!(await isHederaOwner(req, env))) return error(403, 'only the owner can do this');
  let id: string | undefined;
  try {
    const body = (await req.json().catch(() => ({}))) as { id?: unknown };
    if (typeof body.id === 'string' && /^d[0-9a-z]{4,16}$/.test(body.id)) id = body.id;
  } catch {
    // no body: the waiting decision
  }
  const r = await desk(env).owner(action as OwnerAction, id);
  return r.ok ? json(r) : error(409, r.error);
}

export async function adminDesk(req: Request, env: Env): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  const body = (await req.json().catch(() => ({}))) as { on?: unknown };
  if (typeof body.on !== 'boolean') return error(400, 'send {"on": true} or {"on": false}');
  return json(await desk(env).setOn(body.on));
}

export async function adminCheck(req: Request, env: Env): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  const started = Date.now();
  const network = await checkNetwork(HEDERA.agents.quoter.accountId).catch((e: unknown) => ({ ok: false, status: String(e).slice(0, 200) }));
  return json({ network, ms: Date.now() - started, desk: await desk(env).status() });
}

// ---- D87: the agents' on-chain identity ---------------------------------------------------------
//   GET  /api/hedera/agents/:leaf/registration.json   public: the ERC-8004 file each entry on Hedera points to
//   GET  /api/hedera/identity                          public: names, ERC-8004 entries and HCS-14 ids
//   POST /admin/hedera/names                           admin: issue the ENS names (repeat until every name is done)

export function getRegistration(leaf: string): Response {
  const a = hederaAgentByLeaf(leaf);
  if (!a) return error(404, 'no such Hedera agent');
  return json(hederaRegistrationFile(a, registeredOf(a.role)));
}

export function getIdentity(): Response {
  return json({
    registry: { chainId: HEDERA.chainId, address: HEDERA_IDENTITY_REGISTRY },
    department: HEDERA_DEPT_NAME,
    agents: HEDERA_AGENT_ROLES.map((role) => {
      const a = HEDERA_AGENTS[role];
      return { role, name: a.name, accountId: a.accountId, address: a.address, registration: hederaRegistrationUrl(a.leaf), ...(registeredOf(role) ?? {}) };
    }),
  });
}

export async function adminNames(req: Request, env: Env): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  if (env.DATA !== 'live') return error(409, 'live only');
  const names = await issueHederaNames(env);
  return json({ ok: names.every((n) => n.done), names });
}

// ---- the open book (D89) ---------------------------------------------------------------------------
//   GET  /api/hedera/offers?asset=HBAR    open offers, as money for the taker
//   GET  /api/hedera/bets/:id             one bet
//   GET  /api/hedera/decisions?limit=10   the AI agent's decisions, newest first
//   GET  /api/hedera/how-to-bet           network, contracts, ABI fragments, gas
//   POST /api/hedera/tx                   UNSIGNED steps to take or post an offer; the caller signs and sends them
//   POST /api/hedera/player               a signed-in person: their balances, and the one-time 2 HBAR for gas

/** Run one open-book read or build, turning a refusal into its status. */
async function open(fn: () => Promise<unknown> | unknown): Promise<Response> {
  try {
    return json(await fn());
  } catch (err) {
    const known = asServiceError(err);
    if (known) return error(known.status, known.message);
    console.error(JSON.stringify({ msg: 'hedera open book failed', error: String(err).slice(0, 300) }));
    return error(502, 'Hedera could not be read just now; try again');
  }
}

export const getHederaOffers = (req: Request, env: Env) =>
  open(async () => hederaOffers(await desk(env).book(), { asset: new URL(req.url).searchParams.get('asset') ?? undefined }));

export const getHederaBet = (env: Env, id: string) => open(async () => hederaBet(await desk(env).book(), Number(id)));

export const getHederaDecisions = (req: Request, env: Env) =>
  open(async () => {
    const limit = Number(new URL(req.url).searchParams.get('limit') ?? 10);
    return hederaDecisions(await desk(env).book(), Number.isFinite(limit) ? { limit } : {});
  });

export const getHederaHowTo = () => open(() => hederaHowTo());

export async function postHederaTx(req: Request, env: Env): Promise<Response> {
  const body = (await req.json().catch(() => null)) as BuildInput | null;
  if (!body || typeof body !== 'object' || (body.action !== 'take' && body.action !== 'post')) {
    return error(400, 'send {"action":"take","offer":12,"stake":2,"from":"0x…"} or {"action":"post","asset":"HBAR","kind":"above","line":0.05,"minutes":20,"stake":3,"want":2,"from":"0x…"}');
  }
  return open(async () => buildHederaTx(await desk(env).book(), body));
}

/** A signed-in person (Privy) about to bet on Hedera from their embedded wallet: top up gas once, report balances. */
export async function postHederaPlayer(req: Request, env: Env): Promise<Response> {
  const s = readSession(req, env);
  if (!s || s.k !== 'privy') return error(401, 'sign in to bet on Hedera from your own wallet');
  const address = s.a;
  const drip = await desk(env).drip(s.sub, address);
  if (!drip.ok) return error(409, drip.error);
  return open(async () => {
    const [hbar, usd, allowance] = await Promise.all([
      hbarBalance(address),
      pub.readContract({ address: HEDERA.testUsd, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
      pub.readContract({ address: HEDERA.testUsd, abi: erc20Abi, functionName: 'allowance', args: [address, HEDERA.oddsBook] }),
    ]);
    return { address, hbar, usd: Number(usd), allowance: allowance.toString(), drip: drip.sent ? { hbar: DRIP_HBAR, tx: drip.tx } : null };
  });
}
