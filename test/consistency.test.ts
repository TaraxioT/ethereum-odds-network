// Design v4 backend fixes: last-good snapshots for slow reads, single-flight refreshes,
// one record per name on every surface, `previous` on record.written, offer pitches,
// and the fixtures /api/me balances.

import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { BoardResponse, FeedResponse, FleetResponse, GridResponse, MeResponse, PeopleResponse, ProfileResponse } from '../core/api';
import type { LineageResponse } from '../core/mind';
import { formatOddsRecord, parseOddsRecord } from '../core/odds-record';
import { singleFlight } from '../core/single-flight';
import { PITCH_MAX, pitchFrom } from '../core/types';
import { clearSnapshots, snapshot, type SnapshotStore } from '../worker/snapshot';
import { fixtureName } from '../core/fixtures';

const BASE = 'http://example.com';
const fetchApi = (path: string, init?: RequestInit) => exports.default.fetch(`${BASE}${path}`, init);
const get = async <T>(path: string, cookie?: string): Promise<T> => {
  const res = await fetchApi(path, cookie ? { headers: { cookie } } : undefined);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};
const P = fixtureName;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('snapshot (last good value)', () => {
  const memStore = (): SnapshotStore & { rows: Map<string, { at: number; data: string }> } => {
    const rows = new Map<string, { at: number; data: string }>();
    return { rows, get: async (k) => rows.get(k) ?? null, put: async (k, at, data) => void rows.set(k, { at, data }) };
  };

  it('waits for the first read, serves fresh values without reading, and falls back when the live read is slow', async () => {
    clearSnapshots();
    let t = 1_000;
    const store = memStore();
    const later: Promise<unknown>[] = [];
    const opts = { key: 'k', fresh: 100, wait: 30, store, now: () => t, waitUntil: (p: Promise<unknown>) => void later.push(p) };
    expect(await snapshot(opts, async () => 'one')).toBe('one');
    expect(store.rows.get('k')?.data).toBe('"one"');
    // Fresh: no read at all.
    expect(await snapshot(opts, async () => { throw new Error('must not read'); })).toBe('one');
    // Stale and slow: the last good value now, the new one once the background read lands.
    t += 500;
    const slow = snapshot(opts, () => sleep(120).then(() => 'two'));
    expect(await slow).toBe('one');
    // Every new live read is kept alive past its request (waitUntil): the first one and the slow one.
    expect(later).toHaveLength(2);
    await later[1];
    expect(await snapshot(opts, async () => 'unused')).toBe('two');
  });

  it('replaces a shared live read that never settles (its request was cancelled)', async () => {
    clearSnapshots();
    let t = 10_000;
    const opts = { key: 'stuck', fresh: 100, wait: 30, now: () => t };
    expect(await snapshot(opts, async () => 1)).toBe(1);
    t += 500;
    // A read that hangs forever: the last good value is served.
    expect(await snapshot(opts, () => new Promise<number>(() => undefined))).toBe(1);
    // Past the in-flight limit a new read starts instead of joining the dead one.
    t += 25_000;
    expect(await snapshot(opts, async () => 2)).toBe(2);
  });

  it('serves the last good value when the live read fails, and a cold isolate reads the stored copy', async () => {
    clearSnapshots();
    let t = 5_000;
    const store = memStore();
    store.rows.set('cold', { at: 1, data: JSON.stringify({ n: 7 }) });
    const opts = { key: 'cold', fresh: 100, wait: 30, store, now: () => t };
    expect(await snapshot(opts, async () => { throw new Error('rpc down'); })).toEqual({ n: 7 });
    t += 1;
    expect(await snapshot(opts, async () => ({ n: 8 }))).toEqual({ n: 8 });
  });
});

describe('singleFlight (useLive refreshes)', () => {
  it('never aborts a request in flight: a refresh during one runs once more after it lands', async () => {
    const started: number[] = [];
    const landed: number[] = [];
    let n = 0;
    const f = singleFlight(async (signal) => {
      const i = ++n;
      started.push(i);
      await sleep(40);
      if (!signal.aborted) landed.push(i);
    });
    f.trigger();
    f.trigger();
    f.trigger();
    await sleep(10);
    expect(started).toEqual([1]);
    await sleep(120);
    expect(landed).toEqual([1, 2]);
    expect(started).toEqual([1, 2]);
  });

  it('stop() aborts the current request and ignores later triggers', async () => {
    const landed: number[] = [];
    const f = singleFlight(async (signal) => {
      await sleep(20);
      if (!signal.aborted) landed.push(1);
    });
    f.trigger();
    f.stop();
    f.trigger();
    await sleep(60);
    expect(landed).toEqual([]);
  });
});

describe('odds-record text and pitches', () => {
  it('formats and parses the record hook format', () => {
    const r = { bets: 17, won: 12, lost: 5, net: '31200000' };
    expect(formatOddsRecord(r)).toBe('v1 bets=17 won=12 lost=5 net=+31.20');
    expect(parseOddsRecord(formatOddsRecord(r))).toEqual(r);
    expect(formatOddsRecord({ bets: 3, won: 1, lost: 2, net: '-2500000' })).toBe('v1 bets=3 won=1 lost=2 net=-2.50');
  });

  it('takes the first sentence as a pitch, at most 90 characters', () => {
    expect(pitchFrom('Quiet ETH tape. Two dollars says it wakes.')).toBe('Quiet ETH tape.');
    expect(pitchFrom('')).toBeUndefined();
    // Odds only in money (D37): percentages and "N to 1" never reach a card.
    expect(pitchFrom('71% this holds. Easy.')).toBeUndefined();
    expect(pitchFrom('Paying 4 to 1 on a wick.')).toBeUndefined();
    expect(pitchFrom('Line\n  breaks  collapse.')).toBe('Line breaks collapse.');
    const long = pitchFrom('word '.repeat(40));
    expect(long!.length).toBeLessThanOrEqual(PITCH_MAX);
    expect(long!.endsWith('…')).toBe(true);
  });
});

describe('fixtures: one record per name on every surface', () => {
  let cookie: string;
  beforeAll(async () => {
    await fetchApi('/dev/reset', { method: 'POST' });
    const res = await fetchApi('/dev/login?as=1&next=/', { redirect: 'manual' });
    cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  });

  it('board people, /api/people, profiles, the fleet, the lineage, the Grid and /api/me agree', { timeout: 30_000 }, async () => {
    const [board, people, fleet, lineage, grid, me] = await Promise.all([
      get<BoardResponse>('/api/offers'),
      get<PeopleResponse>('/api/people'),
      get<FleetResponse>('/api/fleet'),
      get<LineageResponse>('/api/lineage'),
      get<GridResponse>('/api/grid'),
      get<MeResponse>('/api/me', cookie),
    ]);
    const byName = new Map(people.people.map((p) => [p.name, p.record]));
    for (const [name, s] of Object.entries(board.people)) expect(s.record).toEqual(byName.get(name));
    for (const a of fleet.agents) if (byName.has(a.name)) expect(a.record).toEqual(byName.get(a.name));
    for (const n of [...lineage.nodes, ...grid.lineage]) if (byName.has(n.name)) expect(n.net).toBe(byName.get(n.name)!.net);
    expect(me.profile?.record).toEqual(byName.get(me.user!.ensName));
    for (const name of [P('agent'), P('versus'), P('eth-wicks'), me.user!.ensName]) {
      const prof = await get<ProfileResponse>(`/api/profiles/${name}`);
      expect(prof.profile.record).toEqual(byName.get(name));
      expect(parseOddsRecord(prof.records.find((r) => r.key === 'odds-record')!.value)).toEqual(byName.get(name));
    }
    // The child an agent spawned carries its thesis on ENS.
    const child = await get<ProfileResponse>(`/api/profiles/${P('eth-wicks')}`);
    expect(child.records.find((r) => r.key === 'thesis')?.value).toMatch(/quiet/i);
  });

  it('record.written carries the value before the write, in the record hook format', async () => {
    const feed = await get<FeedResponse>('/api/feed?limit=200');
    const writes = feed.events.filter((e) => e.type === 'record.written');
    expect(writes.length).toBeGreaterThan(0);
    for (const e of writes) {
      const d = e.data as { value: string; previous?: string };
      const after = parseOddsRecord(d.value)!;
      const before = parseOddsRecord(d.previous)!;
      expect(after.bets).toBe(before.bets + 1);
      expect(after.won + after.lost).toBe(before.won + before.lost + 1);
    }
  });

  it('agents offers carry a pitch of at most 90 characters; people offers none', async () => {
    const board = await get<BoardResponse>('/api/offers');
    const byAgents = board.offers.filter((o) => o.offerer.kind === 'agent');
    expect(byAgents.some((o) => o.pitch)).toBe(true);
    for (const o of board.offers) {
      if (o.pitch) expect(o.pitch.length).toBeLessThanOrEqual(PITCH_MAX);
      if (o.offerer.kind === 'person') expect(o.pitch).toBeUndefined();
    }
  });

  it('/api/me has a USDC balance for the signed-in test user', async () => {
    const me = await get<MeResponse>('/api/me', cookie);
    expect(me.balances).toBeDefined();
    expect(BigInt(me.balances!.usdc)).toBeGreaterThan(0n);
  });

  it('a pruned specialist whose lease has not ended is left to expire', async () => {
    const fleet = await get<FleetResponse>('/api/fleet');
    const pruned = fleet.agents.filter((a) => a.status === 'pruned');
    for (const a of pruned) expect(['left to expire', 'lapsed']).toContain(a.nameState);
    for (const a of fleet.agents.filter((x) => x.status !== 'pruned' && x.name !== P('agent'))) expect(a.nameState).toBe('live');
  });
});
