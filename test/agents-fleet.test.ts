import { describe, expect, it } from 'vitest';
import { belowBar, demandByFamily, nextForcedStep, nextLabel, planCopy, planPrune, planReview, planSpawn, stemFor, type MemberView } from '../worker/agents/fleet';
import { decideSide, decideTake, proposeOffer, shouldReplace } from '../worker/agents/strategy';
import type { MarketView } from '../worker/agents/pricing';
import type { Bet, Offer } from '../core/types';

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0); // a Saturday: equities closed

const m = (label: string, family: MemberView['settings']['family'], won: number, lost: number, netUsd: number, extra: Partial<MemberView> = {}): MemberView => ({
  label,
  settings: { family, margin: 0.04, maxPot: 10 },
  status: 'active',
  isHouse: label === 'house',
  won,
  lost,
  net: BigInt(Math.round(netUsd * 1e6)),
  spawnedAt: NOW - 3 * 3_600_000,
  ...extra,
});

const fleet = [m('house', 'all', 0, 0, 0), m('pairs', 'head-to-head', 6, 5, 2), m('touch', 'touch', 4, 8, -6.5), m('moonshot', 'moonshot', 1, 2, -0.3)];

describe('spawn and prune decisions', () => {
  it('keep line', () => {
    expect(belowBar({ won: 4, lost: 8, net: -6_500_000n })).toBe(true);
    expect(belowBar({ won: 1, lost: 2, net: -9_000_000n })).toBe(false); // too few bets
    expect(belowBar({ won: 6, lost: 5, net: 2_000_000n })).toBe(false);
  });

  it('demand counts takes in the window', () => {
    const d = demandByFamily(
      [
        { family: 'bell', at: NOW - 60_000 },
        { family: 'bell', at: NOW - 5 * 60_000 },
        { family: 'bell', at: NOW - 40 * 60_000 },
        { family: 'touch', at: NOW - 60_000 },
      ],
      NOW,
    );
    expect(d.get('bell')).toBe(2);
    expect(d.get('touch')).toBe(1);
  });

  it('spawns only for an uncovered family with enough demand', () => {
    expect(planSpawn(fleet, new Map([['bell', 2]]), false)).toBeNull();
    expect(planSpawn(fleet, new Map([['bell', 3]]), false)?.family).toBe('bell');
    expect(planSpawn(fleet, new Map([['touch', 9]]), false)).toBeNull(); // touch has a specialist
    expect(planSpawn(fleet, new Map([['bell', 1]]), true)?.family).toBe('bell');
  });

  it('prunes the one below the bar; forced picks the worst settled', () => {
    expect(planPrune(fleet, false, NOW)?.label).toBe('touch');
    const healthy = fleet.filter((x) => x.label !== 'touch');
    expect(planPrune(healthy, false, NOW)).toBeNull();
    expect(planPrune(healthy, true, NOW)?.label).toBe('moonshot');
    expect(planPrune(healthy, true, NOW)?.reason).toMatch(/net -\$0\.30 over 3 settled bets/);
  });

  it('copies the best with the margin changed by one point', () => {
    const c = planCopy(fleet)!;
    expect(c.from).toBe('pairs');
    expect(c.settings.margin).toBeCloseTo(0.03, 9);
    expect(c.reason).toMatch(/margin 4% to 3%/);
    expect(stemFor(c)).toBe('pairs');
    expect(nextLabel('pairs', new Set(['pairs', 'pairs-2']))).toBe('pairs-3');
  });

  it('forced review cycles spawn, prune, copy', () => {
    const d = new Map([['bell', 1]] as const);
    expect(planReview(fleet, new Map(d), NOW, { step: 0 })?.kind).toBe('spawn');
    expect(planReview(fleet, new Map(d), NOW, { step: 1 })?.kind).toBe('prune');
    expect(planReview(fleet, new Map(d), NOW, { step: 2 })?.kind).toBe('copy');
    expect(planReview(fleet, new Map(), NOW, { step: 0 })?.kind).toBe('prune'); // nothing to spawn: falls through
    expect(planReview(fleet, new Map(), NOW, false)?.kind).toBe('prune');
    // After a step runs, the next forced review starts at the step after it.
    expect(nextForcedStep({ kind: 'prune', label: 'x', reason: '' }, 0)).toBe(2);
    expect(nextForcedStep(null, 4)).toBe(5);
  });
});

const view: MarketView = {
  spot: (s) => ({ 'BTC/USD': 43_788, 'ETH/USD': 1378, 'SOL/USD': 55.39, 'DOGE/USD': 0.0448, 'XRP/USD': 0.52, 'BNB/USD': 300, 'HYPE/USD': 12, TSLA: 405 })[s] ?? null,
  sigma: (s) => (s === 'SOL/USD' ? 0.8 : 0.6) / Math.sqrt(365.25 * 24 * 3600),
  rho: () => 0.7,
};

describe('agent tick decisions', () => {
  it('posts offers in money with the agent keeping its margin', () => {
    for (const family of ['head-to-head', 'touch', 'moonshot', 'bell', 'all'] as const) {
      for (let k = 0; k < 6; k++) {
        const p = proposeOffer({ family, margin: 0.04, maxPot: 10 }, k, NOW, view, 5_000_000n, 100)!;
        expect(p, `${family} ${k}`).not.toBeNull();
        expect(p.stakes.offererStake + p.stakes.takerStake).toBeLessThanOrEqual(10_000_000n);
        expect(p.stakes.offererStake).toBeLessThanOrEqual(5_000_000n);
        expect(p.reason).toMatch(/^Posted .+: stake \$[\d.]+ to win \$[\d.]+ \(fair stake \$[\d.]+\)\. /);
        expect(p.reason).not.toMatch(/\d% chance|probab/i);
      }
    }
  });

  it('real-world assets sit out while their markets are closed', () => {
    expect(proposeOffer({ family: 'rwa', margin: 0.05, maxPot: 10 }, 0, NOW, view, 5_000_000n, 100)).toBeNull();
  });

  it('replaces near expiry or when the price moved', () => {
    const own = { offerId: 1, params: { template: 'above-below' as const, feed: 'ETH/USD', lineCents: 137_800, side: 'above' as const }, durationS: 1800, expiresAt: NOW / 1000 + 100, p: 0.5 };
    expect(shouldReplace(own, { family: 'bell', margin: 0.04, maxPot: 10 }, NOW, view).replace).toBe(false);
    expect(shouldReplace({ ...own, expiresAt: NOW / 1000 + 20 }, { family: 'bell', margin: 0.04, maxPot: 10 }, NOW, view).replace).toBe(true);
    expect(shouldReplace({ ...own, p: 0.7 }, { family: 'bell', margin: 0.04, maxPot: 10 }, NOW, view).why).toBe('the price moved');
  });

  it('takes a mispriced human offer and leaves a fair one', () => {
    const base: Offer = {
      id: 'o-9',
      template: 'above-below',
      params: { template: 'above-below', feed: 'ETH/USD', lineCents: 150_000, side: 'above' },
      offerer: { ensName: 'maya.odds-zzcvgh.eth', address: '0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000', kind: 'person' },
      // Maya stakes $2 to win $3 that ETH is above $1,500 in 30 minutes: a long shot priced like a near-even bet.
      offererStake: '2000000',
      takerStake: '1000000',
      deadline: NOW + 30 * 60_000,
      expiresAt: NOW + 5 * 60_000,
      status: 'open',
      createdAt: NOW - 60_000,
    };
    const fleetAddrs = new Set(['0x09bfc6ad4e4e8ae04c8624797163581ae92f4d8c']);
    const t = decideTake({ family: 'all', margin: 0.05, maxPot: 10 }, base, view, NOW, 5_000_000n, 100, fleetAddrs, '0x09bFC6Ad4E4E8aE04c8624797163581AE92F4d8C')!;
    expect(t.amount).toBe(1_000_000n);
    expect(t.reason).toMatch(/^Took the other side of maya's "ETH at or above \$1,500": put in \$1 to win \$3/);
    // Fairly priced (at the line, even money with a margin for Maya): no take.
    const fair = { ...base, params: { ...base.params, lineCents: 137_800 }, offererStake: '1000000', takerStake: '1000000' } as Offer;
    expect(decideTake({ family: 'all', margin: 0.05, maxPot: 10 }, fair, view, NOW, 5_000_000n, 100, fleetAddrs, '0x09bFC6Ad4E4E8aE04c8624797163581AE92F4d8C')).toBeNull();
    // Never takes the fleet's own offers; specialists stay in their family.
    expect(decideTake({ family: 'all', margin: 0.05, maxPot: 10 }, { ...base, offerer: { ...base.offerer, address: '0x09bFC6Ad4E4E8aE04c8624797163581AE92F4d8C' } }, view, NOW, 5_000_000n, 100, fleetAddrs, '0x1')).toBeNull();
    expect(decideTake({ family: 'head-to-head', margin: 0.05, maxPot: 10 }, base, view, NOW, 5_000_000n, 100, fleetAddrs, '0x1')).toBeNull();
  });

  it('side-bets only where the source allows it, against a lopsided pool', () => {
    const offer: Offer = {
      id: 'o-3',
      template: 'above-below',
      params: { template: 'above-below', feed: 'ETH/USD', lineCents: 145_000, side: 'above' },
      offerer: { ensName: 'maya.odds-zzcvgh.eth', address: '0x84Da8D6A9A0313463bC0D9191F4C384B69ECa000', kind: 'person' },
      offererStake: '1000000',
      takerStake: '1000000',
      deadline: NOW + 30 * 60_000,
      expiresAt: NOW,
      status: 'taken',
      createdAt: NOW - 60_000,
    };
    const bet: Bet = {
      id: 'b-12',
      offer,
      taker: { ensName: 'leo.odds-zzcvgh.eth', address: '0x0000000000000000000000000000000000000002', kind: 'person' },
      startAt: NOW + 15_000,
      deadline: NOW + 30 * 60_000,
      sideCloseAt: NOW + 15 * 60_000,
      status: 'live',
    };
    const pool = { betId: 'b-12', yesTotal: '2000000', noTotal: '0', entries: [] };
    const s = { family: 'all' as const, margin: 0.04, maxPot: 10 };
    const d = decideSide(s, bet, pool, view, NOW, 5_000_000n, 100, '0x09bFC6Ad4E4E8aE04c8624797163581AE92F4d8C', undefined)!;
    expect(d.onYes).toBe(false);
    expect(d.amount).toBeGreaterThanOrEqual(500_000n);
    expect(d.reason).toMatch(/^Side bet \$[\d.]+ on "ETH ends below \$1,450" \(b-12\): the crowd has \$2 on yes and \$0 on no/);
    const touchBet = { ...bet, offer: { ...offer, template: 'touch' as const, params: { template: 'touch' as const, feed: 'ETH/USD', lineCents: 145_000, direction: 'up' as const } } };
    expect(decideSide(s, touchBet, pool, view, NOW, 5_000_000n, 100, '0x1', undefined)).toBeNull();
  });
});
