// The Mind tab folds back-to-back "nothing to do" looks into one row (Plan 08 B).

import { describe, expect, it } from 'vitest';
import type { JournalEntry } from '../core/grid';
import { foldRoutine, routineWords, tiny } from '../web/lib/journal';

let n = 0;
const entry = (action: string, thinkingCost?: string): JournalEntry => ({
  id: `j-${++n}`,
  agent: 'targets.agent.oddsdesk.eth',
  at: 1_000 * n,
  trigger: 'heartbeat',
  saw: 'the board',
  thought: 'nothing worth doing',
  action,
  ...(thinkingCost ? { thinkingCost } : {}),
});

describe('foldRoutine', () => {
  it('folds two or more consecutive sleep_until entries and keeps everything else in order', () => {
    const a = entry('post_offer');
    const s1 = entry('sleep_until', '12000');
    const s2 = entry('sleep_until', '11000');
    const s3 = entry('sleep_until', '9000');
    const b = entry('take_offer');
    const lone = entry('sleep_until', '10000');
    const c = entry('reply');
    const items = foldRoutine([a, s1, s2, s3, b, lone, c]);
    expect(items.map((i) => i.kind)).toEqual(['entry', 'routine', 'entry', 'entry', 'entry']);
    expect(items[1]).toEqual({ kind: 'routine', entries: [s1, s2, s3] });
    // A single routine look stays a card of its own.
    expect(items[3]).toEqual({ kind: 'entry', entry: lone });
  });

  it('folds a run at the end, and leaves a journal with no routine looks alone', () => {
    const x = entry('call_out');
    const items = foldRoutine([x, entry('sleep_until'), entry('sleep_until')]);
    expect(items.map((i) => i.kind)).toEqual(['entry', 'routine']);
    expect(foldRoutine([x]).map((i) => i.kind)).toEqual(['entry']);
    expect(foldRoutine([])).toEqual([]);
  });
});

describe('routineWords', () => {
  it('counts the looks and adds what they cost, in money', () => {
    const run = [12_000, 11_000, 9_000, 14_000, 13_000, 11_000].map((c) => entry('sleep_until', String(c)));
    expect(routineWords(run)).toBe('6 routine looks, nothing to do · $0.07');
    expect(routineWords([entry('sleep_until'), entry('sleep_until')])).toBe('2 routine looks, nothing to do');
    expect(routineWords([entry('sleep_until', '3000'), entry('sleep_until', '1000')])).toBe('2 routine looks, nothing to do · $0.004');
  });

  it('shows fractions of a cent to three places', () => {
    expect(tiny('4000')).toBe('$0.004');
    expect(tiny('120000')).toBe('$0.12');
  });
});
