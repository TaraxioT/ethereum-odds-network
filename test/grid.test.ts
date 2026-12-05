// Titles, the Hall, marks and lineage: book routing, decoding the new contract events, the indexer's
// events and tables, and the fixture routes.

import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { encodeAbiParameters, encodeEventTopics, getAddress, keccak256, toBytes, toHex, type Abi, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { ensRecordHookAbi, oddsBookAbi, titlesAbi } from '../core/abi';
import type { ChampionsResponse, LineageResponse, MarksResponse, TitlesResponse } from '../core/api';
import { bookFor, dnsEncode, SEPOLIA, sourceKind } from '../core/chain';
import type { EventLog } from '../worker/durable/event-log';
import type { ChainReader } from '../worker/live/chain';
import { decodeLog, type RawLog } from '../worker/live/decode';

const MAYA = getAddress('0x84da8d6a9a0313463bc0d9191f4c384b69eca000');
const LEO = getAddress('0xc156f3a10a8cbe139c21fada3bc311110999f078');
const T0 = 1_796_440_000;
const TITLE = keccak256(toBytes('sol-sprint'));

function mkLog(abi: Abi, address: Hex, eventName: string, args: Record<string, unknown>, block: number, tx: string, logIndex = 0): RawLog {
  const ev = abi.find((x) => x.type === 'event' && x.name === eventName) as unknown as { inputs: Array<{ name: string; type: string; indexed?: boolean }> };
  const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain.map((i) => ({ type: i.type })), plain.map((i) => args[i.name]) as never);
  return { address, topics, data, blockNumber: BigInt(block), transactionHash: keccak256(toHex(tx)), logIndex };
}

const hook = (n: string, a: Record<string, unknown>, b: number, tx: string, i = 0) => mkLog(ensRecordHookAbi as Abi, SEPOLIA.ensRecordHook, n, a, b, tx, i);
const titles = (n: string, a: Record<string, unknown>, b: number, tx: string, i = 0) => mkLog(titlesAbi as Abi, SEPOLIA.titles, n, a, b, tx, i);

function logs(): RawLog[] {
  return [
    hook('Linked', { account: MAYA, resolver: MAYA, dnsName: dnsEncode('maya.odds-zzcvgh.eth') }, 100, 'link-maya'),
    hook('Linked', { account: LEO, resolver: LEO, dnsName: dnsEncode('leo.odds-zzcvgh.eth') }, 100, 'link-leo', 1),
    titles('TitleCreated', { id: TITLE, label: 'sol-sprint', topic: 'Best on where SOL closes', source: SEPOLIA.atTimeSource, feedId: `0x${'ef'.repeat(32)}`, lease: 600n }, 101, 'create'),
    titles('TitleWon', { id: TITLE, betId: 1_000_000n, holder: MAYA, from: '0x0000000000000000000000000000000000000000', expiry: BigInt(T0 + 600) }, 102, 'won'),
    hook('MarkWritten', { betId: 1_000_001n, loser: LEO, winner: MAYA, by: 'maya.odds-zzcvgh.eth', written: true }, 103, 'defend', 0),
    titles('TitleDefended', { id: TITLE, betId: 1_000_001n, holder: MAYA, defences: 2, expiry: BigInt(T0 + 900) }, 103, 'defend', 1),
    titles('ChampionCrowned', { id: TITLE, hallLabel: 'sol-sprint-1', holder: MAYA, defences: 2, citation: 'maya.odds-zzcvgh.eth: 2 straight defences of sol-sprint.title.odds-zzcvgh.eth' }, 103, 'defend', 2),
    titles('TitleLapsed', { id: TITLE, holder: MAYA, defences: 2, expiredAt: BigInt(T0 + 900) }, 104, 'vacate'),
  ];
}

function fakeChain(all: RawLog[]): ChainReader {
  return {
    blockNumber: async () => 110n,
    logs: async (from, to) => all.filter((l) => l.blockNumber >= from && l.blockNumber <= to),
    blockTime: async (b) => T0 + Number(b - 100n) * 12,
    text: async (_name, key) => (key === 'class' ? 'Person' : null),
  };
}

describe('book routing (D49)', () => {
  it('sends ids from firstId to OddsBook v2 and lower ids to the legacy book', () => {
    expect(bookFor(SEPOLIA.firstId)).toBe(SEPOLIA.oddsBook);
    expect(bookFor(SEPOLIA.firstId - 1n)).toBe(SEPOLIA.legacy.oddsBook);
    expect(bookFor(7)).toBe(SEPOLIA.legacy.oddsBook);
    expect(sourceKind(SEPOLIA.legacy.touchSource)).toBe('touch');
    expect(sourceKind(SEPOLIA.atTimeSource)).toBe('atTime');
  });

  it('decodes logs from the legacy book and the v2 contracts, and nothing else', () => {
    const legacy = { ...mkLog(oddsBookAbi as Abi, SEPOLIA.legacy.oddsBook, 'BetRefunded', { betId: 3n }, 100, 'r') };
    expect(decodeLog(legacy)?.name).toBe('BetRefunded');
    expect(decodeLog(logs()[3]!)?.name).toBe('TitleWon');
    expect(decodeLog(logs()[4]!)?.name).toBe('MarkWritten');
    expect(decodeLog({ ...logs()[3]!, address: SEPOLIA.usdc })).toBeNull();
  });
});

describe('indexer: titles, the Hall and marks', () => {
  it('emits title, mark and champion events and fills the Hall and marks', async () => {
    const log = env.EVENT_LOG.getByName('live-grid-1');
    const res = await runInDurableObject(log, async (i: EventLog) => {
      const live = i.liveState({ chain: fakeChain(logs()), deployBlock: 100n });
      const step = await live.indexer.step({ deployBlock: 100n, now: (T0 + 100) * 1000 });
      return { types: step.events.map((e) => e.type), data: step.events.map((e) => e.data), champions: await live.champions(), marks: await live.marks('leo.odds-zzcvgh.eth') };
    });
    expect(res.types).toEqual(['title.won', 'mark.written', 'title.defended', 'champion.crowned', 'title.lapsed']);
    expect(res.data[0]).toMatchObject({ title: 'sol-sprint.title.odds-zzcvgh.eth', holder: 'maya.odds-zzcvgh.eth', from: null, betId: 'b-1000000', expiresAt: (T0 + 600) * 1000 });
    expect(res.data[2]).toMatchObject({ defences: 2 });
    expect(res.champions.champions).toEqual([
      expect.objectContaining({ name: 'sol-sprint-1.hall.odds-zzcvgh.eth', holder: 'maya.odds-zzcvgh.eth' }),
    ]);
    expect(res.marks.marks).toEqual([expect.objectContaining({ on: 'leo.odds-zzcvgh.eth', by: 'maya.odds-zzcvgh.eth', betId: 'b-1000001' })]);
  });
});

describe('fixture routes', () => {
  const get = async <T>(path: string) => {
    const res = await exports.default.fetch(`http://example.com${path}`);
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };

  it('serves titles, the Hall, marks and lineage in the core/grid.ts shapes', { timeout: 20_000 }, async () => {
    const t = await get<TitlesResponse>('/api/titles');
    expect(t.titles.length).toBe(5);
    expect(t.titles.find((x) => x.holder === null)?.name).toBe('btc-close.title.odds-zzcvgh.eth');
    const c = await get<ChampionsResponse>('/api/champions');
    expect(c.champions[0]!.name).toMatch(/\.hall\.odds-zzcvgh\.eth$/);
    const m = await get<MarksResponse>('/api/marks?name=leo.odds-zzcvgh.eth');
    expect(m.marks.every((x) => x.on === 'leo.odds-zzcvgh.eth')).toBe(true);
    const l = await get<LineageResponse>('/api/lineage');
    expect(l.nodes.find((n) => n.name === 'kite.touch.odds-zzcvgh.eth')?.parent).toBe('touch.odds-zzcvgh.eth');
  });
});
