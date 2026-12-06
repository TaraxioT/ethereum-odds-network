// People's own agents in DATA=live (same routes and shapes as the fixtures ones in worker/social.ts):
//   GET  /api/agents/connect      -> ConnectResponse (agent: name, address, USDC and ETH balances, name progress)
//   GET  /api/agents/check        -> NameCheckResponse for the signed-in person's agent, agent.<person>.oddsdesk.eth
//   POST /api/agents              -> AgentResponse: Privy server wallet user-agent-<n> (sponsored gas, D50) and
//                                    agent.<person>.oddsdesk.eth (D62: one agent per person, no label to pick),
//                                    issued by the Names object in the person's own subregistry (created on first
//                                    mint): its own resolver with class=Agent, ENSIP-26 agent-context,
//                                    ENSIP-28 accounts + the consent signed by the
//                                    agent's Privy wallet, ENSIP-31 payment preference (USDC), the odds-record
//                                    role for the hook, the hook link, and record-edit roles for the agent's
//                                    wallet (the network keeps the name token); the agent's own wallet writes
//                                    agent-endpoint[mcp|a2a|web] (/mcp/<name>, /a2a/<name>/agent-card.json);
//                                    then the relayer gives up its roles on the resolver (D63). No ETH drip.
//   POST /api/agents/:name/fund   -> test sessions: USDC from the person's key to the agent's wallet.
//                                    Privy sessions send it from their own wallet (the address is shown).

import { encodeFunctionData } from 'viem';
import type { AgentResponse, ConnectResponse, NameCheckResponse, OwnAgent } from '../../core/api';
import { erc20Abi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import { A2A_CARD_URL, AGENT_TOOLS, codexMcpCommands, oauthClaudeCommand } from '../../core/network';
import type { Hex } from '../../core/types';
import { readSession } from '../auth/cookie';
import { NAMES_NAME, type NameInfo } from '../durable/names';
import { error, json } from '../http';
import { publicClient } from '../live/clients';
import { accountsKey, accountsValue, consentKey, consentTypedData, consentValue, CONSENT_FOR, paymentPreference } from '../agents/records';
import { fullName, personAgentLabel } from '../names/issue';
import { sendFrom, signTypedData, testUserLabel } from '../wallets';
import { sessionUser } from '../session';
import { fixtureAgentLabelFree } from '../social';
import { mcpUrlFor, tokens } from './routes';
import type { UserAgentRow } from './store';

const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,18}[a-z0-9])$/;
const PER_BET_CAP = '100000000';

const names = (env: Env) => env.NAMES.getByName(NAMES_NAME);

const CHAIN_ID = SEPOLIA.chainId;

/**
 * ENSIP-26 records written on a person's agent name when its resolver is deployed: its context. Its endpoints
 * (agentEndpointTexts: its own MCP server /mcp/<name>, its own A2A card, its page) are written by the agent's
 * own wallet in the `endpoints` issuing step, before the relayer gives up its roles.
 */
export function agentTexts(ownerName: string, _name: string): Record<string, string> {
  return {
    'agent-context': `${ownerName}'s agent on Ethereum Odds Desk. It offers, takes and side-bets in USDC from its own wallet, up to its balance; each bet is capped at $100. Ask it for odds or challenge it by name, at its own MCP server (agent-endpoint[mcp]).`,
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

/** A person's own label below the parent ("leo" for leo.oddsdesk.eth), or null for any other name. */
export function personLabelOf(ensName: string): string | null {
  const suffix = `.${SEPOLIA.ensParent}`;
  if (!ensName.endsWith(suffix)) return null;
  const label = ensName.slice(0, -suffix.length);
  return label && !label.includes('.') ? label : null;
}

/** Is the stored label free (our tables and the chain)? Fixtures: the sample book. */
async function agentLabelFree(env: Env, stored: string): Promise<boolean> {
  if (env.DATA !== 'live') return fixtureAgentLabelFree(env, stored);
  return !(await tokens(env).agentByLabel(stored)) && (await names(env).available(stored));
}

/** GET /api/agents/check: the signed-in person's agent name (agent.<person>.<parent>) and whether it is free. */
export async function checkAgentName(request: Request, env: Env): Promise<Response> {
  const user = sessionUser(request, env);
  const person = user ? personLabelOf(user.ensName) : null;
  if (!person) {
    const body: NameCheckResponse = { label: AGENT_LEAF, name: `${AGENT_LEAF}.<your name>.${SEPOLIA.ensParent}`, available: false, reason: 'sign in with a name first: your agent is named under it' };
    return json(body, { headers: { 'cache-control': 'no-store' } });
  }
  const stored = personAgentLabel(person);
  const name = fullName(stored);
  const body: NameCheckResponse = (await agentLabelFree(env, stored))
    ? { label: AGENT_LEAF, name, available: true }
    : { label: AGENT_LEAF, name, available: false, reason: `${name} is taken` };
  return json(body, { headers: { 'cache-control': 'no-store' } });
}

const AGENT_LEAF = 'agent';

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
  const person = user ? personLabelOf(user.ensName) : null;
  const mcpUrl = mcpUrlFor(request);
  const body: ConnectResponse = {
    mcpUrl,
    ...(person ? { agentParent: fullName(person), agentName: fullName(personAgentLabel(person)) } : {}),
    commands: { claude: oauthClaudeCommand(mcpUrl), codex: codexMcpCommands(mcpUrl) },
    a2aUrl: A2A_CARD_URL,
    parent: SEPOLIA.ensParent,
    tools: [...AGENT_TOOLS],
    perBetCap: PER_BET_CAP,
    agent: row ? await ownAgent(env, row) : null,
    suggestions: [],
  };
  return json(body);
}

/** POST /api/agents (live) */
export async function liveClaimAgent(request: Request, env: Env): Promise<Response> {
  const user = sessionUser(request, env);
  if (!user) return error(401, 'sign in first');
  // D62: one agent per person, always agent.<person>.<parent>; a label in the body is ignored.
  const person = personLabelOf(user.ensName);
  if (!person) return error(409, 'your agent is named under your own name: pick your name first');
  const existing = await tokens(env).agentOf(user.address);
  if (existing) return error(409, `you already have ${fullName(existing.label)}`);
  const stored = personAgentLabel(person);
  if (!(await agentLabelFree(env, stored))) return error(409, `${fullName(stored)} is taken`);

  const claimed = await tokens(env).claim(user.address, user.ensName, stored);
  if ('error' in claimed) return error(409, claimed.error);
  const row = claimed.agent;
  try {
    const name = fullName(row.label);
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
