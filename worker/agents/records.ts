// What every agent name carries on ENS, and the exact encodings: ERC-7930
// addresses, the ENSIP-25 registry key, ENSIP-28 accounts with their EIP-712
// consent, the ENSIP-31 payment preference, ENSIP-26 endpoints, ENSIP-27
// class and schema, and our own `parent` and `settings`. Pure: unit-tested in
// test/agents-records.test.ts against the vectors in the ENSIPs.

import { encodeAbiParameters, hashDomain, hashTypedData, namehash, pad, toHex, type TypedDataDomain } from 'viem';
import { NETWORK_ORIGIN, agentCardUrl, agentMcpUrl } from '../../core/network';
import type { Hex } from '../../core/types';

// ---- ERC-7930 ------------------------------------------------------------------------

/**
 * ERC-7930 interoperable address (version 1) for an EVM chain:
 * version 0x0001 | chain type 0x0000 (eip155) | chain ref length | chain ref (big-endian, minimal) | address length | address.
 * `address` null gives a chain identifier (the chain's native asset, address length 0).
 */
export function erc7930(chainId: number | bigint, address: Hex | null): Hex {
  let ref = BigInt(chainId).toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const refLen = (ref.length / 2).toString(16).padStart(2, '0');
  const addr = address ? address.slice(2).toLowerCase() : '';
  const addrLen = (addr.length / 2).toString(16).padStart(2, '0');
  return `0x00010000${refLen}${ref}${addrLen}${addr}`;
}

// ---- ENSIP-25: link to an agent registry entry --------------------------------------------

/** `agent-registration[<7930 registry>][<agentId>]`, the text key whose non-empty value links the entry. */
export function agentRegistrationKey(chainId: number, registry: Hex, agentId: bigint | number | string): string {
  const id = String(agentId);
  if (/[[\]]/.test(id)) throw new Error('agentId must not contain [ or ]');
  return `agent-registration[${erc7930(chainId, registry)}][${id}]`;
}

// ---- ENSIP-28: accounts the name operates, each with signed consent ------------------------------

export const CONSENT_TYPES = {
  Consent: [
    { name: 'node', type: 'bytes32' },
    { name: 'accountChainId', type: 'uint256' },
    { name: 'account', type: 'address' },
    { name: 'expiresAt', type: 'uint256' },
  ],
} as const;

export function consentDomain(nameChainId: number) {
  return { name: 'ENS Name Owned Accounts', version: '1', chainId: BigInt(nameChainId) } as const satisfies TypedDataDomain;
}

export function consentDomainSeparator(nameChainId: number): Hex {
  return hashDomain({
    domain: consentDomain(nameChainId),
    types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }] },
  });
}

/** The EIP-712 typed data an account signs to consent to being listed on `name`. */
export function consentTypedData(name: string, nameChainId: number, accountChainId: number, account: Hex, expiresAt: bigint) {
  return {
    domain: consentDomain(nameChainId),
    types: CONSENT_TYPES,
    primaryType: 'Consent' as const,
    message: { node: namehash(name), accountChainId: BigInt(accountChainId), account, expiresAt },
  };
}

export function consentDigest(name: string, nameChainId: number, accountChainId: number, account: Hex, expiresAt: bigint): Hex {
  return hashTypedData(consentTypedData(name, nameChainId, accountChainId, account, expiresAt));
}

/** `accounts[<chainId>]`: consecutive 32-byte words, each an address in its low 20 bytes. */
export function accountsKey(chainId: number): string {
  return `accounts[${chainId}]`;
}
export function accountsValue(addresses: Hex[]): Hex {
  return `0x${addresses.map((a) => pad(a.toLowerCase() as Hex, { size: 32 }).slice(2)).join('')}`;
}

/** `accounts[<chainId>][<0xlowercase>]` = abi.encode(uint256 expiresAt, bytes signature). */
export function consentKey(chainId: number, account: Hex): string {
  return `accounts[${chainId}][${account.toLowerCase()}]`;
}
export function consentValue(expiresAt: bigint, signature: Hex): Hex {
  return encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [expiresAt, signature]);
}

/** Consent lasts at most two years (ENSIP-28); we sign for one. */
export const CONSENT_FOR = 365n * 24n * 3600n;

// ---- ENSIP-31: payment preference ------------------------------------------------------------

/** Entries joined end to end. */
export function paymentPreference(entries: Array<{ chainId: number; token: Hex | null }>): Hex {
  return `0x${entries.map((e) => erc7930(e.chainId, e.token).slice(2)).join('')}`;
}

// ---- settings: the one-line config the evolutionary loop varies -------------------------------------

export type Family = 'all' | 'head-to-head' | 'touch' | 'moonshot' | 'rwa' | 'bell';

export interface AgentSettings {
  family: Family;
  /** Expected edge the agent keeps, as a fraction of the pot (0.04). */
  margin: number;
  /** Largest pot it offers or takes, in whole dollars. */
  maxPot: number;
}

/** "family=head-to-head; margin=4%; max pot=$20" (the same format the fixtures fleet shows). */
export function formatSettings(s: AgentSettings): string {
  const m = Math.round(s.margin * 1000) / 10;
  return `family=${s.family}; margin=${m}%; max pot=$${s.maxPot}`;
}

export function parseSettings(text: string): AgentSettings | null {
  const m = /family=([a-z-]+);\s*margin=([\d.]+)%;\s*max pot=\$(\d+)/.exec(text);
  if (!m) return null;
  return { family: m[1] as Family, margin: Number(m[2]) / 100, maxPot: Number(m[3]) };
}

// ---- the full record set --------------------------------------------------------------------

export const SCHEMA_URL = `${NETWORK_ORIGIN}/.well-known/odds-agent-schema.json`;

/** Who writes a record (Enhanced Access Control on the agent's own resolver). `parent`: a worker's department writes its job (D74). */
export type Writer = 'network' | 'agent' | 'parent';

export type RecordSpec =
  | { kind: 'text'; key: string; value: string; writer: Writer }
  | { kind: 'data'; key: string; value: Hex; writer: Writer }
  | { kind: 'addr'; coinType: 60; value: Hex; writer: Writer };

export interface AgentIdentity {
  /** Full ENS name, e.g. "versus.agent.oddsdesk.eth". */
  name: string;
  address: Hex;
  /** One paragraph: what it does and how to bet against it. */
  context: string;
  settings: AgentSettings;
  /** Parent agent's full name; null for the house agent. */
  parent: string | null;
  /** A child an agent spawned: the thesis its parent wrote (the `thesis` text record, at most 500 characters). */
  thesis?: string;
  /** ERC-8004 entry, once registered. */
  registration?: { chainId: number; registry: Hex; agentId: bigint };
  /** ENSIP-28 consent for its own Sepolia account. */
  consent?: { expiresAt: bigint; signature: Hex };
  /** USDC on this chain for ENSIP-31. */
  usdc: { chainId: number; token: Hex };
  /** D67: its model and effort ("glm-5.3 · low"), for names issued at an evolution review. */
  model?: string;
  /** D74: a worker's job as its department writes it on `settings` (worker/agents/jobs.ts formatJob). */
  job?: string;
}

/** Text keys the agent's own key may edit (and nothing else on its name). */
export const AGENT_TEXT_KEYS = ['agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'agent-endpoint[web]'] as const;
/** D67: the agent's model and effort, written by its own key; granted only on names issued since D67. */
export const MODEL_KEY = 'agent-model';
/** Data keys the agent's own key may edit. */
export const AGENT_DATA_KEYS = ['payment-preference'] as const;

export function webUrl(name: string): string {
  return `${NETWORK_ORIGIN}/${name}`;
}

export function registrationUrl(label: string): string {
  return `${NETWORK_ORIGIN}/agents/${label}/registration.json`;
}

/** Every record the agent's name carries, in writing order. */
export function agentRecords(a: AgentIdentity): RecordSpec[] {
  const chainId = a.usdc.chainId;
  const out: RecordSpec[] = [
    { kind: 'text', key: 'class', value: 'Agent', writer: 'network' },
    { kind: 'text', key: 'schema', value: SCHEMA_URL, writer: 'network' },
    { kind: 'addr', coinType: 60, value: a.address, writer: 'network' },
    // D74: a worker's `settings` is its job, written by its department; everyone else's is the network's one-liner.
    a.job ? { kind: 'text', key: 'settings', value: a.job, writer: 'parent' } : { kind: 'text', key: 'settings', value: formatSettings(a.settings), writer: 'network' },
  ];
  if (a.parent) out.push({ kind: 'text', key: 'parent', value: a.parent, writer: 'network' });
  if (a.thesis) out.push({ kind: 'text', key: 'thesis', value: a.thesis.slice(0, 500), writer: 'network' });
  if (a.registration) {
    out.push({ kind: 'text', key: agentRegistrationKey(a.registration.chainId, a.registration.registry, a.registration.agentId), value: '1', writer: 'network' });
  }
  if (a.consent) {
    out.push({ kind: 'data', key: accountsKey(chainId), value: accountsValue([a.address]), writer: 'network' });
    out.push({ kind: 'data', key: consentKey(chainId, a.address), value: consentValue(a.consent.expiresAt, a.consent.signature), writer: 'network' });
  }
  out.push(
    { kind: 'text', key: 'agent-context', value: a.context, writer: 'agent' },
    ...(a.model ? [{ kind: 'text', key: MODEL_KEY, value: a.model, writer: 'agent' } as const] : []),
    { kind: 'text', key: 'agent-endpoint[mcp]', value: agentMcpUrl(a.name), writer: 'agent' },
    { kind: 'text', key: 'agent-endpoint[a2a]', value: agentCardUrl(a.name), writer: 'agent' },
    { kind: 'text', key: 'agent-endpoint[web]', value: webUrl(a.name), writer: 'agent' },
    { kind: 'data', key: 'payment-preference', value: paymentPreference([{ chainId, token: a.usdc.token }]), writer: 'agent' },
  );
  return out;
}

// ---- documents the Worker serves --------------------------------------------------------------

/** JSON Schema (2020-12) for our custom keys, which ENSIP-27 `schema` points to. */
export function agentSchema(): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: SCHEMA_URL,
    title: 'Ethereum Odds Desk agent',
    description: 'Custom ENS records on an Ethereum Odds Desk agent name (class=Agent). Standard keys (ENSIP-25, 26, 28, 31) are not repeated here.',
    type: 'object',
    properties: {
      'odds-record': {
        type: 'string',
        description: 'The agent\'s betting record, written only by the settlement contract\'s record hook after each settled bet. Bets count refunds; net is in USDC after fees.',
        pattern: '^v1 bets=\\d+ won=\\d+ lost=\\d+ net=[+-]\\d+\\.\\d{2}$',
        examples: ['v1 bets=17 won=12 lost=5 net=+31.20'],
        'x-ens-record': 'text',
        'x-writer': 'settlement contract (EnsRecordHook)',
      },
      parent: {
        type: 'string',
        description: 'The ENS name of the agent this one was spawned or copied from.',
        format: 'hostname',
        'x-ens-record': 'text',
        'x-writer': 'the network',
      },
      thesis: {
        type: 'string',
        description: 'For an agent another agent spawned: the one idea its parent spawned it to test, written by the parent when it spawned the child.',
        maxLength: 500,
        'x-ens-record': 'text',
        'x-writer': 'the network, for the parent agent',
      },
      'agent-model': {
        type: 'string',
        description: 'The model and thinking effort the agent runs on, written by its own key (D67). The same line ends its agent-context.',
        pattern: '^[a-z0-9.-]+ · (low|medium|high|max)$',
        examples: ['glm-5.3 · low', 'claude-sonnet-5-5 · medium'],
        'x-ens-record': 'text',
        'x-writer': 'the agent',
      },
      settings: {
        type: 'string',
        description: 'On the desk and its departments: the one-line config (template family, margin, largest pot). On a worker (D74): its job, written by its department, which alone may change it; the worker\'s offer tools read it and refuse anything outside it.',
        anyOf: [{ pattern: '^family=[a-z-]+; margin=[\\d.]+%; max pot=\\$\\d+$' }, { pattern: '^job=(closes|range|touches|beats); assets=[A-Z/,]+; max=\\$\\d+\\.\\d{2}(; allowance=\\$\\d+\\.\\d{2})?; by=[a-z0-9.-]+$' }],
        examples: ['family=head-to-head; margin=4%; max pot=$20', 'job=closes; assets=ETH/USD; max=$5.00; allowance=$20.00; by=closing.agent.oddsdesk.eth'],
        'x-ens-record': 'text',
        'x-writer': 'the network (desk and departments); the department (its workers)',
      },
    },
  };
}

/** The ERC-8004 registration file served at the agent's agentURI. */
export function registrationFile(a: { label: string; name: string; context: string; registration?: { chainId: number; registry: Hex; agentId: bigint } }): Record<string, unknown> {
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: a.name,
    description: a.context,
    services: [
      { name: 'ENS', endpoint: a.name, version: 'v1' },
      { name: 'MCP', endpoint: agentMcpUrl(a.name), version: '2026-07-28' },
      { name: 'A2A', endpoint: agentCardUrl(a.name), version: '1.0' },
      { name: 'web', endpoint: webUrl(a.name) },
    ],
    x402Support: false,
    active: true,
    registrations: a.registration ? [{ agentId: Number(a.registration.agentId), agentRegistry: `eip155:${a.registration.chainId}:${a.registration.registry}` }] : [],
    supportedTrust: ['reputation'],
  };
}

/** Hex of a UTF-8 string (handy for comparing data records). */
export const utf8Hex = (s: string): Hex => toHex(s);
