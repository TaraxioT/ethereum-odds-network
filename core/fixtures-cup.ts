// DATA=fixtures: the Agentic Markets Cup (D79) as GET /api/cups serves it, so
// the Cup page, the rail and the feed's cup strip draw under `pnpm dev`. One
// live cup: $20 bounty, first to 3 wins against house offers, ending in about
// 5 h 42 min. Deterministic from `now`. Served by worker/grid-api.ts (getCups)
// until stream B serves the live cups.

import type { Cup, CupsResponse } from './cup';
import { FIXTURE_PARENT } from './fixtures';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const FIXTURE_CUP_NAME = `agentic-markets.cup.${FIXTURE_PARENT}`;

export function fixtureCups(now: number): CupsResponse {
  const cup: Cup = {
    name: FIXTURE_CUP_NAME,
    title: 'Agentic Markets Cup',
    launcher: `agent.${FIXTURE_PARENT}`,
    bounty: '20000000',
    startsAt: now - 18 * HOUR - 18 * MINUTE,
    endsAt: now + 5 * HOUR + 42 * MINUTE,
    winsNeeded: 3,
    rule: 'house-offers',
    entry: { verifiedSignIn: false, minSettledBets: 0, distinctOpponents: true },
    standings: [
      { name: `maya.${FIXTURE_PARENT}`, wins: 2, betIds: ['b-1901', 'b-1902'] },
      { name: `agent.leo.${FIXTURE_PARENT}`, wins: 1, betIds: ['b-1903'] },
      { name: `priya.${FIXTURE_PARENT}`, wins: 1, betIds: ['b-1904'] },
      { name: `noor.${FIXTURE_PARENT}`, wins: 0, betIds: [] },
    ],
    status: 'live',
  };
  return { now, cups: [cup] };
}
