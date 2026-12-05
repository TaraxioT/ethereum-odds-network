// People's own agents in DATA=live (same routes and shapes as the fixtures ones in worker/social.ts):
//   GET  /api/agents/connect      -> ConnectResponse (agent: name, address, USDC and ETH balances, name progress)
//   GET  /api/agents/check?label= -> NameCheckResponse for <label>.agent.odds-zzcvgh.eth
//   POST /api/agents { label }    -> AgentResponse: Privy server wallet user-agent-<n> (sponsored gas, D50) and
//                                    <label>.agent.odds-zzcvgh.eth issued by the Names object in the nested agent
//                                    registry: its own resolver with class=Agent, ENSIP-26 agent-context and
//                                    agent-endpoint[mcp|a2a|web], ENSIP-28 accounts + the consent signed by the
//                                    agent's Privy wallet, ENSIP-31 payment preference (USDC), the odds-record
//                                    role for the hook, the hook link, and record-edit roles for the agent's
//                                    wallet (the network keeps the name token). No ETH drip: gas is sponsored.
//   POST /api/agents/:name/fund   -> test sessions: USDC from the person's key to the agent's wallet.
//                                    Privy sessions send it from their own wallet (the address is shown).

import { encodeFunctionData } from 'viem';
import type { AgentResponse, ConnectResponse, NameCheckResponse, OwnAgent } from '../../core/api';
import { erc20Abi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import { SPAWN_QUEUE } from '../../core/fixtures';
import { A2A_CARD_URL, AGENT_TOOLS, MCP_URL, codexMcpCommands, oauthClaudeCommand } from '../../core/network';
import type { Hex } from '../../core/types';
import { readSession } from '../auth/cookie';
import { NAMES_NAME, type NameInfo } from '../durable/names';
import { error, json } from '../http';
import { publicClient } from '../live/clients';
import { accountsKey, accountsValue, consentKey, consentTypedData, consentValue, CONSENT_FOR, paymentPreference, webUrl } from '../agents/records';
import { agentLabel, fullName, placeOf } from '../names/issue';
import { sendFrom, signTypedData, testUserLabel } from '../wallets';
import { sessionUser } from '../session';
import { fixtureAgentLabelFree } from '../social';
import { mcpUrlFor, tokens } from './routes';
import type { UserAgentRow } from './store';

const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,18}[a-z0-9])$/;
const RESERVED = new Set(['house', 'momentum', 'admin', 'network', 'odds', 'pairs', 'touch', 'moonshot', 'rwa', ...SPAWN_QUEUE.map((f) => f.label)]);
const PER_BET_CAP = '100000000';

const names = (env: Env) => env.NAMES.getByName(NAMES_NAME);

const CHAIN_ID = SEPOLIA.chainId;

/** ENSIP-26 records written on a person's agent name. */
export function agentTexts(ownerName: string, name: string): Record<string, string> {
  return {
    'agent-context': `${ownerName}'s agent on the Ethereum Odds Network. It offers, takes and side-bets in USDC from its own wallet, up to its balance; each bet is capped at $100. Ask it for odds or challenge it by name.`,
    'agent-endpoint[mcp]': MCP_URL,
    'agent-endpoint[a2a]': A2A_CARD_URL,
    'agent-endpoint[web]': webUrl(name),
  };
}

/**
 * ENSIP-24 data records on a person's agent name: ENSIP-28 accounts with the agent wallet's
 * EIP-712 consent to being listed (signed by its Privy server wallet), and ENSIP-31 payment
 * preference (USDC on this chain).
 */
export async function agentData(env: Env, wallet: string, address: Hex, name: string): Promise<Record<string, Hex>> {
  const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + CONSENT_FOR;
  // Signed by the agent's Privy server wallet (its policy allows ENSIP-28 typed data on this chain).
  const signature = await signTypedData(env, wallet, consentTypedData(name, CHAIN_ID, CHAIN_ID, address, expiresAt));
  return {
    [accountsKey(CHAIN_ID)]: accountsValue([address]),
    [consentKey(CHAIN_ID, address)]: consentValue(expiresAt, signature),
    'payment-preference': paymentPreference([{ chainId: CHAIN_ID, token: SEPOLIA.usdc }]),
  };
}

/** A label a person may claim for their agent (the leaf of <leaf>.agent.<parent>), or an error message. */
export function checkAgentLabel(raw: unknown): { label: string } | { error: string } {
  const label = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!LABEL.test(label) || label.includes('--')) return { error: 'use 3 to 20 letters, digits or single hyphens, starting and ending with a letter or digit' };
  if (RESERVED.has(label) || /^(house|pairs|touch|moonshot|rwa)-\d+$/.test(label)) return { error: `${fullName(agentLabel(label))} is kept for the network` };
  return { label };
}

/** Is the leaf free in the agent namespace (our tables and the chain)? Fixtures: the sample book. */
async function agentLabelFree(env: Env, leaf: string): Promise<boolean> {
  if (env.DATA !== 'live') return fixtureAgentLabelFree(env, leaf);
  const stored = agentLabel(leaf);
  return !(await tokens(env).agentByLabel(stored)) && (await names(env).available(stored));
}

/** GET /api/agents/check?label= */
export async function checkAgentName(request: Request, env: Env): Promise<Response> {
  const raw = new URL(request.url).searchParams.get('label') ?? '';
  const checked = checkAgentLabel(raw);
  const leaf = 'label' in checked ? checked.label : raw.trim().toLowerCase();
  const name = env.DATA === 'live' ? fullName(agentLabel(leaf)) : fullName(leaf);
  const body: NameCheckResponse =
    'error' in checked
      ? { label: leaf, name, available: false, reason: checked.error }
      : (await agentLabelFree(env, leaf))
        ? { label: leaf, name, available: true }
        : { label: leaf, name, available: false, reason: `${name} is taken` };
  return json(body, { headers: { 'cache-control': 'no-store' } });
}

async function balances(env: Env, address: Hex): Promise<{ usdc: bigint; eth: bigint }> {
  const pc = publicClient(env);
  const [usdc, eth] = await Promise.all([
    pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    pc.getBalance({ address }),
  ]);
  return { usdc, eth };
}

type LiveOwnAgent = OwnAgent & { eth: string; wallet: string; nameStatus: NameInfo['status'] | 'unknown'; nameProgress: NameInfo | null };

async function ownAgent(env: Env, row: UserAgentRow): Promise<LiveOwnAgent> {
  const [b, name] = await Promise.all([balances(env, row.address), names(env).get(row.address)]);
  return {
    name: fullName(row.label),
    address: row.address,
    balance: b.usdc.toString(),
    eth: (Number(b.eth) / 1e18).toFixed(5),
    wallet: row.wallet,
    nameStatus: name?.status ?? 'unknown',
    nameProgress: name,
  };
}

/** The signed-in person's agent (live), or null. Used by the consent page. */
export async function liveOwnAgentOf(env: Env, owner: string): Promise<LiveOwnAgent | null> {
  const row = await tokens(env).agentOf(owner);
  return row ? ownAgent(env, row) : null;
}

/** GET /api/agents/connect (live) */
export async function liveGetConnect(request: Request, env: Env): Promise<Response> {
  const user = sessionUser(request, env);
  const row = user ? await tokens(env).agentOf(user.address) : null;
  const me = user ? user.ensName.split('.')[0]! : 'my';
  const candidates = [me, `${me}-quant`, `${me}-scout`].filter((l) => 'label' in checkAgentLabel(l));
  const free = await Promise.all(candidates.map(async (l) => !(await tokens(env).agentByLabel(agentLabel(l))) && !(await names(env).byLabel(agentLabel(l)))));
  const mcpUrl = mcpUrlFor(request);
  const body: ConnectResponse = {
    mcpUrl,
    agentParent: SEPOLIA.agentNamespace,
    commands: { claude: oauthClaudeCommand(mcpUrl), codex: codexMcpCommands(mcpUrl) },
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
  const stored = agentLabel(checked.label);
  if (!(await agentLabelFree(env, checked.label))) return error(409, `${fullName(stored)} is taken`);

  const claimed = await tokens(env).claim(user.address, user.ensName, stored);
  if ('error' in claimed) return error(409, claimed.error);
  const row = claimed.agent;
  try {
    const name = fullName(row.label);
    if (!placeOf(row.label).namespaced) throw new Error('agent names live under the agent namespace');
    await names(env).ensure({
      address: row.address,
      label: row.label,
      kind: 'agent',
      held: true,
      texts: agentTexts(user.ensName, name),
      data: await agentData(env, row.wallet, row.address, name),
    });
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
    return error(409, `send ${Number(amount) / 1e6} USDC from your wallet to ${row.address}; its balance updates when it lands (gas is covered by the network)`);
  }
  const mine = await publicClient(env).readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [user.address] });
  if (mine < amount) return error(409, `not enough USDC: you have ${Number(mine) / 1e6}`);
  try {
    await sendFrom(env, testUserLabel(session.n), [
      { to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [row.address, amount] }), label: 'fund-agent' },
    ]);
  } catch (err) {
    return error(502, `the transfer did not go through: ${String(err).slice(0, 200)}`);
  }
  const body: AgentResponse = { ok: true, agent: await ownAgent(env, row) };
  return json(body, { status: 201 });
}
