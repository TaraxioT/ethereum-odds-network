// GET /api/tree (D71): the whole namespace under the network's parent, as ENS holds it.
//
// A node's place in the tree is its place in ENS: the registry it is registered in is the subregistry of the
// name one level up. DATA=live reads every registry fact (subregistry, resolver, owner, expiry) and every
// record through the Universal Resolver, all pinned to one block, and never calls a PermissionedResolver getter.
// The Agents and Names objects only say which names to look up and what the network knows about them (status
// at the review, genome, generation). DATA=fixtures draws the same shapes from the fixture world.

import { decodeFunctionResult, encodeFunctionData, namehash, parseAbi } from 'viem';
import type { FleetAgent } from '../core/api';
import { SEPOLIA, dnsEncode } from '../core/chain';
import { FIXTURE_PARENT, buildFixtureMinds, fixtureAddress, fixtureChampions, fixtureMarks, fixtureResolver, fixtureTitles } from '../core/fixtures';
import { fixtureGenome } from '../core/fixtures-evolution';
import { brainLabel, type Genome } from '../core/genome';
import { parseOddsRecord } from '../core/odds-record';
import { TREE_CITATIONS, modelLine, type TreeKind, type TreeNode, type TreeRecord, type TreeResponse, type TreeStatus } from '../core/tree';
import type { Hex } from '../core/types';
import deployment from '../deployments/sepolia.json';
import { loadBook } from './book';
import { AGENTS_NAME } from './durable/agents';
import { eventLogName } from './durable/event-log';
import { NAMES_NAME } from './durable/names';
import { error, json } from './http';
import { publicClient } from './live/clients';
import { cachedTitles } from './names/titles';
import { labelHash } from './names/tree';
import { fixtureFleet, fixtureNameRecords } from './social';
import { liveSnapshot, snapshot } from './snapshot';

/** The full name one level up ("versus.agent.oddsdesk.eth" -> "agent.oddsdesk.eth"). */
export const ensParentOf = (name: string): string | null => (name.includes('.') ? name.slice(name.indexOf('.') + 1) : null);

/** What a name is, from its place under the parent (agents only; people, titles and the Hall are known by source). */
export function agentKind(name: string, parent: string): TreeKind {
  const desk = `agent.${parent}`;
  if (name === desk) return 'desk';
  const up = ensParentOf(name);
  if (up === desk || up === parent) return 'specialist';
  if (up && up.endsWith(`.${desk}`)) return 'sub-agent';
  if (name.startsWith('agent.')) return 'person-agent';
  return 'sub-agent';
}

const STATE_OF: Record<string, TreeStatus> = { live: 'live', 'left to expire': 'left to expire', lapsed: 'lapsed', unregistered: 'unregistered' };

/** Parent before child, depth first, children in the order they were added (unknown parents hang under the root). */
export function orderTree(nodes: TreeNode[], root: string): TreeNode[] {
  const byName = new Map(nodes.map((n) => [n.name, n]));
  const kids = new Map<string, TreeNode[]>();
  for (const n of nodes) {
    if (n.name === root) continue;
    const up = n.parent && byName.has(n.parent) ? n.parent : root;
    if (up !== n.parent) n.parent = up;
    kids.set(up, [...(kids.get(up) ?? []), n]);
  }
  const out: TreeNode[] = [];
  const seen = new Set<string>();
  const visit = (n: TreeNode) => {
    if (seen.has(n.name)) return;
    seen.add(n.name);
    out.push(n);
    for (const k of kids.get(n.name) ?? []) visit(k);
  };
  const top = byName.get(root);
  if (top) visit(top);
  for (const n of nodes) visit(n);
  return out;
}

/** Records for an agent node, in reading order. */
function agentRecords(r: Record<string, string>, genome?: Genome): TreeRecord[] {
  const out: TreeRecord[] = [];
  if (r.class) out.push({ key: 'class', value: r.class });
  if (r['odds-record']) out.push(oddsRecordRow(r['odds-record']));
  const model = r['agent-model'] || modelLine(r['agent-context']);
  if (model) out.push({ key: r['agent-model'] ? 'agent-model' : 'model', value: model });
  else if (genome) out.push({ key: 'model', value: `${genome.model} · ${genome.effort}`, display: brainLabel(genome) });
  for (const k of ['agent-endpoint[mcp]', 'agent-endpoint[a2a]'] as const) if (r[k]) out.push({ key: k, value: r[k], href: r[k] });
  if (r['marked-by']) out.push({ key: 'marked-by', value: r['marked-by'], href: `/${r['marked-by']}` });
  return out;
}

function oddsRecordRow(value: string): TreeRecord {
  const rec = parseOddsRecord(value);
  return { key: 'odds-record', value, ...(rec ? { display: `${rec.won} won, ${rec.lost} lost` } : {}) };
}

// ---- DATA=fixtures -----------------------------------------------------------------------------------------

/** A stand-in registry address for a name's subregistry; the real ones for the parent and the desk agent. */
function fixtureRegistry(name: string): Hex {
  if (name === FIXTURE_PARENT) return SEPOLIA.userRegistry;
  if (name === `agent.${FIXTURE_PARENT}`) return SEPOLIA.agentRegistry;
  if (name === SEPOLIA.titleParent) return SEPOLIA.titleRegistry;
  if (name === SEPOLIA.hallParent) return SEPOLIA.hallRegistry;
  return fixtureAddress(`registry:${name}`);
}

export async function fixtureTree(env: Env): Promise<TreeResponse> {
  const state = await loadBook(env);
  const now = state.now;
  const parent = FIXTURE_PARENT;
  const nodes: TreeNode[] = [];
  const recordsOf = (name: string): Record<string, string> => {
    const found = fixtureNameRecords(state, name);
    return Object.fromEntries((found?.records ?? []).map((r) => [r.key, r.value]));
  };
  const marks = new Map<string, string>();
  for (const m of [...fixtureMarks(state.anchor)].reverse()) marks.set(m.on, m.by);
  for (const e of state.events) if (e.type === 'mark.written') marks.set(e.data.mark.on, e.data.mark.by);

  nodes.push({
    name: parent,
    parent: null,
    kind: 'parent',
    status: 'live',
    leaseEndsAt: deployment.ensParent.expiry * 1000,
    registry: deployment.ens.ethRegistry as Hex,
    subregistry: SEPOLIA.userRegistry,
    resolver: deployment.ensParent.resolver as Hex,
    owner: fixtureAddress(`owner:${parent}`),
    records: [],
  });

  // The desk agent, its specialists and their sub-agents (the fleet), plus children the minds spawned.
  const fleet: FleetAgent[] = fixtureFleet(state);
  const lineage = buildFixtureMinds(now).lineage;
  const agents = [...fleet.map((a) => ({ name: a.name, a })), ...lineage.filter((l) => !fleet.some((a) => a.name === l.name)).map((l) => ({ name: l.name, a: null, l }))];
  for (const x of agents) {
    const a = x.a;
    const l = 'l' in x ? x.l : undefined;
    const genome = a?.genome ?? fixtureGenome(x.name.split('.')[0]!, (l?.parent ?? '').split('.')[0] || null);
    const r = recordsOf(x.name);
    if (marks.has(x.name)) r['marked-by'] = marks.get(x.name)!;
    const status: TreeStatus = a ? (a.parent === null ? 'live' : (STATE_OF[a.nameState ?? 'live'] ?? 'live')) : l?.status === 'pruned' ? (STATE_OF[l.nameState ?? 'left to expire'] ?? 'left to expire') : 'live';
    nodes.push({
      name: x.name,
      parent: ensParentOf(x.name),
      kind: agentKind(x.name, parent),
      status,
      ...(a?.generation !== undefined ? { generation: a.generation } : genome ? { generation: 1 } : {}),
      ...(genome ? { model: brainLabel(genome) } : {}),
      ...((a?.leaseEndsAt ?? l?.leaseEndsAt) ? { leaseEndsAt: (a?.leaseEndsAt ?? l?.leaseEndsAt)! } : {}),
      registry: fixtureRegistry(ensParentOf(x.name)!),
      resolver: a?.resolver ?? fixtureResolver(x.name),
      owner: a?.address ?? fixtureAddress(x.name),
      records: agentRecords(r, genome),
      ...(a?.obituary ? { obituary: true } : {}),
      ...(a?.birth ? { copiedFrom: a.birth.inheritedFrom } : {}),
    });
  }

  // People, each followed by the agent they brought (agent.<person>.<parent>).
  const brought = [...state.social.brought.values()];
  for (const p of state.fixtures.profiles.filter((p) => p.kind === 'person')) {
    const r = recordsOf(p.name);
    if (marks.has(p.name)) r['marked-by'] = marks.get(p.name)!;
    nodes.push({
      name: p.name,
      parent,
      kind: 'person',
      status: 'live',
      registry: SEPOLIA.userRegistry,
      ...(brought.some((b) => ensParentOf(b.name) === p.name) ? { subregistry: fixtureRegistry(p.name) } : {}),
      resolver: fixtureResolver(p.name),
      owner: p.address,
      records: [...(r['odds-record'] ? [oddsRecordRow(r['odds-record'])] : []), ...(r['marked-by'] ? [{ key: 'marked-by', value: r['marked-by'], href: `/${r['marked-by']}` }] : [])],
    });
    for (const b of brought.filter((b) => ensParentOf(b.name) === p.name)) {
      nodes.push({
        name: b.name,
        parent: p.name,
        kind: 'person-agent',
        status: 'live',
        registry: fixtureRegistry(p.name),
        resolver: fixtureResolver(b.name),
        owner: b.address,
        records: agentRecords(recordsOf(b.name)),
      });
    }
  }

  // Titles and the Hall: two names under the parent that hold subregistries.
  nodes.push(...titleNodes(fixtureTitles(state.anchor), now, (h) => state.people[h] ? fixtureAddress(h) : undefined));
  nodes.push(...hallNodes(fixtureChampions(state.anchor), (h) => fixtureAddress(h)));

  // A name with names registered under it points to its own subregistry.
  const ups = new Set(nodes.map((n) => n.parent));
  for (const n of nodes) if (ups.has(n.name) && !n.subregistry) n.subregistry = fixtureRegistry(n.name);
  return { now, parent, source: 'fixtures', block: null, readAt: now, nodes: orderTree(nodes, parent), citations: [...TREE_CITATIONS] };
}

function titleNodes(titles: Array<{ name: string; holder: string | null; expiresAt: number; defences: number }>, now: number, addrOf: (holder: string) => Hex | undefined): TreeNode[] {
  const ns: TreeNode = {
    name: SEPOLIA.titleParent,
    parent: SEPOLIA.ensParent,
    kind: 'namespace',
    status: 'live',
    registry: SEPOLIA.userRegistry,
    subregistry: SEPOLIA.titleRegistry,
    resolver: SEPOLIA.titleResolver,
    records: [],
  };
  return [
    ns,
    ...titles.map((t): TreeNode => {
      const held = t.holder !== null && t.expiresAt > now;
      const owner = held ? addrOf(t.holder!) : undefined;
      return {
        name: t.name,
        parent: SEPOLIA.titleParent,
        kind: 'title',
        status: held ? 'live' : 'vacant',
        ...(t.expiresAt > 0 ? { leaseEndsAt: t.expiresAt } : {}),
        registry: SEPOLIA.titleRegistry,
        ...(owner ? { owner } : {}),
        records: held ? [{ key: 'holder', value: t.holder!, href: `/${t.holder}` }, { key: 'defences', value: String(t.defences) }] : [],
        ...(held ? { holder: t.holder! } : {}),
      };
    }),
  ];
}

function hallNodes(champions: Array<{ name: string; holder: string; citation: string }>, addrOf: (holder: string) => Hex | undefined): TreeNode[] {
  return [
    { name: SEPOLIA.hallParent, parent: SEPOLIA.ensParent, kind: 'namespace', status: 'live', registry: SEPOLIA.userRegistry, subregistry: SEPOLIA.hallRegistry, resolver: SEPOLIA.hallResolver, records: [] },
    ...champions.map((c): TreeNode => {
      const owner = addrOf(c.holder);
      return {
        name: c.name,
        parent: SEPOLIA.hallParent,
        kind: 'champion',
        status: 'permanent',
        registry: SEPOLIA.hallRegistry,
        ...(owner ? { owner } : {}),
        records: [
          { key: 'holder', value: c.holder, href: `/${c.holder}` },
          { key: 'citation', value: c.citation },
        ],
        holder: c.holder,
      };
    }),
  ];
}

// ---- DATA=live -------------------------------------------------------------------------------------------

const registryReadAbi = parseAbi([
  'function getSubregistry(string label) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function getExpiry(uint256 anyId) view returns (uint64)',
  'function getOwner(uint256 tokenId) view returns (address)',
]);
const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const recordAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)', 'function addr(bytes32 node) view returns (address)']);

const ZERO = /^0x0{40}$/i;
const nz = (a: unknown): Hex | undefined => (typeof a === 'string' && !ZERO.test(a) ? (a as Hex) : undefined);

/** Text keys read per kind (plus addr for every name). */
const KEYS: Record<TreeKind, readonly string[]> = {
  parent: [],
  namespace: [],
  desk: ['class', 'odds-record', 'agent-context', 'agent-model', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'marked-by'],
  specialist: ['class', 'odds-record', 'agent-context', 'agent-model', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'marked-by'],
  'sub-agent': ['class', 'odds-record', 'agent-context', 'agent-model', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'marked-by'],
  'person-agent': ['class', 'odds-record', 'agent-context', 'agent-model', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'marked-by'],
  person: ['class', 'odds-record', 'marked-by'],
  title: ['holder', 'defences'],
  champion: ['holder', 'citation'],
};

interface Wanted {
  name: string;
  kind: TreeKind;
  fleet?: FleetAgent;
  /** Titles: from the Titles contract and the Universal Resolver; champions from the Hall's log. */
  title?: { holder: string | null; expiresAt: number; defences: number };
  champion?: { holder: string; citation: string };
}

/** The live tree: which names to read, then one block's worth of registry and resolver reads. */
export async function liveTree(env: Env, ctx?: ExecutionContext): Promise<TreeResponse> {
  const pc = publicClient(env);
  const parent = SEPOLIA.ensParent;
  const errors: string[] = [];
  const soft = <T,>(what: string, p: Promise<T>, fallback: T): Promise<T> =>
    p.catch((err: unknown) => {
      errors.push(`${what}: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`);
      return fallback;
    });

  const [block, fleet, names, titles, champions] = await Promise.all([
    pc.getBlock({ blockTag: 'latest' }),
    soft('fleet', env.AGENTS.getByName(AGENTS_NAME).fleet().then((f) => f.agents), [] as FleetAgent[]),
    soft('names', env.NAMES.getByName(NAMES_NAME).list().then((l) => l.map((n) => ({ name: n.name, kind: n.kind, status: n.status }))), [] as Array<{ name: string; kind: string; status: string }>),
    soft('titles', cachedTitles(env, ctx), []),
    soft(
      'hall',
      env.EVENT_LOG.getByName(eventLogName(env))
        .liveChampions()
        .then((r) => (r.ok ? (r.value as { champions: Array<{ name: string; holder: string; citation: string }> }).champions : [])),
      [] as Array<{ name: string; holder: string; citation: string }>,
    ),
  ]);
  const blockNumber = block.number;
  const now = Date.now();

  const wanted = new Map<string, Wanted>();
  const want = (w: Wanted) => {
    if (!wanted.has(w.name)) wanted.set(w.name, w);
  };
  want({ name: parent, kind: 'parent' });
  for (const a of fleet) if (a.name.endsWith(`.${parent}`)) want({ name: a.name, kind: agentKind(a.name, parent), fleet: a });
  for (const n of names) {
    if (n.status !== 'ready' || !n.name.endsWith(`.${parent}`)) continue;
    want({ name: n.name, kind: n.kind === 'agent' ? 'person-agent' : 'person' });
  }
  want({ name: SEPOLIA.titleParent, kind: 'namespace' });
  for (const t of titles) want({ name: t.name, kind: 'title', title: t });
  want({ name: SEPOLIA.hallParent, kind: 'namespace' });
  for (const c of champions) want({ name: c.name, kind: 'champion', champion: c });

  // Registry facts, level by level: a name's registry is the subregistry its parent points to.
  const facts = new Map<string, { registry?: Hex; subregistry?: Hex; resolver?: Hex; owner?: Hex; expiry?: number }>();
  const ethRegistry = deployment.ens.ethRegistry as Hex;
  const depth = (n: string) => n.split('.').length;
  const levels = [...wanted.keys()].sort((a, b) => depth(a) - depth(b));
  // Names whose parent we never read (e.g. a person's agent whose person was not issued here) need the parent too.
  for (const n of levels) {
    let up = ensParentOf(n);
    while (up && up !== 'eth' && !wanted.has(up)) {
      want({ name: up, kind: 'namespace' });
      up = ensParentOf(up);
    }
  }
  const ordered = [...wanted.keys()].sort((a, b) => depth(a) - depth(b));
  for (let d = depth(parent); d <= Math.max(...ordered.map(depth)); d++) {
    const row = ordered.filter((n) => depth(n) === d);
    const calls = row.flatMap((n) => {
      const up = ensParentOf(n)!;
      const registry = n === parent ? ethRegistry : facts.get(up)?.subregistry;
      if (!registry) return [];
      const leaf = n.split('.')[0]!;
      facts.set(n, { registry });
      return [
        { n, what: 'subregistry' as const, call: { address: registry, abi: registryReadAbi, functionName: 'getSubregistry', args: [leaf] } as const },
        { n, what: 'resolver' as const, call: { address: registry, abi: registryReadAbi, functionName: 'getResolver', args: [leaf] } as const },
        { n, what: 'expiry' as const, call: { address: registry, abi: registryReadAbi, functionName: 'getExpiry', args: [labelHash(leaf)] } as const },
        { n, what: 'owner' as const, call: { address: registry, abi: registryReadAbi, functionName: 'getOwner', args: [labelHash(leaf)] } as const },
      ];
    });
    if (calls.length === 0) continue;
    const res = await soft(`registries at depth ${d}`, pc.multicall({ contracts: calls.map((c) => c.call), allowFailure: true, blockNumber }), []);
    calls.forEach((c, i) => {
      const r = res[i];
      if (!r || r.status !== 'success') return;
      const f = facts.get(c.n)!;
      if (c.what === 'subregistry') f.subregistry = nz(r.result);
      else if (c.what === 'resolver') f.resolver = nz(r.result);
      else if (c.what === 'owner') f.owner = nz(r.result);
      else f.expiry = Number(r.result as bigint);
    });
    // The parent's registry facts fall back to the deployment when the .eth registry read is unavailable.
    if (d === depth(parent) && !facts.get(parent)?.subregistry) facts.set(parent, { ...facts.get(parent), subregistry: SEPOLIA.userRegistry });
  }

  // Records, through the Universal Resolver only, at the same block.
  const urCalls = [...wanted.values()].flatMap((w) => {
    const node = namehash(w.name);
    const dns = dnsEncode(w.name);
    const out = [{ name: w.name, key: 'addr', call: { address: SEPOLIA.universalResolver, abi: urAbi, functionName: 'resolve', args: [dns, encodeFunctionData({ abi: recordAbi, functionName: 'addr', args: [node] })] } as const }];
    for (const key of KEYS[w.kind]) out.push({ name: w.name, key, call: { address: SEPOLIA.universalResolver, abi: urAbi, functionName: 'resolve', args: [dns, encodeFunctionData({ abi: recordAbi, functionName: 'text', args: [node, key] })] } as const });
    return out;
  });
  const records = new Map<string, Record<string, string>>();
  const usedResolver = new Map<string, Hex>();
  for (let i = 0; i < urCalls.length; i += 60) {
    const chunk = urCalls.slice(i, i + 60);
    const res = await soft('universal resolver', pc.multicall({ contracts: chunk.map((c) => c.call), allowFailure: true, blockNumber }), []);
    chunk.forEach((c, j) => {
      const r = res[j];
      if (!r || r.status !== 'success') return;
      const [data, resolver] = r.result as readonly [Hex, Hex];
      try {
        const value = c.key === 'addr' ? decodeFunctionResult({ abi: recordAbi, functionName: 'addr', data }) : decodeFunctionResult({ abi: recordAbi, functionName: 'text', data });
        if (!value || (c.key === 'addr' && ZERO.test(value))) return;
        records.set(c.name, { ...records.get(c.name), [c.key]: value });
        if (nz(resolver)) usedResolver.set(c.name, resolver);
      } catch {
        /* undecodable: leave it out */
      }
    });
  }

  const nodes: TreeNode[] = [...wanted.values()].map((w) => {
    const f = facts.get(w.name) ?? {};
    const r = records.get(w.name) ?? {};
    const a = w.fleet;
    const registered = f.owner !== undefined;
    const expired = f.expiry !== undefined && f.expiry > 0 && f.expiry * 1000 <= now;
    const permanent = w.kind === 'champion' || (f.expiry !== undefined && BigInt(f.expiry) >= 2n ** 63n);
    let status: TreeStatus = permanent ? 'permanent' : !registered && w.kind !== 'parent' ? 'unregistered' : expired ? 'lapsed' : 'live';
    if (a?.nameState) status = STATE_OF[a.nameState] ?? status;
    else if (a?.status === 'pruned' && status === 'live') status = 'left to expire';
    if (w.kind === 'title' && (!w.title?.holder || status !== 'live')) status = 'vacant';
    const owner = nz(r.addr) ?? f.owner;
    const leaseEndsAt = !permanent && f.expiry ? f.expiry * 1000 : a?.leaseEndsAt;
    const base: TreeNode = {
      name: w.name,
      parent: ensParentOf(w.name),
      kind: w.kind,
      status,
      ...(leaseEndsAt ? { leaseEndsAt } : {}),
      ...(f.registry ? { registry: f.registry } : {}),
      ...(f.subregistry ? { subregistry: f.subregistry } : {}),
      ...((f.resolver ?? usedResolver.get(w.name)) ? { resolver: (f.resolver ?? usedResolver.get(w.name))! } : {}),
      ...(owner ? { owner } : {}),
      records: [],
    };
    if (w.kind === 'parent') return { ...base, parent: null };
    if (w.kind === 'title')
      return { ...base, records: r.holder ? [{ key: 'holder', value: r.holder, href: `/${r.holder}` }, ...(r.defences ? [{ key: 'defences', value: r.defences }] : [])] : [], ...(r.holder ? { holder: r.holder } : {}) };
    if (w.kind === 'champion') return { ...base, records: [...(r.holder ? [{ key: 'holder', value: r.holder, href: `/${r.holder}` }] : []), ...(r.citation ? [{ key: 'citation', value: r.citation }] : [])], holder: r.holder ?? w.champion!.holder };
    if (w.kind === 'person') return { ...base, records: [...(r['odds-record'] ? [oddsRecordRow(r['odds-record'])] : []), ...(r['marked-by'] ? [{ key: 'marked-by', value: r['marked-by'], href: `/${r['marked-by']}` }] : [])] };
    if (w.kind === 'namespace') return base;
    const genome = a?.genome;
    const model = genome ? brainLabel(genome) : (r['agent-model'] || modelLine(r['agent-context']) || undefined);
    return {
      ...base,
      ...(a?.generation !== undefined ? { generation: a.generation } : {}),
      ...(model ? { model } : {}),
      records: agentRecords(r),
      ...(a?.obituary ? { obituary: true } : {}),
      ...(a?.birth ? { copiedFrom: a.birth.inheritedFrom } : {}),
    };
  });

  return {
    now,
    parent,
    source: 'universal-resolver',
    block: Number(blockNumber),
    readAt: Number(block.timestamp) * 1000,
    nodes: orderTree(nodes, parent),
    citations: [...TREE_CITATIONS],
    ...(errors.length ? { errors } : {}),
  };
}

/** GET /api/tree: live from a last-good snapshot (fresh for 15 s, waited on for at most 1.5 s), or the fixture world. */
export async function getTree(env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (env.DATA === 'live') {
    const tree = await snapshot(liveSnapshot(env, ctx, 'tree', 15_000), () => liveTree(env, ctx));
    return json({ ...tree, now: Date.now() } satisfies TreeResponse);
  }
  if (env.DATA === 'fixtures') return json(await fixtureTree(env));
  return error(500, `unknown DATA mode: ${env.DATA}`);
}
