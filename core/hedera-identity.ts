// Who the two Hedera agents are, on chain (D87): an ERC-8004 entry each in the registry on Hedera testnet,
// an HCS-14 universal agent id (UAID), and an ENS name on Sepolia under hedera.agent.oddsdesk.eth.
// Pure: no I/O, no Node-only imports (the /hedera page and the Agents page use it too).
//
// The ERC-8004 numbers and transactions are written to deployments/hedera-testnet.json (`identity`) by
// scripts/hedera/register.ts; until then they are absent and the page says "not registered yet".

import { sha384 } from '@noble/hashes/sha2.js';
import type { Hex } from 'viem';
import deployment from '../deployments/hedera-testnet.json';
import { HEDERA, type Role } from './hedera';
import { SEPOLIA } from './chain';
import { NETWORK_ORIGIN, MCP_URL, A2A_CARD_URL } from './network';

export type AgentRole = Exclude<Role, 'owner'>;

/** The official ERC-8004 IdentityRegistry, at the same address on Hedera testnet (contract 0.0.7919997) as on Sepolia. */
export const HEDERA_IDENTITY_REGISTRY: Hex = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
export const HEDERA_IDENTITY_CONTRACT_ID = '0.0.7919997';

/** The ENS parent the Hedera names sit under (Sepolia ENSv2). */
export const HEDERA_ENS_PARENT: string = SEPOLIA.ensParent;
/** The fifth department under the desk agent (D87). Stored labels are the dotted path below the parent (D62). */
export const HEDERA_DEPT_LABEL = 'hedera.agent';
export const HEDERA_DEPT_NAME = `${HEDERA_DEPT_LABEL}.${HEDERA_ENS_PARENT}`;

export interface HederaAgentIdentity {
  role: AgentRole;
  /** The leaf of its ENS name, also the path of its registration file. */
  leaf: string;
  /** Stored label below the parent ("hbar-formula.hedera.agent"). */
  label: string;
  name: string;
  /** Its Hedera account and EVM alias (the same ECDSA key; ENSIP-28 lists the alias, never the long-zero form). */
  accountId: string;
  address: Hex;
  /** One line for agent-context and the registration file. */
  context: string;
}

const AGENT = (role: AgentRole, leaf: string, context: string): HederaAgentIdentity => ({
  role,
  leaf,
  label: `${leaf}.${HEDERA_DEPT_LABEL}`,
  name: `${leaf}.${HEDERA_DEPT_NAME}`,
  accountId: HEDERA.agents[role].accountId,
  address: HEDERA.agents[role].address as Hex,
  context,
});

export const HEDERA_AGENTS: Record<AgentRole, HederaAgentIdentity> = {
  quoter: AGENT(
    'quoter',
    'hbar-formula',
    'The formula agent on Hedera testnet: prices HBAR, BTC and ETH bets from Chainlink with one formula (no AI) and keeps an offer open on each asset. Every quote is on its HCS topic.',
  ),
  aiAgent: AGENT(
    'aiAgent',
    'hbar-thinker',
    'The AI agent on Hedera testnet: each minute it asks a model whether to take, post or pass, writes the decision and its reason to HCS first, and acts only inside code-checked limits.',
  ),
};

export const HEDERA_AGENT_ROLES: readonly AgentRole[] = ['quoter', 'aiAgent'];
export const hederaAgentByLeaf = (leaf: string): HederaAgentIdentity | undefined => Object.values(HEDERA_AGENTS).find((a) => a.leaf === leaf);

/** Where each agent's ERC-8004 entry points (agentURI). Served by the Worker. */
export const hederaRegistrationUrl = (leaf: string): string => `${NETWORK_ORIGIN}/api/hedera/agents/${leaf}/registration.json`;
export const HEDERA_PAGE_URL = `${NETWORK_ORIGIN}/hedera`;

/** ENSIP-26 endpoints a Hedera name carries: the network's MCP server and A2A card (Hedera tools live there), and the page. */
export const hederaEndpoints = (): Record<string, string> => ({
  'agent-endpoint[mcp]': MCP_URL,
  'agent-endpoint[a2a]': A2A_CARD_URL,
  'agent-endpoint[web]': HEDERA_PAGE_URL,
});

// ---- what scripts/hedera/register.ts recorded ------------------------------------------------------

export interface Registered {
  agentId: number;
  tx: string;
  uaid: string;
}
const recorded = (deployment as { identity?: { agents?: Partial<Record<AgentRole, Registered>> } }).identity?.agents ?? {};
/** The agent's ERC-8004 entry and UAID, once registered. */
export const registeredOf = (role: AgentRole): Registered | null => recorded[role] ?? null;

// ---- HCS-14: a universal agent id (uaid:aid) -----------------------------------------------------
// Reproduces @hashgraphonline/standards-sdk 0.1.192 createUaid(data) (hcs-14/did.ts, canonical.ts):
// trim the strings, lower-case registry and protocol, sort skills, serialize in the fixed key order
// skills, name, nativeId, protocol, registry, version, SHA-384 the JSON, base58 (Bitcoin alphabet), then
// append ;uid=…;registry=…;nativeId=… . Checked against the SDK's own output in test/hedera-identity.test.ts.

export interface CanonicalAgentData {
  registry: string;
  name: string;
  version: string;
  protocol: string;
  nativeId: string;
  skills: number[];
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i]!;
    for (let j = 0; j < digits.length; j++) {
      const v = (digits[j]! << 8) + carry;
      digits[j] = v % 58;
      carry = (v / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]!];
  return out;
}

export function canonicalJson(d: CanonicalAgentData): string {
  return JSON.stringify({
    skills: [...d.skills].sort((a, b) => a - b),
    name: d.name.trim(),
    nativeId: d.nativeId.trim(),
    protocol: d.protocol.trim().toLowerCase(),
    registry: d.registry.trim().toLowerCase(),
    version: d.version.trim(),
  });
}

export function uaidAid(d: CanonicalAgentData, uid = '0'): string {
  const id = base58(sha384(new TextEncoder().encode(canonicalJson(d))));
  return `uaid:aid:${id};uid=${uid};registry=${d.registry.trim().toLowerCase()};nativeId=${d.nativeId.trim()}`;
}

/** The facts our UAIDs hash: the ERC-8004 registry on Hedera testnet, the ENS name, and the Hedera account (CAIP-10). */
export function hederaAgentData(a: HederaAgentIdentity): CanonicalAgentData {
  return { registry: 'erc-8004', name: a.name, version: '1.0.0', protocol: 'erc-8004', nativeId: `hedera:testnet:${a.accountId}`, skills: [] };
}
/** uid is the agent's number in the ERC-8004 registry, so the id names the entry it was derived with. */
export const hederaUaid = (a: HederaAgentIdentity, agentId: number | string): string => uaidAid(hederaAgentData(a), String(agentId));

// ---- the ERC-8004 registration file -----------------------------------------------------------------

export function hederaRegistrationFile(a: HederaAgentIdentity, reg: Registered | null): Record<string, unknown> {
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: a.name,
    description: a.context,
    services: [
      { name: 'ENS', endpoint: a.name, version: 'v1' },
      { name: 'web', endpoint: HEDERA_PAGE_URL },
      { name: 'MCP', endpoint: MCP_URL, version: '2026-07-28' },
      { name: 'A2A', endpoint: A2A_CARD_URL, version: '1.0' },
      { name: 'HCS', endpoint: `hcs://${HEDERA.topic}`, description: 'Its decision log (Hedera Consensus Service topic).' },
      { name: 'agentWallet', endpoint: `eip155:${HEDERA.chainId}:${a.address}` },
      { name: 'hederaAccount', endpoint: `hedera:testnet:${a.accountId}` },
      ...(reg ? [{ name: 'HCS-14', endpoint: reg.uaid }] : []),
    ],
    x402Support: false,
    active: true,
    registrations: reg ? [{ agentId: reg.agentId, agentRegistry: `eip155:${HEDERA.chainId}:${HEDERA_IDENTITY_REGISTRY}` }] : [],
    supportedTrust: ['reputation'],
  };
}

// ---- links --------------------------------------------------------------------------------------------

export const hashscanContract = (id = HEDERA_IDENTITY_CONTRACT_ID) => `${HEDERA.explorer}/contract/${id}`;
export const hederaEnsExplorer = (name: string) => `https://sepolia.explorer.ens.domains/${name}`;
