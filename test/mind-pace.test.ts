import { describe, expect, it } from 'vitest';
import { DEMO_RULES, RULES } from '../worker/mind/prompt';
import { dailyBudget, DOLLAR } from '../worker/mind/limits';
import { demoPace } from '../worker/pace';

describe('demo pace', () => {
  it('rewrites the offer and sleep lengths in the rules', () => {
    expect(DEMO_RULES).not.toBe(RULES);
    expect(DEMO_RULES).toContain('open 1 to 3 minutes');
    expect(DEMO_RULES).toContain('(2 to 5 minutes)');
    expect(DEMO_RULES).not.toContain('5 to 15 minutes open');
  });
  it('is on only for PACE=demo, with a larger thinking budget', () => {
    expect(demoPace({ PACE: 'demo' })).toBe(true);
    expect(demoPace({ PACE: 'normal' })).toBe(false);
    expect(demoPace({})).toBe(false);
    expect(dailyBudget(true, true)).toBe(12n * DOLLAR);
    expect(dailyBudget(false)).toBe((3n * DOLLAR) / 2n);
  });
});
