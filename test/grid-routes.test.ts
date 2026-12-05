// Titles, the Hall and marks in DATA=fixtures, in the core/grid.ts shapes.

import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { ChampionsResponse, MarksResponse, TitlesResponse } from '../core/api';

describe('fixture routes', () => {
  const get = async <T>(path: string) => {
    const res = await exports.default.fetch(`http://example.com${path}`);
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };

  it('serves titles, the Hall and marks in the core/grid.ts shapes', { timeout: 20_000 }, async () => {
    const t = await get<TitlesResponse>('/api/titles');
    expect(t.titles.length).toBe(5);
    expect(t.titles.find((x) => x.holder === null)?.name).toBe('btc-close.title.odds-zzcvgh.eth');
    const c = await get<ChampionsResponse>('/api/champions');
    expect(c.champions[0]!.name).toMatch(/\.hall\.odds-zzcvgh\.eth$/);
    const m = await get<MarksResponse>('/api/marks?name=leo.odds-zzcvgh.eth');
    expect(m.marks.every((x) => x.on === 'leo.odds-zzcvgh.eth')).toBe(true);
  });
});
