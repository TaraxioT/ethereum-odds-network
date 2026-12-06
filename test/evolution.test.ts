// D67 and D75: fitness (net from people), the review's pick (workers only, min age, ties broken by untaken
// offers, regrow on the same job), one mutation per birth, the cause line and the model line. Pure
// (worker/agents/evolution.ts).

import { describe, expect, it } from 'vitest';
import { BRAIN_POOL, type Genome } from '../core/genome';
import {
  brainError,
  causeLine,
  defaultEvolution,
  fitnessOf,
  modelValue,
  mutate,
  patchEvolution,
  planEvolution,
  seedGenome,
  withModelLine,
  type EvoMember,
} from '../worker/agents/evolution';

const D = 1_000_000n;
const cents = (n: number) => BigInt(n) * 10_000n;
const NOW = Date.UTC(2026, 11, 6, 14, 45);
const MIN = 60_000;

const G: Genome = { model: 'claude-sonnet-5-5', effort: 'medium', edgeCents: 5, focus: 'touch', thesis: 'Quiet does not last.', changeMyMind: 'If 5 quiet periods stay quiet.', sleep: 'steady' };

/** A member; a worker's job is read from its label ("eth-closes-2.closing.agent" -> "eth-closes"). */
function m(label: string, o: Partial<EvoMember> & { ageMin?: number } = {}): EvoMember {
  const w = /^([a-z]+(?:-[a-z]+)+)-\d+\.[a-z]+\.agent$/.exec(label);
  return { label, status: 'active', bornAt: NOW - (o.ageMin ?? 120) * MIN, fromPeople: 0n, untaken: 0, untakenStreak: 0, genome: G, generation: 1, job: w ? w[1]! : null, ...o };
}

describe('fitness (D75)', () => {
  it('scores the money made from people; edge and thinking are shown only', () => {
    const f = fitnessOf({ fromPeople: -cents(51), untaken: 6, edge: cents(40), thinking: cents(91), net: 3n * D, taken: 4, wakes: 12 });
    expect(f).toEqual({ edgeCaptured: '400000', thinkingSpent: '910000', score: '-510000', net: '3000000', taken: 4, wakes: 12, fromPeople: '-510000', untaken: 6 });
  });

  it('says the cause of death in money, with the untaken offers when there were 3 or more in a row', () => {
    const line = causeLine({ fromPeople: -cents(51), untakenStreak: 6 }, { rank: 1, of: 4 }, NOW);
    expect(line).toBe('−$0.51 from people; nobody took its last 6 offers; lowest of 4 at the 14:45 review');
    expect(line).not.toMatch(/%/);
    expect(causeLine({ fromPeople: cents(20), untakenStreak: 2 }, { rank: 1, of: 3 }, NOW)).toBe('$0.20 from people; lowest of 3 at the 14:45 review');
    expect(causeLine({ fromPeople: 0n, untakenStreak: 0 }, null, NOW, 'retired by hand')).toMatch(/pruned by the desk's team at 14:45 UTC: retired by hand$/);
  });
});

describe('the review (D75)', () => {
  const s = { ...defaultEvolution(true), on: true, minAgeMin: 20 };
  const JOBS = ['eth-closes', 'btc-closes', 'eth-touches'];

  it('ranks workers only: the desk and its departments are never ranked or pruned', () => {
    const plan = planEvolution(
      [
        m('agent', { fromPeople: -5n * D }),
        m('closing.agent', { fromPeople: -4n * D }),
        m('targets.agent', { fromPeople: -3n * D }),
        m('eth-closes-1.closing.agent', { fromPeople: cents(40) }),
        m('btc-closes-1.closing.agent', { fromPeople: -cents(10) }),
        m('eth-touches-2.targets.agent', { fromPeople: cents(90) }),
      ],
      s,
      NOW,
      JOBS,
    );
    expect(plan.ranking.map((r) => r.label)).toEqual(['btc-closes-1.closing.agent', 'eth-closes-1.closing.agent', 'eth-touches-2.targets.agent']);
    expect(plan.prune).toEqual({ label: 'btc-closes-1.closing.agent', rank: 1, of: 3 });
    // Nobody else holds btc-closes, so the best worker overall is copied onto that job at once.
    expect(plan.grow).toEqual({ from: 'eth-touches-2.targets.agent', job: 'btc-closes' });
  });

  it('regrows from the best worker on the same job when there is one', () => {
    const plan = planEvolution(
      [m('eth-closes-1.closing.agent', { fromPeople: -cents(30) }), m('eth-closes-2.closing.agent', { fromPeople: cents(10) }), m('eth-touches-1.targets.agent', { fromPeople: 2n * D })],
      s,
      NOW,
      JOBS,
    );
    expect(plan.prune?.label).toBe('eth-closes-1.closing.agent');
    expect(plan.grow).toEqual({ from: 'eth-closes-2.closing.agent', job: 'eth-closes' });
  });

  it('breaks a tie in money by offers nobody took (more untaken ranks lower)', () => {
    const plan = planEvolution([m('eth-closes-1.closing.agent', { untaken: 2 }), m('btc-closes-1.closing.agent', { untaken: 7 }), m('eth-touches-1.targets.agent', { untaken: 0 })], s, NOW, JOBS);
    expect(plan.ranking.map((r) => r.label)).toEqual(['btc-closes-1.closing.agent', 'eth-closes-1.closing.agent', 'eth-touches-1.targets.agent']);
    expect(plan.prune?.label).toBe('btc-closes-1.closing.agent');
  });

  it('changes nothing when every worker is too young, and never prunes one still being issued', () => {
    const young = planEvolution([m('eth-closes-1.closing.agent', { ageMin: 5 }), m('btc-closes-1.closing.agent', { ageMin: 5 }), m('eth-touches-1.targets.agent', { ageMin: 5 })], s, NOW, JOBS);
    expect(young.prune).toBeUndefined();
    expect(young.grow).toBeUndefined();
    expect(young.reason).toMatch(/^No change/);
    const issuing = planEvolution([m('eth-closes-1.closing.agent'), m('btc-closes-1.closing.agent', { status: 'spawning', fromPeople: -9n * D }), m('eth-touches-1.targets.agent', { fromPeople: D })], s, NOW, JOBS);
    expect(issuing.ranking.map((r) => r.label)).not.toContain('btc-closes-1.closing.agent');
    expect(issuing.prune?.label).toBe('eth-closes-1.closing.agent');
  });

  it('staffs a job with no worker while under strength, from the best worker', () => {
    const plan = planEvolution([m('agent'), m('eth-closes-1.closing.agent', { fromPeople: D })], s, NOW, JOBS);
    expect(plan.prune).toBeUndefined();
    expect(plan.grow).toEqual({ from: 'eth-closes-1.closing.agent', job: 'btc-closes' });
    expect(planEvolution([m('agent')], s, NOW, JOBS).grow).toEqual({ from: null, job: 'eth-closes' });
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

  it("never changes a worker's focus: its job is permanent (D74)", () => {
    for (let i = 0; i < 100; i++) {
      const { genome, mutation } = mutate(G, Math.random, { fixedFocus: true });
      expect(genome.focus).toBe(G.focus);
      expect(mutation.trait).not.toBe('focus');
    }
  });

  it('keeps the edge within 3 to 12 cents', () => {
    const { genome } = mutate({ ...G, edgeCents: 12 }, seq([0.4, 0.1]));
    expect(genome.edgeCents).toBe(10);
    const low = mutate({ ...G, edgeCents: 3 }, seq([0.4, 0.9]));
    expect(low.genome.edgeCents).toBe(5);
  });
});

describe('records', () => {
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
    expect(cur).toMatchObject({ intervalMin: 15, minAgeMin: 20, fleetSize: 9, on: false });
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
