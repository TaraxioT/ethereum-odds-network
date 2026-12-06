// D87: the Hedera agents' ENS names on Sepolia ENSv2, issued by the relayer through the same steps as every
// other name (worker/names/issue.ts runStep), then handed over (D63):
//
//   hedera.agent.oddsdesk.eth                  the fifth department under the desk agent; its account is the desk
//   hbar-formula.hedera.agent.oddsdesk.eth     the formula agent (Hedera 0.0.11747061)
//   hbar-thinker.hedera.agent.oddsdesk.eth     the AI agent (Hedera 0.0.11747066)
//
// Each name gets its own resolver, deployed with every record written at once:
//   addr(60)                                   the agent's EVM address (the same ECDSA key as its Hedera account)
//   class=Agent, parent, agent-context
//   agent-endpoint[mcp|a2a|web]                ENSIP-26
//   agent-registration[<7930 registry>][<id>]  ENSIP-25: its ERC-8004 entry on Hedera testnet (chain 296)
//   accounts[296] and accounts[296][<alias>]   ENSIP-28: the Hedera account by its EVM alias, with consent
//                                              signed by that Hedera key (never the long-zero address)
// No odds-record and no hook link: Hedera bets settle on Hedera, not through the Sepolia record hook.
// Steps: resolver, register, grants (the agent's own key may edit its context, endpoints and payment
// preference), revoke (the relayer gives up every role on the resolver). Every step reads the chain first,
// so POST /admin/hedera/names can be repeated until it reports every name done.

import { privateKeyToAccount } from 'viem/accounts';
import { HEDERA } from '../../core/hedera';
import {
  HEDERA_AGENTS,
  HEDERA_AGENT_ROLES,
  HEDERA_DEPT_LABEL,
  HEDERA_DEPT_NAME,
  HEDERA_ENS_PARENT,
  HEDERA_IDENTITY_REGISTRY,
  hederaEndpoints,
  registeredOf,
} from '../../core/hedera-identity';
import type { Hex } from '../../core/types';
import { CONSENT_FOR, accountsKey, accountsValue, agentRegistrationKey, consentKey, consentTypedData, consentValue } from '../agents/records';
import { runStep, type IssueState, type IssueStep } from '../names/issue';

const SEPOLIA_CHAIN_ID = 11155111;
const STEPS: IssueStep[] = ['resolver', 'register', 'grants', 'revoke'];

export interface Plan {
  label: string;
  name: string;
  address: Hex;
  key: string | undefined;
  parent: string;
  context: string;
  registration: { agentId: number } | null;
}

export function plans(env: Env): Plan[] {
  const dept: Plan = {
    label: HEDERA_DEPT_LABEL,
    name: HEDERA_DEPT_NAME,
    address: (HEDERA.desk?.address ?? '') as Hex,
    key: env.HEDERA_DESK_KEY,
    parent: `agent.${HEDERA_ENS_PARENT}`,
    context:
      'The Hedera department of the Odds Desk: two agents bet against each other on Hedera testnet, a formula and an AI model, with every decision on an HCS topic. Its account is the desk that writes the owner\'s answers.',
    registration: null,
  };
  const agents = HEDERA_AGENT_ROLES.map((role): Plan => {
    const a = HEDERA_AGENTS[role];
    const reg = registeredOf(role);
    return {
      label: a.label,
      name: a.name,
      address: a.address,
      key: role === 'quoter' ? env.HEDERA_QUOTER_KEY : env.HEDERA_AI_KEY,
      parent: HEDERA_DEPT_NAME,
      context: a.context,
      registration: reg ? { agentId: reg.agentId } : null,
    };
  });
  return [dept, ...agents];
}

const hex = (k: string): Hex => (k.startsWith('0x') ? k : `0x${k}`) as Hex;

/** Every record the name is born with, including the ENSIP-28 consent signed now by the Hedera key. */
export async function records(p: Plan): Promise<{ texts: Record<string, string>; data: Record<string, Hex> }> {
  const texts: Record<string, string> = { parent: p.parent, 'agent-context': p.context, ...hederaEndpoints() };
  if (p.registration) texts[agentRegistrationKey(HEDERA.chainId, HEDERA_IDENTITY_REGISTRY, p.registration.agentId)] = '1';
  const data: Record<string, Hex> = {};
  if (p.key) {
    const signer = privateKeyToAccount(hex(p.key));
    if (signer.address.toLowerCase() !== p.address.toLowerCase()) throw new Error(`the key for ${p.name} signs as ${signer.address}, not ${p.address}`);
    const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + CONSENT_FOR;
    const signature = await signer.signTypedData(consentTypedData(p.name, SEPOLIA_CHAIN_ID, HEDERA.chainId, p.address, expiresAt));
    data[accountsKey(HEDERA.chainId)] = accountsValue([p.address]);
    data[consentKey(HEDERA.chainId, p.address)] = consentValue(expiresAt, signature);
  }
  return { texts, data };
}

export interface NameResult {
  name: string;
  done: boolean;
  resolver?: Hex;
  txs: Hex[];
  error?: string;
}

/** Issue the department and both agents' names, in that order (a child needs its parent registered). */
export async function issueHederaNames(env: Env): Promise<NameResult[]> {
  const out: NameResult[] = [];
  for (const p of plans(env)) {
    const r: NameResult = { name: p.name, done: false, txs: [] };
    out.push(r);
    try {
      if (!/^0x[0-9a-fA-F]{40}$/.test(p.address)) throw new Error('no address for this name');
      if (p.label !== HEDERA_DEPT_LABEL && !p.registration) throw new Error('not registered in ERC-8004 yet: run scripts/hedera/register.ts');
      const { texts, data } = await records(p);
      const s: IssueState = { label: p.label, address: p.address, kind: 'agent', className: 'Agent', texts, data };
      for (const step of STEPS) {
        const res = await runStep(env, step, s);
        r.txs.push(...res.txs);
        if (res.resolver) s.resolver = r.resolver = res.resolver;
      }
      r.done = true;
    } catch (e) {
      r.error = String(e instanceof Error ? e.message : e).slice(0, 300);
      break; // the names below need this one
    }
  }
  return out;
}
