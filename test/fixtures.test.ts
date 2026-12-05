import { describe, expect, it } from 'vitest';
import { TEMPLATE_IDS } from '../core/types';
import { buildFixtures } from '../core/fixtures';

describe('fixtures', () => {
  const now = Date.UTC(2026, 11, 5, 12, 0, 0);

  it('is deterministic for the same now and seed', () => {
    expect(buildFixtures(now)).toEqual(buildFixtures(now));
  });

  it('covers every template and keeps events ordered', () => {
    const fx = buildFixtures(now);
    const templates = new Set([...fx.offers.map((o) => o.template), ...fx.bets.map((b) => b.offer.template)]);
    for (const t of TEMPLATE_IDS) expect(templates.has(t)).toBe(true);
    fx.events.forEach((e, i) => {
      expect(e.seq).toBe(i + 1);
      if (i > 0) expect(e.ts).toBeGreaterThanOrEqual(fx.events[i - 1]!.ts);
    });
  });

  it('uses live-ish prices (ETH near $1,370, never $3,000)', () => {
    const fx = buildFixtures(now);
    const ethLines = [...fx.offers, ...fx.bets.map((b) => b.offer)]
      .map((o) => o.params)
      .filter((p) => 'feed' in p && p.feed === 'ETH/USD' && 'lineCents' in p)
      .map((p) => (p as { lineCents: number }).lineCents);
    for (const c of ethLines) expect(c).toBeLessThan(200_000);
  });
});
