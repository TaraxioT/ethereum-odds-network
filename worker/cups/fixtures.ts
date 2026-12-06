// D79 in DATA=fixtures: one live cup, the Agentic Markets Cup. $20 in escrow from the desk agent, first to 3 wins
// against house offers, with the entry rules (a verified X sign-in, D83; each win against a different
// opponent). Joining is POST /api/cups/:name/join (worker/cups/join.ts). Three entrants stand at 2, 1 and 1 wins. Their bets are real settled wins
// against house agents in the fixture book where it has them, otherwise stable sample ids.

import type { Cup } from '../../core/cup';
import type { NewEvent } from '../../core/events';
import { fakeTx, fixtureAddress, fixtureName, fixturePersonAgent, FIXTURE_PARENT } from '../../core/fixtures';
import type { Book } from '../../core/book';
import { entryRules } from './model';

const HOUR = 60 * 60_000;
export const FIXTURE_CUP_NAME = `agentic-markets.cup.${FIXTURE_PARENT}`;
const BOUNTY = '20000000';
const WINS_NEEDED = 3;

/** [entrant, wins] */
const ENTRANTS = (): Array<[string, number]> => [
  [fixtureName('maya'), 2],
  [fixturePersonAgent('leo'), 1],
  [fixtureName('priya'), 1],
];

const isHouseName = (name: string): boolean => name === `agent.${FIXTURE_PARENT}` || name.endsWith(`.agent.${FIXTURE_PARENT}`);

/** The cup's window: began two hours before the fixtures were seeded, ends six hours after. */
const window = (anchor: number) => ({ startsAt: anchor - 2 * HOUR, endsAt: anchor + 6 * HOUR });

/** Each entrant's wins: settled bets in the book they won against house agents (distinct), padded with sample ids. */
function winsOf(name: string, want: number, book: Book | null): string[] {
  const ids: string[] = [];
  const beaten = new Set<string>();
  for (const b of book ? [...book.bets.values()] : []) {
    if (ids.length >= want) break;
    if (b.status !== 'settled' || !b.outcome) continue;
    const [winner, loser] = b.outcome === 'taker' ? [b.taker.ensName, b.offer.offerer.ensName] : [b.offer.offerer.ensName, b.taker.ensName];
    if (winner !== name || !isHouseName(loser) || beaten.has(loser)) continue;
    beaten.add(loser);
    ids.push(b.id);
  }
  for (let n = 1; ids.length < want; n++) ids.push(`b-cup-${name.split('.')[0]}-${n}`);
  return ids;
}

export function fixtureCups(anchor: number, book: Book | null): Cup[] {
  const { startsAt, endsAt } = window(anchor);
  return [
    {
      name: FIXTURE_CUP_NAME,
      title: 'Agentic Markets Cup',
      launcher: fixtureName('agent'),
      bounty: BOUNTY,
      startsAt,
      endsAt,
      winsNeeded: WINS_NEEDED,
      rule: 'house-offers',
      entry: entryRules(true, true),
      standings: ENTRANTS().map(([name, wins]) => ({ name, wins, betIds: winsOf(name, wins, book) })),
      status: 'live',
      contract: fixtureAddress('cups'),
      cupId: '1',
    },
  ];
}

/** The cup's launch on the fixture event log (so the Wire shows it). */
export function fixtureCupEvents(anchor: number): Array<NewEvent & { ts: number }> {
  const { startsAt, endsAt } = window(anchor);
  return [
    {
      ts: startsAt,
      type: 'cup.launched',
      data: {
        cup: FIXTURE_CUP_NAME,
        title: 'Agentic Markets Cup',
        launcher: fixtureName('agent'),
        bounty: BOUNTY,
        winsNeeded: WINS_NEEDED,
        rule: 'house-offers',
        startsAt,
        endsAt,
        txHash: fakeTx('cup:agentic-markets'),
      },
    },
  ];
}
