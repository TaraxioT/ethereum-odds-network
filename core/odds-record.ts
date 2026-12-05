// The `odds-record` text record: the one source of a name's record on every
// surface (profile header, Records tab, board people, fleet, lineage, /api/me).
// Written only by the settlement contract's record hook, e.g.
// "v1 bets=17 won=12 lost=5 net=+31.20". Pure: used by the Worker and the web app.

import type { ProfileRecord } from './types';

export const EMPTY_RECORD: ProfileRecord = { bets: 0, won: 0, lost: 0, net: '0' };

/** Parse an `odds-record` text ("v1 bets=3 won=2 lost=1 net=+0.98") into a ProfileRecord. */
export function parseOddsRecord(text: string | null | undefined): ProfileRecord | null {
  if (!text) return null;
  const fields = Object.fromEntries(
    text
      .trim()
      .split(/\s+/)
      .map((kv) => kv.split('=') as [string, string | undefined])
      .filter(([, v]) => v !== undefined),
  ) as Record<string, string>;
  const int = (k: string) => (/^\d+$/.test(fields[k] ?? '') ? Number(fields[k]) : null);
  const bets = int('bets');
  const won = int('won');
  const lost = int('lost');
  const net = /^([+-]?)(\d+)(?:\.(\d{1,6}))?$/.exec(fields.net ?? '');
  if (bets === null || won === null || lost === null || !net) return null;
  const units = BigInt(net[2]!) * 1_000_000n + BigInt((net[3] ?? '').padEnd(6, '0') || '0');
  return { bets, won, lost, net: (net[1] === '-' && units !== 0n ? -units : units).toString() };
}

/** The text the record hook writes for `r`: "v1 bets=17 won=12 lost=5 net=+31.20". */
export function formatOddsRecord(r: ProfileRecord): string {
  const units = BigInt(r.net || '0');
  const abs = units < 0n ? -units : units;
  const cents = (abs + 5_000n) / 10_000n;
  const dollars = `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
  return `v1 bets=${r.bets} won=${r.won} lost=${r.lost} net=${units < 0n ? '-' : '+'}${dollars}`;
}
