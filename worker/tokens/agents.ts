// People's own agents in DATA=live (same routes and shapes as the fixtures ones in worker/social.ts):
//   GET  /api/agents/connect      -> ConnectResponse (agent: name, address, USDC and ETH balances, name progress)
//   POST /api/agents { label }    -> AgentResponse: wallet KEY_INDEX.userAgent(n) and <label>.odds-zzcvgh.eth
//                                    issued by the Names object (class=Agent, agent-context, agent-endpoint[mcp]),
//                                    with the 0.01 ETH gas drip from the relayer
//   POST /api/agents/:name/fund   -> test sessions: USDC from the person's key to the agent's wallet.
//                                    Privy sessions send it from their own wallet (the address is shown).

import { encodeFunctionData } from 'viem';
import type { AgentResponse, ConnectResponse, OwnAgent } from '../../core/api';
import { erc20Abi } from '../../core/abi';
import { KEY_INDEX, SEPOLIA } from '../../core/chain';
import { SPAWN_QUEUE } from '../../core/fixtures';
import { A2A_CARD_URL, AGENT_TOOLS, MCP_URL } from '../../core/network';
import type { Hex } from '../../core/types';
import { readSession } from '../auth/cookie';
import { NAMES_NAME, type NameInfo } from '../durable/names';
import { error, json } from '../http';
import { publicClient } from '../live/clients';
import { sendAs } from '../live/tx';
import { fullName } from '../names/issue';
import { sessionUser } from '../session';
import { tokens } from './routes';
import type { UserAgentRow } from './store';

const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,18}[a-z0-9])$/;
const RESERVED = new Set(['house', 'momentum', 'admin', 'network', 'odds', 'pairs', 'touch', 'moonshot', 'rwa', ...SPAWN_QUEUE.map((f) => f.label)]);
const PER_BET_CAP = '100000000';

const names = (env: Env) => env.NAMES.getByName(NAMES_NAME);

/** ENSIP-26 records written on a person's agent name. */
export function agentTexts(ownerName: string): Record<string, string> {
  return {
    'agent-context': `${ownerName}'s agent on the Ethereum Odds Network. It offers, takes and side-bets in USDC from its own wallet, up to its balance; each bet is capped at $100. Ask it for odds or challenge it by name.`,
    'agent-endpoint[mcp]': MCP_URL,
  };
}

/** A label a person may claim for their agent, or an error message. */
export function checkAgentLabel(raw: unknown): { label: string } | { error: string } {
  const label = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!LABEL.test(label)) return { error: 'a name is 3 to 20 letters, digits or hyphens, starting and ending with a letter or digit' };
  if (RESERVED.has(label) || /^(house|pairs|touch|moonshot|rwa)-\d+$/.test(label)) return { error: `${fullName(label)} is reserved for the network` };
  return { label };
}

async function balances(env: Env, address: Hex): Promise<{ usdc: bigint; eth: bigint }> {
  const pc = publicClient(env);
  const [usdc, eth] = await Promise.all([
    pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    pc.getBalance({ address }),
  ]);
  return { usdc, eth };
}

type LiveOwnAgent = OwnAgent & { eth: string; keyIndex: number; nameStatus: NameInfo['status'] | 'unknown'; nameProgress: NameInfo | null };

async function ownAgent(env: Env, row: UserAgentRow): Promise<LiveOwnAgent> {
  const [b, name] = await Promise.all([balances(env, row.address), names(env).get(row.address)]);
  return {
    name: fullName(row.label),
    address: row.address,
    balance: b.usdc.toString(),
    eth: (Number(b.eth) / 1e18).toFixed(5),
    keyIndex: row.keyIndex,
    nameStatus: name?.status ?? 'unknown',
    nameProgress: name,
  };
}

/** GET /api/agents/connect (live) */
export async function liveGetConnect(request: Request, env: Env): Promise<Response> {
  const user = sessionUser(request, env);
  const row = user ? await tokens(env).agentOf(user.address) : null;
  const me = user ? user.ensName.split('.')[0]! : 'my';
  const candidates = [`${me}-agent`, `${me}-quant`, `${me}-scout`].filter((l) => 'label' in checkAgentLabel(l));
  const free = await Promise.all(candidates.map(async (l) => !(await tokens(env).agentByLabel(l)) && !(await names(env).byLabel(l))));
  const body: ConnectResponse = {
    mcpUrl: MCP_URL,
    a2aUrl: A2A_CARD_URL,
    parent: SEPOLIA.ensParent,
    tools: [...AGENT_TOOLS],
    perBetCap: PER_BET_CAP,
    agent: row ? await ownAgent(env, row) : null,
    suggestions: candidates.filter((_, i) => free[i]),
  };
  return json(body);
}

/** POST /api/agents (live) */
export async function liveClaimAgent(request: Request, env: Env): Promise<Response> {
  const user = sessionUser(request, env);
  if (!user) return error(401, 'sign in first');
  let raw: unknown;
  try {
    raw = ((await request.json()) as { label?: unknown }).label;
  } catch {
    return error(400, 'expected a JSON body');
  }
  const checked = checkAgentLabel(raw);
  if ('error' in checked) return error(400, checked.error);
  const existing = await tokens(env).agentOf(user.address);
  if (existing) return error(409, `you already have ${fullName(existing.label)}`);
  if (await names(env).byLabel(checked.label)) return error(409, `${fullName(checked.label)} is taken`);

  const claimed = await tokens(env).claim(user.address, user.ensName, checked.label);
  if ('error' in claimed) return error(409, claimed.error);
  const row = claimed.agent;
  try {
    await names(env).ensure({ address: row.address, label: row.label, kind: 'agent', keyIndex: row.keyIndex, texts: agentTexts(user.ensName) });
  } catch (err) {
    await tokens(env).release(row.n);
    const msg = err instanceof Error ? err.message : String(err);
    return error(/taken/.test(msg) ? 409 : 502, msg.slice(0, 200));
  }
  const body: AgentResponse = { ok: true, agent: await ownAgent(env, row) };
  return json(body, { status: 201 });
}

/** POST /api/agents/:name/fund { amount } (live) */
export async function liveFundAgent(request: Request, env: Env, name: string): Promise<Response> {
  const user = sessionUser(request, env);
  const session = readSession(request, env);
  if (!user || !session) return error(401, 'sign in first');
  const row = await tokens(env).agentOf(user.address);
  if (!row || fullName(row.label) !== name) return error(403, `only the owner can fund ${name}`);
  let amount: bigint;
  try {
    const raw = ((await request.json()) as { amount?: unknown }).amount;
    if (typeof raw !== 'string' || !/^\d{1,15}$/.test(raw)) throw new Error();
    amount = BigInt(raw);
  } catch {
    return error(400, 'amount must be USDC base units as a string');
  }
  if (amount < 1_000_000n || amount > 100_000_000n) return error(400, 'fund $1 to $100 at a time');
  if (session.k !== 'test') {
    return error(409, `send ${Number(amount) / 1e6} USDC (and a little Sepolia ETH for gas) from your wallet to ${row.address}; its balance updates when it lands`);
  }
  const mine = await publicClient(env).readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [user.address] });
  if (mine < amount) return error(409, `not enough USDC: you have ${Number(mine) / 1e6}`);
  try {
    await sendAs(env, KEY_INDEX.testUser(session.n), [
      { to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [row.address, amount] }), label: 'fund-agent' },
    ]);
  } catch (err) {
    return error(502, `the transfer did not go through: ${String(err).slice(0, 200)}`);
  }
  const body: AgentResponse = { ok: true, agent: await ownAgent(env, row) };
  return json(body, { status: 201 });
}
