// D79, the Agentic Markets Cup: standings by the contract's rules and the fixture cup routes. The indexer turning
// Cups logs into cup events is tested in test/live.test.ts ("indexer: cups"), the one file that imports
// `cloudflare:test`.

import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Cup, CupsResponse } from '../core/cup';
import { claimIds, cupStatus, cupTitle, standings, toCup, type SettledBet } from '../worker/cups/model';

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
      entry: { verifiedSignIn: true, minSettledBets: 0, distinctOpponents: true },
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
      entry: { verifiedSignIn: true, minSettledBets: 0, distinctOpponents: true },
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
