// An agent found by its ENS name: ENS is the routing table. DATA=live reads every record
// through the Universal Resolver (addr(60), class, agent-context, odds-record, endpoints,
// payment preference, ENSIP-28 accounts, the ERC-8004 link); DATA=fixtures reads the same
// records from the fixture resolver (core/fixtures.ts fixtureEnsRecords, via the profile).
// Our own tables only say who runs the agent (the desk's fleet, or a person's agent on its
// owner's model), never whether it exists.

import type { ProfileResponse } from '../../core/api';
import { CHAIN } from '../../core/chain';
import type { Hex } from '../../core/types';
import { AGENTS_NAME } from '../durable/agents';
import { getProfile as fixturesProfile } from '../social';
import { tokens } from '../tokens/routes';
import { IDENTITY_REGISTRY, readRecord } from './ens';
import { agentRegistrationKey } from './records';

const CHAIN_ID = CHAIN.chainId;
const PARENT = CHAIN.ensParent;

/** Text records read for every name. */
export const RESOLVED_TEXT_KEYS = [
  'class',
  'description',
  'agent-context',
  'agent-endpoint[mcp]',
  'agent-endpoint[a2a]',
  'agent-endpoint[web]',
  'odds-record',
  'parent',
  'thesis',
  'settings',
  'schema',
  // D67: the model and effort it runs on ("glm-5.3 · low"), on names issued since D67.
  'agent-model',
] as const;
/** Data records (ENSIP-24) read for every name. */
export const RESOLVED_DATA_KEYS = ['payment-preference', `accounts[${CHAIN_ID}]`] as const;

export interface ResolvedName {
  /** Full ENS name, e.g. "versus.agent.oddsdesk.eth". */
  name: string;
  /** Stored label: the name below the parent ("versus.agent"). */
  label: string;
  address: Hex | null;
  /** ENSIP-27 class ("Agent", "Person"), or null when unset. */
  className: string | null;
  isAgent: boolean;
  /** Text and data records that are set (data values as 0x-hex). */
  records: Record<string, string>;
  /** Who runs it: one of the desk's agents (its own mind), a person's agent (its owner's model), or neither. */
  runBy: 'desk' | 'person' | 'unknown';
  /** A person's agent: the person who owns it. */
  owner?: string;
  /** The ERC-8004 entry its `agent-registration[...]` record links (ENSIP-25), when set. */
  erc8004?: { registry: Hex; chainId: number; agentId: string; key: string };
  /** How it was read. */
  via: 'universal-resolver' | 'fixtures';
}

/** "versus.agent" or "versus.agent.oddsdesk.eth" -> "versus.agent.oddsdesk.eth"; null for anything outside the parent. */
export function qualifyName(raw: string): string | null {
  const n = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9.-]{1,200}$/.test(n) || n.includes('..') || n.startsWith('.')) return null;
  if (n === PARENT) return null;
  if (n.endsWith(`.${PARENT}`)) return n;
  if (n.endsWith('.eth')) return null;
  return `${n}.${PARENT}`;
}

export const labelOfName = (name: string): string => (name.endsWith(`.${PARENT}`) ? name.slice(0, -`.${PARENT}`.length) : name);

const cache = new Map<string, { at: number; value: ResolvedName | null }>();
const CACHE_MS = 30_000;

/** Forget cached resolutions (a record was just rewritten). */
export function forgetResolved(name?: string): void {
  if (name) cache.delete(name);
  else cache.clear();
}

/** Resolve one name through ENS (cached for 30 s per isolate). Null when it does not resolve at all. */
export async function resolveName(env: Env, raw: string): Promise<ResolvedName | null> {
  const name = qualifyName(raw);
  if (!name) return null;
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = env.DATA === 'live' ? await resolveLive(env, name) : await resolveFixtures(env, name);
  cache.set(name, { at: Date.now(), value });
  return value;
}

async function resolveLive(env: Env, name: string): Promise<ResolvedName | null> {
  const label = labelOfName(name);
  const [address, texts, datas, desk, person] = await Promise.all([
    readRecord(env, name, { kind: 'addr' }).catch(() => null),
    Promise.all(RESOLVED_TEXT_KEYS.map((key) => readRecord(env, name, { kind: 'text', key }).catch(() => null))),
    Promise.all(RESOLVED_DATA_KEYS.map((key) => readRecord(env, name, { kind: 'data', key }).catch(() => null))),
    env.AGENTS.getByName(AGENTS_NAME)
      .deskAgent(label)
      .catch(() => null),
    tokens(env)
      .agentByLabel(label)
      .catch(() => null),
  ]);
  const records: Record<string, string> = {};
  RESOLVED_TEXT_KEYS.forEach((k, i) => {
    if (texts[i]) records[k] = texts[i]!;
  });
  RESOLVED_DATA_KEYS.forEach((k, i) => {
    if (datas[i] && datas[i] !== '0x') records[k] = datas[i]!;
  });
  const addr = address && !/^0x0{40}$/i.test(address) ? (address as Hex) : null;
  if (!addr && Object.keys(records).length === 0) return null;
  // ENSIP-25: the ERC-8004 link is a text key naming the registry entry; the id comes from the fleet's own row.
  let erc8004: ResolvedName['erc8004'];
  if (desk?.agentId) {
    const key = agentRegistrationKey(CHAIN_ID, IDENTITY_REGISTRY, desk.agentId);
    const linked = await readRecord(env, name, { kind: 'text', key }).catch(() => null);
    if (linked) {
      records[key] = linked;
      erc8004 = { registry: IDENTITY_REGISTRY, chainId: CHAIN_ID, agentId: desk.agentId, key };
    }
  }
  const className = records.class ?? null;
  return {
    name,
    label,
    address: addr,
    className,
    isAgent: className?.toLowerCase() === 'agent',
    records,
    runBy: desk && desk.status !== 'pruned' ? 'desk' : person ? 'person' : 'unknown',
    ...(person ? { owner: person.ownerName } : {}),
    ...(erc8004 ? { erc8004 } : {}),
    via: 'universal-resolver',
  };
}

async function resolveFixtures(env: Env, name: string): Promise<ResolvedName | null> {
  const res = await fixturesProfile(new Request('https://internal/'), env, name);
  if (!res.ok) return null;
  const p = (await res.json()) as ProfileResponse;
  const records: Record<string, string> = {};
  let erc8004: ResolvedName['erc8004'];
  for (const r of p.records) {
    records[r.key] = r.value;
    const m = /^agent-registration\[(0x[0-9a-f]+)\]\[(\d+)\]$/i.exec(r.key);
    if (m) erc8004 = { registry: IDENTITY_REGISTRY, chainId: CHAIN_ID, agentId: m[2]!, key: r.key };
  }
  const className = records.class ?? (p.profile.kind === 'agent' ? 'Agent' : 'Person');
  const isAgent = className.toLowerCase() === 'agent';
  return {
    name,
    label: labelOfName(name),
    address: p.profile.address,
    className,
    isAgent,
    records,
    runBy: !isAgent ? 'unknown' : p.owner ? 'person' : 'desk',
    ...(p.owner ? { owner: p.owner } : {}),
    ...(erc8004 ? { erc8004 } : {}),
    via: 'fixtures',
  };
}
