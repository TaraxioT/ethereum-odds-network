// D67: fitness math, the review's pick (min age, live children, the desk agent untouchable), one mutation per
// birth, names, the cause line and the model line. Pure (worker/agents/evolution.ts).

import { describe, expect, it } from 'vitest';
import { BRAIN_POOL, type Genome } from '../core/genome';
import {
  birthLabel,
  brainError,
  causeLine,
  defaultEvolution,
  fitnessOf,
  modelValue,
  mutate,
  patchEvolution,
  planEvolution,
  scoreRate,
  seedGenome,
  withModelLine,
  type EvoMember,
} from '../worker/agents/evolution';

const D = 1_000_000n;
const cents = (n: number) => BigInt(n) * 10_000n;
const NOW = Date.UTC(2026, 11, 6, 14, 45);
const MIN = 60_000;

const G: Genome = { model: 'claude-sonnet-5-5', effort: 'medium', edgeCents: 5, focus: 'touch', thesis: 'Quiet does not last.', changeMyMind: 'If 5 quiet periods stay quiet.', sleep: 'steady' };

function m(label: string, o: Partial<EvoMember> & { ageMin?: number } = {}): EvoMember {
  return { label, status: 'active', bornAt: NOW - (o.ageMin ?? 120) * MIN, edge: 0n, thinking: 0n, genome: G, generation: 0, ...o };
}

describe('fitness', () => {
  it('is edge captured minus thinking spent, with net shown only', () => {
    const f = fitnessOf({ edge: cents(40), thinking: cents(91), net: 3n * D, taken: 4, wakes: 12 });
    expect(f).toEqual({ edgeCaptured: '400000', thinkingSpent: '910000', score: '-510000', net: '3000000', taken: 4, wakes: 12 });
  });

  it('ranks by score per hour alive (an agent under 15 minutes counts as 15 minutes)', () => {
    expect(scoreRate(1n * D, NOW - 2 * 60 * MIN, NOW)).toBe(500_000);
    expect(scoreRate(1n * D, NOW - 1 * MIN, NOW)).toBe(4_000_000);
  });

  it('says the cause of death in money', () => {
    const line = causeLine({ edge: cents(40), thinking: cents(91) }, { rank: 1, of: 6 }, NOW);
    expect(line).toBe('edge $0.40 minus thinking $0.91 = −$0.51, lowest of 6 at the 14:45 review');
    expect(line).not.toMatch(/%/);
    // A negative edge keeps its sign, so the sum adds up on screen (live: −$0.69 − $0.07 = −$0.76).
    expect(causeLine({ edge: -cents(69), thinking: cents(7) }, { rank: 1, of: 4 }, NOW)).toBe('edge −$0.69 minus thinking $0.07 = −$0.76, lowest of 4 at the 14:45 review');
  });
});

describe('the review', () => {
  const s = { ...defaultEvolution(true), on: true, fleetSize: 4, minAgeMin: 20 };

  it('prunes the lowest eligible and grows one from the best; never the desk agent', () => {
    const plan = planEvolution(
      [
        m('agent', { edge: 0n, thinking: 5n * D }), // the desk agent scores worst, and is never ranked
        m('versus.agent', { edge: cents(40), thinking: cents(91) }),
        m('targets.agent', { edge: 0n, thinking: 2n * D }), // worst below the desk, but its name holds a live child
        m('eth-wicks.targets.agent', { edge: 0n, thinking: 3n * D, ageMin: 10 }), // too young
        m('closing.agent', { edge: 2n * D, thinking: cents(30) }),
      ],
      s,
      NOW,
    );
    expect(plan.ranking.map((r) => r.label)).not.toContain('agent');
    expect(plan.prune).toEqual({ label: 'versus.agent', rank: 3, of: 4 });
    expect(plan.grow).toEqual({ from: 'closing.agent' });
    expect(plan.ranking.find((r) => r.label === 'targets.agent')?.why).toBe('its name holds live children');
    expect(plan.ranking.find((r) => r.label === 'eth-wicks.targets.agent')?.why).toBe('younger than 20 minutes');
  });

  it('changes nothing when every candidate is too young', () => {
    const plan = planEvolution([m('agent'), ...['a', 'b', 'c', 'd'].map((x) => m(`btc-${x}.agent`, { ageMin: 5 }))], s, NOW);
    expect(plan.prune).toBeUndefined();
    expect(plan.grow).toBeUndefined();
    expect(plan.reason).toMatch(/^No change/);
  });

  it('only grows when under strength, and only prunes when over', () => {
    const three = planEvolution([m('agent'), m('versus.agent'), m('targets.agent'), m('closing.agent')], s, NOW);
    expect(three.prune).toBeUndefined();
    expect(three.grow).toBeDefined();
    const five = planEvolution([m('agent'), m('a1.agent'), m('a2.agent'), m('a3.agent'), m('a4.agent', { thinking: D }), m('a5.agent')], s, NOW);
    expect(five.prune?.label).toBe('a4.agent');
    expect(five.grow).toBeUndefined();
  });

  it('counts an agent still being issued as live but never prunes it', () => {
    const plan = planEvolution([m('agent'), m('a1.agent'), m('a2.agent'), m('a3.agent'), m('new.agent', { status: 'spawning', thinking: 9n * D })], s, NOW);
    expect(plan.ranking.map((r) => r.label)).not.toContain('new.agent');
    expect(plan.prune?.label).not.toBe('new.agent');
  });

  it('grows from the desk agent when nobody below it is trading', () => {
    expect(planEvolution([m('agent')], s, NOW).grow).toEqual({ from: 'agent' });
  });
});

describe('mutation', () => {
  const seq = (xs: number[]) => {
    let i = 0;
    return () => xs[i++ % xs.length]!;
  };
  const changed = (a: Genome, b: Genome) => {
    const traits = [a.model !== b.model || a.effort !== b.effort, a.edgeCents !== b.edgeCents, a.sleep !== b.sleep, a.focus !== b.focus, a.thesis !== b.thesis && a.focus === b.focus];
    return traits.filter(Boolean).length;
  };

  it('changes exactly one trait, whatever the dice say', () => {
    for (let i = 0; i < 200; i++) {
      const { genome, mutation } = mutate(G);
      expect(changed(G, genome)).toBe(1);
      expect(mutation.trait).not.toBe('none');
    }
  });

  it('moves the model inside the pool', () => {
    const { genome, mutation } = mutate(G, seq([0.1, 0.5]));
    expect(mutation.trait).toBe('model');
    expect(BRAIN_POOL.some((b) => b.model === genome.model && b.effort === genome.effort)).toBe(true);
    expect(mutation.from).toBe('claude-sonnet-5-5 · medium');
  });

  it('keeps the edge within 3 to 12 cents', () => {
    const { genome } = mutate({ ...G, edgeCents: 12 }, seq([0.4, 0.1]));
    expect(genome.edgeCents).toBe(10);
    const low = mutate({ ...G, edgeCents: 3 }, seq([0.4, 0.9]));
    expect(low.genome.edgeCents).toBe(5);
  });
});

describe('names and records', () => {
  it('names a newborn <asset>-<word> for its focus, never a used leaf, under its live role specialist', () => {
    expect(birthLabel('touch', new Set(['eth-wicks']), new Set(['targets.agent']))).toBe('btc-wicks.targets.agent');
    expect(birthLabel('touch', new Set(['eth-wicks']), new Set())).toBe('btc-wicks.agent');
    expect(birthLabel('head-to-head', new Set(), new Set(['versus.agent']))).toBe('sol-pairs.versus.agent');
  });

  it('writes the model line once, at the end of agent-context', () => {
    const text = withModelLine('I price wicks.\nmodel: claude-sonnet-5-5 · medium', { model: 'glm-5.3', effort: 'low' });
    expect(text).toBe('I price wicks.\nmodel: glm-5.3 · low');
    expect(modelValue({ model: 'glm-5.3-flash', effort: 'low' })).toBe('glm-5.3-flash · low');
  });

  it('seeds the live fleet with the plan 08 brains', () => {
    const settings = { family: 'head-to-head' as const, margin: 0.04, maxPot: 10 };
    expect(seedGenome('versus.agent', settings, null)).toMatchObject({ model: 'glm-5.3', effort: 'low', edgeCents: 7, focus: 'head-to-head' });
    expect(seedGenome('agent', { ...settings, family: 'all' }, null)).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'medium', edgeCents: 6 });
    expect(seedGenome('closing.agent', { ...settings, family: 'bell' }, null)).toMatchObject({ model: 'claude-haiku-5-5', effort: 'medium', edgeCents: 4 });
    const child = seedGenome('eth-wicks.targets.agent', { ...settings, family: 'touch' }, { thesis: 'Wicks come back within the hour.', changeMyMind: 'If 5 retouches miss.' }, seedGenome('targets.agent', { ...settings, family: 'touch' }, null));
    expect(child).toMatchObject({ model: 'glm-5.3-flash', effort: 'low', edgeCents: 5, sleep: 'eager', thesis: 'Wicks come back within the hour.' });
  });

  it('checks a brain against what each provider takes', () => {
    expect(brainError('glm-5.3', 'medium')).toMatch(/low, high, max/);
    expect(brainError('claude-haiku-5-5', 'medium')).toBeNull();
    expect(brainError('gpt-5', 'low')).toMatch(/model must be/);
  });

  it('validates admin settings', () => {
    const cur = defaultEvolution(true);
    expect(cur).toMatchObject({ intervalMin: 15, minAgeMin: 20, fleetSize: 4, on: false });
    expect(defaultEvolution(false).intervalMin).toBe(60);
    expect(patchEvolution(cur, { intervalMin: 30, on: true })).toMatchObject({ intervalMin: 30, on: true });
    expect(patchEvolution(cur, { fleetSize: 0 })).toEqual({ error: 'fleetSize must be a whole number from 1 to 12' });
  });
});

describe('agent-context carries the model and the real edge (D66, D67)', () => {
  it('replaces the stale margin setting with the edge and appends the model line once', async () => {
    const { withModelLine, contextStamp } = await import('../worker/agents/evolution');
    const before = 'A specialist. Settings: family=touch; margin=4%; max pot=$5. Results in odds-record.\nmodel: claude-sonnet-5-5 · medium';
    const after = withModelLine(before, { model: 'glm-5.3-flash', effort: 'low', edgeCents: 5 });
    expect(after).toBe('A specialist. Settings: family=touch; edge=5 cents per dollar of pot; max pot=$5. Results in odds-record.\nmodel: glm-5.3-flash · low');
    expect(withModelLine(after, { model: 'glm-5.3-flash', effort: 'low', edgeCents: 7 })).toContain('edge=7 cents per dollar of pot');
    expect(contextStamp({ model: 'glm-5.3', effort: 'low', edgeCents: 6 })).toBe('glm-5.3 · low | edge 6');
  });
});
