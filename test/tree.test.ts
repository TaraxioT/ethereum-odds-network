import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FleetResponse, ObituariesResponse } from '../core/api';
import { fixtureName } from '../core/fixtures';
import { TREE_CITATIONS, type TreeResponse } from '../core/tree';

const BASE = 'http://example.com';
const fetchApi = (path: string, init?: RequestInit) => exports.default.fetch(`${BASE}${path}`, init);
const get = async <T,>(path: string) => (await (await fetchApi(path)).json()) as T;
const tick = async () => (await (await fetchApi('/dev/fleet/tick', { method: 'POST' })).json()) as { action: string; agent: string };
const P = fixtureName;

describe('D71: the ENS tree and obituaries (fixtures)', () => {
  beforeAll(async () => {
    expect((await fetchApi('/dev/reset', { method: 'POST' })).status).toBe(200);
  });

  it('serves the whole namespace as a tree, parent before child, with citations', async () => {
    const res = await fetchApi('/api/tree');
    expect(res.status).toBe(200);
    const t = (await res.json()) as TreeResponse;
    expect(t.parent).toBe('oddsdesk.eth');
    expect(t.source).toBe('fixtures');
    expect(t.citations.map((c) => c.id)).toEqual(TREE_CITATIONS.map((c) => c.id));
    expect(t.citations[0]!.clause).toContain('Manage your agent fleet as a subtree of your namespace');
    const at = new Map(t.nodes.map((n, i) => [n.name, i]));
    expect(t.nodes[0]).toMatchObject({ name: 'oddsdesk.eth', parent: null, kind: 'parent' });
    for (const n of t.nodes.slice(1)) {
      expect(at.has(n.parent!)).toBe(true);
      expect(at.get(n.parent!)!).toBeLessThan(at.get(n.name)!);
      expect(n.records).toBeInstanceOf(Array);
    }
    const desk = t.nodes.find((n) => n.name === P('agent'))!;
    expect(desk).toMatchObject({ kind: 'desk', status: 'live', parent: 'oddsdesk.eth', generation: 0, model: 'Sonnet 5.5' });
    expect(desk.subregistry).toMatch(/^0x[0-9a-fA-F]{40}$/);
    const versus = t.nodes.find((n) => n.name === P('versus'))!;
    expect(versus).toMatchObject({ kind: 'specialist', parent: P('agent'), status: 'live', model: 'GLM-5.3 · low' });
    expect(versus.registry).toBe(desk.subregistry);
    expect(versus.resolver).toMatch(/^0x/);
    expect(versus.owner).toMatch(/^0x/);
    const keys = versus.records.map((r) => r.key);
    for (const k of ['class', 'odds-record', 'model', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]']) expect(keys).toContain(k);
    // The pruned agent stays on the tree, with its obituary; its regrown successor sits under the agent it copied.
    expect(t.nodes.find((n) => n.name === P('momentum'))).toMatchObject({ status: 'left to expire', obituary: true });
    expect(t.nodes.find((n) => n.name === P('sol-steady'))).toMatchObject({ kind: 'sub-agent', parent: P('targets'), generation: 1, model: 'GLM-5.3 · low', copiedFrom: P('targets') });
    // People, titles and the Hall.
    expect(t.nodes.find((n) => n.name === P('maya'))).toMatchObject({ kind: 'person', parent: 'oddsdesk.eth' });
    expect(t.nodes.find((n) => n.name === 'title.oddsdesk.eth')).toMatchObject({ kind: 'namespace' });
    expect(t.nodes.some((n) => n.kind === 'title' && n.status === 'vacant')).toBe(true);
    expect(t.nodes.some((n) => n.kind === 'champion' && n.status === 'permanent')).toBe(true);
  });

  it('serves obituaries newest first, from the event log, and writes one (and a birth) at each fixture review', async () => {
    const before = await get<ObituariesResponse>('/api/obituaries');
    // D74: eth-closes-2, a closing worker nobody bet with, died after momentum.
    expect(before.obituaries.map((o) => o.agent)).toEqual([P('eth-closes-2'), P('momentum')]);
    expect(before.obituaries[0]!).toMatchObject({ parent: P('closing'), successor: P('eth-closes-3'), fitness: { score: '-510000' } });
    const m = before.obituaries[1]!;
    expect(m).toMatchObject({ generation: 1, record: { won: 5, lost: 7 }, successor: P('sol-steady') });
    expect(m.fitness.score).toBe(String(210_000 - 640_000));
    expect(m.lastWords.length).toBeLessThan(200);
    expect(m.cause).toContain('$');
    expect(m.diedAt).toBeGreaterThan(m.bornAt);

    expect(await tick()).toMatchObject({ action: 'spawned', agent: P('range') });
    expect(await tick()).toMatchObject({ action: 'pruned', agent: P('long-shots') });
    expect(await tick()).toMatchObject({ action: 'spawned', agent: P('versus-2') });

    const after = await get<ObituariesResponse>('/api/obituaries');
    expect(after.obituaries.map((o) => o.agent)).toEqual([P('long-shots'), P('eth-closes-2'), P('momentum')]);
    const ls = after.obituaries[0]!;
    expect(ls).toMatchObject({ parent: P('agent'), generation: 0, genome: { model: 'glm-5.3-flash' }, successor: P('versus-2') });
    expect(ls.cause).toMatch(/Edge \$0\.35 minus thinking \$0\.09 = \+\$0\.26/);
    expect(ls.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    const one = await get<ObituariesResponse>(`/api/obituaries?name=${P('long-shots')}`);
    expect(one.obituaries).toHaveLength(1);

    const fleet = await get<FleetResponse>('/api/fleet');
    const copy = fleet.agents.find((a) => a.name === P('versus-2'))!;
    expect(copy.birth).toMatchObject({ generation: 1, inheritedFrom: P('versus'), mutation: { trait: 'edgeCents', from: '7¢', to: '5¢' }, replaces: P('long-shots') });
    expect(copy.genome).toMatchObject({ model: 'glm-5.3', edgeCents: 5 });
    expect(fleet.agents.find((a) => a.name === P('long-shots'))!.obituary?.agent).toBe(P('long-shots'));
  });
});
