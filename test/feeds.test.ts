import { describe, expect, it } from 'vitest';
import { FEEDS, isMarketOpen } from '../core/feeds';

const at = (iso: string) => Date.parse(iso);

describe('market hours', () => {
  it('crypto is always open', () => {
    expect(isMarketOpen('24/7', at('2026-12-05T12:00:00Z'))).toBe(true);
  });
  it('equities: closed Saturday, open Sunday 20:00 NY, closed Friday 20:00 NY', () => {
    expect(isMarketOpen('us-equity-24/5', at('2026-12-05T15:00:00Z'))).toBe(false); // Sat
    expect(isMarketOpen('us-equity-24/5', at('2026-12-07T01:00:00Z'))).toBe(true); // Sun 20:00 EST
    expect(isMarketOpen('us-equity-24/5', at('2026-12-07T00:59:00Z'))).toBe(false); // Sun 19:59 EST
    expect(isMarketOpen('us-equity-24/5', at('2026-12-05T00:59:00Z'))).toBe(true); // Fri 19:59 EST
    expect(isMarketOpen('us-equity-24/5', at('2026-12-05T01:00:00Z'))).toBe(false); // Fri 20:00 EST
  });
  it('metals have a daily 17:00-18:00 NY break', () => {
    expect(isMarketOpen('cme-23/5', at('2026-12-08T22:30:00Z'))).toBe(false); // Tue 17:30 EST
    expect(isMarketOpen('cme-23/5', at('2026-12-08T23:00:00Z'))).toBe(true); // Tue 18:00 EST
  });
  it('every feed is entitled and has a 32-byte id', () => {
    for (const f of FEEDS) {
      expect(f.entitled).toBe(true);
      expect(f.id).toMatch(/^0x[0-9a-f]{64}$/);
    }
  });
});
