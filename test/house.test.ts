// D73, D74, D78: the house only makes markets. Who is the house, who a mind is woken for, the job a department
// writes on its worker (format, parse, enforce), worker names, and a person's agent's challenge cap. Pure.

import { describe, expect, it } from 'vitest';
import type { EventEnvelope } from '../core/events';
import type { OfferParams } from '../core/types';
import {
  JOBS,
  challengeRefusal,
  checkJob,
  formatJob,
  houseIdentity,
  isHouseName,
  jobByStem,
  jobOfLabel,
  jobStem,
  nextWorkerLabel,
  parseChallengeCap,
  parseJob,
  roleOfName,
  toAgentJob,
  jobsCovering,
} from '../worker/agents/jobs';
import { recipientsFor } from '../worker/mind/router';

const P = 'oddsdesk.eth';
const D = 1_000_000n;
const n = (label: string) => `${label}.${P}`;

const ethClose: OfferParams = { template: 'above-below', feed: 'ETH/USD', lineCents: 140_000, side: 'above' };
const btcClose: OfferParams = { template: 'above-below', feed: 'BTC/USD', lineCents: 4_400_000, side: 'below' };
const ethTouch: OfferParams = { template: 'touch', feed: 'ETH/USD', lineCents: 145_000, direction: 'up' };
const ethVsSol: OfferParams = { template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' };

describe('who is the house (D73)', () => {
  it('is the desk, its departments and their workers; never a person or a person’s agent', () => {
    expect(roleOfName(n('agent'))).toBe('desk');
    expect(roleOfName(n('closing.agent'))).toBe('department');
    expect(roleOfName(n('eth-closes-3.closing.agent'))).toBe('worker');
    expect(roleOfName(n('agent.maya'))).toBe('person-agent');
    expect(roleOfName(n('maya'))).toBeNull();
    for (const h of ['agent', 'markets.agent', 'eth-vs-sol-1.versus.agent']) expect(isHouseName(n(h))).toBe(true);
    for (const x of ['maya', 'agent.maya', 'agent.eth']) expect(isHouseName(n(x))).toBe(false);
    expect(isHouseName('agent.other.eth')).toBe(false);
  });
});

describe('what wakes a mind (D73)', () => {
  const ready = [n('agent'), n('closing.agent'), n('eth-closes-1.closing.agent'), n('eth-touches-1.targets.agent')];
  const offer = (offerer: string, extra: Record<string, unknown> = {}) =>
    ({ seq: 1, ts: 0, type: 'offer.posted', data: { offer: { id: 'o-1', params: ethClose, offerer: { ensName: offerer, kind: 'person' }, ...extra } } }) as unknown as EventEnvelope;

  it('never hands a house agent’s offer to the house', () => {
    expect(recipientsFor(offer(n('eth-closes-1.closing.agent')), ready)).toEqual([]);
    expect(recipientsFor(offer(n('agent')), ready)).toEqual([]);
  });

  it('hands a person’s open odds to every ready mind (each checks its own job), and a challenge only to its target', () => {
    expect(recipientsFor(offer(n('maya')), ready)).toEqual(ready);
    expect(recipientsFor(offer(n('maya'), { challengeTo: n('closing.agent') }), ready)).toEqual([n('closing.agent')]);
    expect(recipientsFor(offer(n('maya'), { challengeTo: n('leo') }), ready)).toEqual([]);
  });

  it('wakes only the two sides of a take; no watchers', () => {
    const taken = { seq: 2, ts: 0, type: 'offer.taken', data: { bet: { offer: { offerer: { ensName: n('eth-closes-1.closing.agent') } }, taker: { ensName: n('maya') } } } } as unknown as EventEnvelope;
    expect(recipientsFor(taken, ready)).toEqual([n('eth-closes-1.closing.agent')]);
    const callout = { seq: 3, ts: 0, type: 'callout.sent', data: { to: n('closing.agent'), from: n('maya') } } as unknown as EventEnvelope;
    expect(recipientsFor(callout, ready)).toEqual([n('closing.agent')]);
    const mention = { seq: 4, ts: 0, type: 'mention', data: { to: n('agent'), from: n('maya') } } as unknown as EventEnvelope;
    expect(recipientsFor(mention, ready)).toEqual([]);
  });
});

describe('the job on a worker’s name (D74)', () => {
  const job = toAgentJob(jobByStem('eth-closes')!, P);

  it('round-trips through the settings record', () => {
    const text = formatJob(job);
    expect(text).toBe('job=closes; assets=ETH/USD; max=$5.00; allowance=$20.00; by=closing.agent.oddsdesk.eth');
    expect(parseJob(text)).toEqual(job);
    expect(job.text).toBe('ETH closes · max $5');
    expect(parseJob('family=bell; margin=5%; max pot=$10')).toBeNull();
    expect(parseJob(null)).toBeNull();
  });

  it('refuses questions outside it and stakes over its max', () => {
    expect(checkJob(job, ethClose, 5n * D)).toBeNull();
    expect(checkJob(job, btcClose, D)).toMatch(/outside it/);
    expect(checkJob(job, ethTouch, D)).toMatch(/touch question is outside it/);
    expect(checkJob(job, ethClose, 5n * D + 1n)).toMatch(/over its max of \$5/);
    const pair = toAgentJob(jobByStem('eth-vs-sol')!, P);
    expect(checkJob(pair, ethVsSol, D)).toBeNull();
    expect(checkJob(pair, { template: 'head-to-head', a: 'BTC/USD', b: 'ETH/USD' }, D)).toMatch(/outside it/);
  });

  it('names workers <job word>-<n> under their department, never reusing a number', () => {
    const job = jobByStem('eth-closes')!;
    expect(nextWorkerLabel(job, [])).toBe('eth-closes-1.closing.agent');
    expect(nextWorkerLabel(job, ['eth-closes-1', 'eth-closes-4', 'btc-closes-9'])).toBe('eth-closes-5.closing.agent');
    expect(jobOfLabel('eth-closes-5.closing.agent')).toBe(job);
    expect(jobOfLabel('eth-closes-5.targets.agent')).toBeNull();
    expect(new Set(JOBS.map(jobStem)).size).toBe(JOBS.length);
  });

  it('gives a house card its role, job and generation', () => {
    expect(houseIdentity(n('eth-closes-3.closing.agent'))).toMatchObject({ role: 'worker', generation: 3, job: { text: 'ETH closes · max $5' } });
    expect(houseIdentity(n('markets.agent'))).toEqual({ role: 'department' });
    expect(houseIdentity(n('maya'))).toBeUndefined();
  });
});

describe('a person’s agent challenging the house (D78)', () => {
  it('reads the cap its person wrote', () => {
    expect(parseChallengeCap('$5')).toBe(5n * D);
    expect(parseChallengeCap('2.5')).toBe(2_500_000n);
    expect(parseChallengeCap('five')).toBeNull();
    expect(parseChallengeCap(null)).toBeNull();
  });

  it('caps a person’s agent, leaves people alone, and keeps the house off itself', () => {
    const house = n('closing.agent');
    expect(challengeRefusal(n('agent.maya'), house, 3n * D, '$5')).toBeNull();
    expect(challengeRefusal(n('agent.maya'), house, 6n * D, '$5')).toMatch(/over the \$5 challenge-cap/);
    expect(challengeRefusal(n('agent.maya'), house, D, null)).toMatch(/no challenge-cap record/);
    expect(challengeRefusal(n('maya'), house, 50n * D, null)).toBeNull();
    expect(challengeRefusal(n('agent.maya'), n('leo'), 50n * D, null)).toBeNull();
    expect(challengeRefusal(n('eth-closes-1.closing.agent'), house, D, null)).toMatch(/never challenges the house/);
  });
});

describe('which jobs cover a question (get_odds says why there is no price)', () => {
  it('finds the job for a covered question, either way round for a pair, and none for an uncovered one', () => {
    expect(jobsCovering({ template: 'above-below', feed: 'ETH/USD', lineCents: 140000, side: 'above' } as never).map((j) => j.department)).toEqual(['closing']);
    expect(jobsCovering({ template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' } as never).map((j) => j.department)).toEqual(['versus']);
    expect(jobsCovering({ template: 'big-move', feed: 'SOL/USD', moveBps: 500 } as never)).toEqual([]);
  });
});
