// D79, the Agentic Markets Cup: standings by the contract's rules, the fixture cup routes, and the indexer turning
// Cups logs into cup events.

import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { encodeAbiParameters, encodeEventTopics, getAddress, keccak256, toHex, type Abi, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { cupsAbi, ensRecordHookAbi, oddsBookAbi } from '../core/abi';
import { AtTimeKind, dnsEncode, encodeAtTime, price18, SEPOLIA } from '../core/chain';
import type { Cup, CupsResponse } from '../core/cup';
import type { EventLog } from '../worker/durable/event-log';
import type { ChainReader } from '../worker/live/chain';
import type { RawLog } from '../worker/live/decode';
import { claimIds, cupStatus, cupTitle, standings, toCup, type SettledBet } from '../worker/cups/model';
import type { Fetcher } from '../worker/live/prices';

const HOUSE = new Set(['0xdesk', '0xclosing', '0xworker']);
const isHouse = (a: string) => HOUSE.has(a);
const bet = (id: number, winner: string, loser: string, startAtS = 100, deadlineS = 200 + id): SettledBet => ({ id: `b-${id}`, winner, loser, winnerName: `${winner}.eth`, startAtS, deadlineS });
const RULES = { startsAtS: 100, endsAtS: 1_000, winsNeeded: 3, rule: 'house-offers' as const, distinctOpponents: true };

describe('cup standings', () => {
  it('counts only wins inside the window against the house, each against a different opponent', () => {
    const rows = standings(
      RULES,
      [
        bet(1, '0xmaya', '0xdesk'),
        bet(2, '0xmaya', '0xdesk'), // repeat opponent
        bet(3, '0xmaya', '0xclosing'),
        bet(4, '0xmaya', '0xleo'), // not the house
        bet(5, '0xmaya', '0xworker', 50), // started before the cup
        bet(6, '0xleo', '0xworker'),
        bet(7, '0xdesk', '0xworker'), // the house never places in a house cup
        bet(8, '0xpriya', '0xworker', 100, 1_001), // decided after the end
      ],
      isHouse,
    );
    expect(rows.map((r) => [r.address, r.wins, r.betIds])).toEqual([
      ['0xmaya', 2, ['b-1', 'b-3']],
      ['0xleo', 1, ['b-6']],
    ]);
  });

  it('stops at the wins needed, ranks the first to get there first, and honours admission', () => {
    const bets = [bet(1, '0xleo', '0xdesk'), bet(2, '0xmaya', '0xdesk'), bet(3, '0xmaya', '0xclosing'), bet(4, '0xleo', '0xclosing'), bet(5, '0xmaya', '0xworker'), bet(6, '0xleo', '0xworker'), bet(9, '0xmaya', '0xother')];
    const open = { ...RULES, rule: 'open' as const };
    const rows = standings(open, bets, isHouse);
    expect(rows.map((r) => [r.address, r.wins])).toEqual([
      ['0xmaya', 3],
      ['0xleo', 3],
    ]);
    expect(rows[0]!.betIds).toEqual(['b-2', 'b-3', 'b-5']);
    expect(standings(open, bets, isHouse, (a) => a === '0xleo').map((r) => r.address)).toEqual(['0xleo']);
  });

  it('names bets for a claim in the order the contract wants', () => {
    expect(claimIds(['b-1000012', 'b-1000003', 'b-1000007'])).toEqual([1000003n, 1000007n, 1000012n]);
  });

  it('titles, status and the Cup shape', () => {
    expect(cupTitle('agentic-markets.cup.oddsdesk.eth')).toBe('Agentic Markets Cup');
    expect(cupTitle('sol-sprint-cup.cup.oddsdesk.eth')).toBe('Sol Sprint Cup');
    expect(cupStatus(1, 1_000, 2_000, 500)).toBe('upcoming');
    expect(cupStatus(1, 1_000, 2_000, 1_500)).toBe('live');
    expect(cupStatus(1, 1_000, 2_000, 2_500)).toBe('ended');
    expect(cupStatus(2, 1_000, 2_000, 1_500)).toBe('won');
    expect(cupStatus(3, 1_000, 2_000, 9_000)).toBe('ended');
    const cup = toCup(
      { id: 1n, launcher: '0x01', bounty: 20_000_000n, startsAt: 1, endsAt: 2, winsNeeded: 3, rule: 0, distinctOpponents: true, verifiedOnly: true, status: 2, winner: '0x02', resolver: '0x03', name: 'agentic-markets.cup.oddsdesk.eth' },
      { launcher: 'agent.oddsdesk.eth', winner: 'maya.oddsdesk.eth' },
      [{ address: '0x02', name: 'maya.oddsdesk.eth', wins: 3, betIds: ['b-1', 'b-2', 'b-3'] }],
      '0x0c',
      5_000,
      '0xfeed',
    );
    expect(cup).toEqual({
      name: 'agentic-markets.cup.oddsdesk.eth',
      title: 'Agentic Markets Cup',
      launcher: 'agent.oddsdesk.eth',
      bounty: '20000000',
      startsAt: 1_000,
      endsAt: 2_000,
      winsNeeded: 3,
      rule: 'house-offers',
      entry: { verifiedSignIn: true, minSettledBets: 5, distinctOpponents: true },
      standings: [{ name: 'maya.oddsdesk.eth', wins: 3, betIds: ['b-1', 'b-2', 'b-3'] }],
      status: 'won',
      winner: 'maya.oddsdesk.eth',
      claimTx: '0xfeed',
      contract: '0x0c',
      cupId: '1',
    } satisfies Cup);
  });
});

describe('cup routes (DATA=fixtures)', () => {
  const get = async <T>(path: string, status = 200) => {
    const res = await exports.default.fetch(`http://example.com${path}`);
    expect(res.status).toBe(status);
    return (await res.json()) as T;
  };

  it('serves one live Agentic Markets Cup: $20, first to 3 against house offers, 2/1/1 wins', { timeout: 20_000 }, async () => {
    const r = await get<CupsResponse>('/api/cups');
    expect(r.cups).toHaveLength(1);
    const c = r.cups[0]!;
    expect(c).toMatchObject({
      name: 'agentic-markets.cup.oddsdesk.eth',
      title: 'Agentic Markets Cup',
      launcher: 'agent.oddsdesk.eth',
      bounty: '20000000',
      winsNeeded: 3,
      rule: 'house-offers',
      entry: { verifiedSignIn: true, minSettledBets: 5, distinctOpponents: true },
      status: 'live',
    });
    expect(c.startsAt).toBeLessThan(r.now);
    expect(c.endsAt).toBeGreaterThan(r.now);
    expect(c.standings.map((s) => [s.name, s.wins, s.betIds.length])).toEqual([
      ['maya.oddsdesk.eth', 2, 2],
      ['agent.leo.oddsdesk.eth', 1, 1],
      ['priya.oddsdesk.eth', 1, 1],
    ]);
    expect((await get<Cup>('/api/cups/agentic-markets')).name).toBe(c.name);
    expect((await get<Cup>(`/api/cups/${c.name}`)).cupId).toBe('1');
    await get('/api/cups/nope', 404);
  });

  it('puts the launch on the event log', { timeout: 20_000 }, async () => {
    await exports.default.fetch('http://example.com/api/cups');
    const res = await exports.default.fetch('http://example.com/api/feed?all=1&limit=500');
    const body = (await res.json()) as { events: Array<{ type: string; data: { cup?: string } }> };
    expect(body.events.some((e) => e.type === 'cup.launched' && e.data.cup === 'agentic-markets.cup.oddsdesk.eth')).toBe(true);
  });

  it('keeps the admin routes behind the token and live mode', async () => {
    const res = await exports.default.fetch('http://example.com/admin/cups/launch', { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
  });
});

// ---- the indexer --------------------------------------------------------------------------------

const CUPS = getAddress('0x00000000000000000000000000000000000c0b5a');
const DESK = getAddress('0x84da8d6a9a0313463bc0d9191f4c384b69eca000');
const MAYA = getAddress('0xc156f3a10a8cbe139c21fada3bc311110999f078');
const T0 = 1_796_440_000;

function mkLog(abi: Abi, address: Hex, eventName: string, args: Record<string, unknown>, block: number, tx: string, logIndex = 0): RawLog {
  const ev = abi.find((x) => x.type === 'event' && x.name === eventName) as unknown as { inputs: Array<{ name: string; type: string; indexed?: boolean }> };
  const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain.map((i) => ({ type: i.type })), plain.map((i) => args[i.name]) as never);
  return { address, topics, data, blockNumber: BigInt(block), transactionHash: keccak256(toHex(tx)), logIndex };
}
const cupLog = (name: string, args: Record<string, unknown>, block: number, tx: string, i = 0) => mkLog(cupsAbi as Abi, CUPS, name, args, block, tx, i);
const hookLog = (name: string, args: Record<string, unknown>, block: number, tx: string, i = 0) => mkLog(ensRecordHookAbi as Abi, SEPOLIA.ensRecordHook, name, args, block, tx, i);
const bookLog = (name: string, args: Record<string, unknown>, block: number, tx: string, i = 0) => mkLog(oddsBookAbi as Abi, SEPOLIA.oddsBook, name, args, block, tx, i);

function cupLogs(): RawLog[] {
  const params = encodeAtTime('ETH/USD', AtTimeKind.Above, price18('1378'));
  return [
    hookLog('Linked', { account: DESK, resolver: DESK, dnsName: dnsEncode('agent.oddsdesk.eth') }, 100, 'link-desk'),
    hookLog('Linked', { account: MAYA, resolver: MAYA, dnsName: dnsEncode('maya.oddsdesk.eth') }, 100, 'link-maya', 1),
    cupLog('CupLaunched', { cupId: 1n, launcher: DESK, bounty: 20_000_000n, rule: 0, winsNeeded: 1, distinctOpponents: true, verifiedOnly: false, startsAt: BigInt(T0), endsAt: BigInt(T0 + 3_600) }, 101, 'launch'),
    cupLog('CupNamed', { cupId: 1n, resolver: DESK, dnsName: dnsEncode('agentic-markets.cup.oddsdesk.eth') }, 102, 'name'),
    bookLog('OfferPosted', { offerId: 1_000_000n, offerer: DESK, source: SEPOLIA.atTimeSource, params, offererStake: 2_000_000n, takerStake: 2_000_000n, expiresAt: BigInt(T0 + 600), deadline: 0n, duration: 120n, challengeTo: '0x0000000000000000000000000000000000000000' }, 103, 'post'),
    bookLog('OfferTaken', { offerId: 1_000_000n, betId: 1_000_000n, taker: MAYA, offererStake: 2_000_000n, takerStake: 2_000_000n, startAt: BigInt(T0 + 40), deadline: BigInt(T0 + 160), sideCloseAt: BigInt(T0 + 100) }, 104, 'take'),
    bookLog('BetSettled', { betId: 1_000_000n, outcome: 2, winner: MAYA, payout: 3_960_000n, fee: 40_000n }, 105, 'settle'),
    cupLog('CupWon', { cupId: 1n, winner: MAYA, bounty: 20_000_000n, betIds: [1_000_000n] }, 106, 'claim'),
  ];
}

function fakeChain(logs: RawLog[]): ChainReader {
  return {
    blockNumber: async () => 110n,
    logs: async (from, to) => logs.filter((l) => l.blockNumber >= from && l.blockNumber <= to),
    blockTime: async (b) => T0 + Number(b - 100n) * 12,
    text: async (name, key) => (key === 'class' && name.startsWith('agent.') ? 'Agent' : null),
  };
}
const noHermes: Fetcher = async () => new Response('{}', { status: 404 });

describe('indexer: cups', () => {
  it('announces a cup when it is named, then its winner, and serves the settled bets and claim', async () => {
    const log = env.EVENT_LOG.getByName('live-cups-1');
    const res = await runInDurableObject(log, async (i: EventLog) => {
      const live = i.liveState({ chain: fakeChain(cupLogs()), fetcher: noHermes, deployBlock: 100n, cups: CUPS });
      const step = await live.indexer.step({ deployBlock: 100n, now: (T0 + 200) * 1000 });
      const cupEvents = step.events.filter((e) => e.type.startsWith('cup.'));
      return { cupEvents: cupEvents.map((e) => [e.type, e.data]), bets: await live.cupBets(T0, T0 + 3_600), claims: await live.cupClaims() };
    });
    expect(res.cupEvents).toEqual([
      [
        'cup.launched',
        expect.objectContaining({ cup: 'agentic-markets.cup.oddsdesk.eth', title: 'Agentic Markets Cup', launcher: 'agent.oddsdesk.eth', bounty: '20000000', winsNeeded: 1, rule: 'house-offers', startsAt: T0 * 1000, endsAt: (T0 + 3_600) * 1000 }),
      ],
      ['cup.won', expect.objectContaining({ cup: 'agentic-markets.cup.oddsdesk.eth', winner: 'maya.oddsdesk.eth', bounty: '20000000', betIds: ['b-1000000'] })],
    ]);
    expect(res.bets).toEqual([{ id: 'b-1000000', winner: MAYA.toLowerCase(), loser: DESK.toLowerCase(), winnerName: 'maya.oddsdesk.eth', startAtS: T0 + 40, deadlineS: T0 + 160 }]);
    expect(res.claims['agentic-markets.cup.oddsdesk.eth']).toBe(keccak256(toHex('claim')));
  });
});
