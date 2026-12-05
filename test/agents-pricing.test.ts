import { describe, expect, it } from 'vitest';
import {
  bestSideBet,
  correlation,
  fairYes,
  niceLineCents,
  normCdf,
  offerStakes,
  offererEdge,
  probAbove,
  probBeats,
  probBetween,
  probBigMove,
  probExitBand,
  probTouch,
  sideEdge,
  sigmaFromSamples,
  takerEdge,
  type MarketView,
  type Sample,
} from '../worker/agents/pricing';

const YEAR = 365.25 * 24 * 3600;
const sig = (yearly: number) => yearly / Math.sqrt(YEAR);

describe('normCdf', () => {
  it('matches known values', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 12);
    expect(normCdf(1.959963984540054)).toBeCloseTo(0.975, 9);
    expect(normCdf(-1)).toBeCloseTo(0.15865525393145707, 9);
    expect(normCdf(3)).toBeCloseTo(0.9986501019683699, 9);
    expect(normCdf(-8)).toBeLessThan(1e-14);
  });
});

describe('volatility', () => {
  it('recovers a known per-second volatility from a regular path', () => {
    // Alternating +/- r every 10 s: sigma^2 = r^2 / 10.
    const r = 0.001;
    const s: Sample[] = [];
    let p = 100;
    for (let i = 0; i < 50; i++) {
      s.push({ t: i * 10_000, price: p });
      p *= Math.exp(i % 2 ? -r : r);
    }
    const est = sigmaFromSamples(s);
    expect(est.n).toBe(49);
    expect(est.sigma).toBeCloseTo(r / Math.sqrt(10), 9);
  });

  it('correlation is +1 for proportional moves and falls back when thin', () => {
    const a: Sample[] = [];
    const b: Sample[] = [];
    for (let i = 0; i < 30; i++) {
      const x = Math.sin(i * 1.7) * 0.01;
      a.push({ t: i * 20_000, price: 100 * Math.exp(x) });
      b.push({ t: i * 20_000, price: 50 * Math.exp(2 * x) });
    }
    expect(correlation(a, b)).toBeCloseTo(0.95, 6); // clamped
    expect(correlation(a.slice(0, 3), b.slice(0, 3), 0.42)).toBe(0.42);
  });
});

describe('probabilities', () => {
  const s = sig(0.65);
  it('at the money is about a coin flip; far lines are long shots', () => {
    expect(probAbove(1000, 1000, s, 3600)).toBeCloseTo(0.5, 2);
    expect(probAbove(1000, 1100, s, 3600)).toBeLessThan(0.01);
    expect(probAbove(1000, 900, s, 3600)).toBeGreaterThan(0.99);
    expect(probAbove(1000, 1000, s, 0)).toBe(1);
  });

  it('range is the mass between two lines', () => {
    const p = probBetween(1000, 990, 1010, s, 3600);
    expect(p).toBeCloseTo(probAbove(1000, 990, s, 3600) - probAbove(1000, 1010, s, 3600), 12);
    expect(p).toBeGreaterThan(0.75); // ±1% is about ±1.45 sigma over an hour
    expect(p).toBeLessThan(0.95);
  });

  it('touch is about twice the chance of ending past the line', () => {
    const t = probTouch(1000, 1010, s, 1800);
    const end = probAbove(1000, 1010, s, 1800);
    expect(t).toBeGreaterThan(1.9 * end);
    expect(t).toBeLessThan(2.1 * end + 0.01);
    expect(probTouch(1000, 990, s, 1800)).toBeCloseTo(probTouch(1000, 1000 * (1000 / 990), s, 1800), 6);
    expect(probTouch(1000, 1000, s, 1800)).toBe(1);
  });

  it('deep out-of-the-money touch is a long shot', () => {
    const p = probTouch(43_788, 50_000, sig(0.5), 1800);
    expect(p).toBeLessThan(1e-6);
  });

  it('big move: two-sided band, between one touch and two touches', () => {
    const one = probTouch(1000, 1000 * 1.005, s, 1800);
    const both = probBigMove(50, s, 1800);
    expect(both).toBeGreaterThan(one);
    expect(both).toBeLessThan(2 * one + 1e-9);
    // a band already crossed is certain
    expect(probBigMove(50, s, 1800, Math.log(1.006))).toBe(1);
    // a symmetric wide band in a long time is nearly certain
    expect(probExitBand(0.001, 0.001, 0.1)).toBeGreaterThan(0.999);
  });

  it('head-to-head of identical assets is a coin flip; the more volatile drifts down in log terms', () => {
    expect(probBeats(s, s, 0.6, 3600)).toBeCloseTo(0.5, 12);
    expect(probBeats(2 * s, s, 0.6, 3600)).toBeLessThan(0.5);
    expect(probBeats(s, s, 0.6, 3600, 0.01)).toBeGreaterThan(0.9);
  });

  it('fairYes prices each template from a market view', () => {
    const view: MarketView = {
      spot: (sym) => ({ 'ETH/USD': 1378, 'SOL/USD': 55.39 })[sym] ?? null,
      sigma: () => s,
      rho: () => 0.7,
    };
    expect(fairYes({ template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' }, 3600, view)).toBeCloseTo(0.5, 9);
    expect(fairYes({ template: 'above-below', feed: 'ETH/USD', lineCents: 137_800, side: 'above' }, 1800, view)).toBeCloseTo(0.5, 2);
    expect(fairYes({ template: 'moonshot', feed: 'SOL/USD', lineCents: 0, moveBps: 1000 }, 3600, view)).toBeLessThan(0.001);
    expect(fairYes({ template: 'touch', feed: 'BTC/USD', lineCents: 1, direction: 'up' }, 60, view)).toBeNull();
    // a live big move that has already moved half way is likelier than a fresh one
    const fresh = fairYes({ template: 'big-move', feed: 'ETH/USD', moveBps: 100 }, 1800, view)!;
    const halfway = fairYes({ template: 'big-move', feed: 'ETH/USD', moveBps: 100 }, 1800, view, { 'ETH/USD': 1378 / 1.005 })!;
    expect(halfway).toBeGreaterThan(fresh);
  });
});

describe('stakes in money', () => {
  it('a fair coin with no margin and no fee splits the pot evenly', () => {
    expect(offerStakes(0.5, 0, 4_000_000n, 0)).toEqual({ offererStake: 2_000_000n, takerStake: 2_000_000n });
  });

  it('a margin makes the offerer stake less than fair, rounded to cents', () => {
    const q = offerStakes(0.5, 0.04, 5_000_000n, 100)!;
    expect(q.offererStake + q.takerStake).toBe(5_000_000n);
    expect(q.offererStake % 10_000n).toBe(0n);
    expect(q.offererStake).toBeLessThan(2_500_000n);
    // the edge it leaves the agent is at least the margin
    expect(offererEdge(0.5, q.offererStake, q.takerStake, 100)).toBeGreaterThanOrEqual(0.04 - 1e-9);
  });

  it('a long shot puts a small stake against a big one', () => {
    const q = offerStakes(0.12, 0.03, 10_000_000n, 100)!;
    expect(q.offererStake).toBeLessThan(1_000_000n);
    expect(q.takerStake).toBeGreaterThan(9_000_000n);
  });

  it('refuses prices that leave a side under 10 cents or no edge at all', () => {
    expect(offerStakes(0.01, 0.04, 2_000_000n)).toBeNull();
    expect(offerStakes(0.5, 0.6, 2_000_000n)).toBeNull();
    expect(offerStakes(1, 0, 2_000_000n)).toBeNull();
  });

  it('taker edge: an offer giving away too much is worth taking', () => {
    // Offerer stakes $1 to win $2 on a claim with a 20% chance: taker risks $1 to win $1 at 80%.
    expect(takerEdge(0.2, 1_000_000n, 1_000_000n, 0)).toBeCloseTo(0.3, 9);
    // At a fair price the edge is zero (no fee).
    expect(takerEdge(0.25, 3_000_000n, 1_000_000n, 0)).toBeCloseTo(0.5, 9);
    expect(takerEdge(0.75, 3_000_000n, 1_000_000n, 0)).toBeCloseTo(0, 9);
  });

  it('side bets: an empty other side refunds; a lopsided pool pays the contrarian', () => {
    expect(sideEdge(0.9, 1_000_000n, 0n, 0n)).toBe(0);
    // Crowd has $10 on yes, $1 on no; we think no is 50%: $1 on no would win $11 for $2 in.
    const e = sideEdge(0.5, 1_000_000n, 1_000_000n, 10_000_000n, 0);
    expect(e).toBeCloseTo(0.5 * 12 / 2 - 1, 9);
    const best = bestSideBet(0.5, { yes: 10_000_000n, no: 1_000_000n }, [500_000n, 1_000_000n], 0.05, 0)!;
    expect(best.onYes).toBe(false);
    expect(bestSideBet(0.5, { yes: 1_000_000n, no: 1_000_000n }, [1_000_000n], 0.05, 0)).toBeNull();
  });

  it('lines are rounded to nice numbers', () => {
    expect(niceLineCents(43_788.12)).toBe(4_380_000);
    expect(niceLineCents(1378.4)).toBe(138_000);
    expect(niceLineCents(55.39)).toBe(5_540);
  });
});
