// D67 admin: every /admin/evolution and /admin/minds route is 401 without the bearer token. On fixtures the reads
// answer and the writes are refused (409, live only). D68: who watches a take.

import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { AdminMindsResponse, EvolutionState } from '../core/api';

const BASE = 'http://example.com';
const AUTH = { authorization: 'Bearer test-admin-token' };

const ROUTES: Array<[string, string]> = [
  ['GET', '/admin/evolution'],
  ['POST', '/admin/evolution'],
  ['POST', '/admin/evolution/review'],
  ['POST', '/admin/evolution/seed'],
  ['GET', '/admin/minds'],
  ['POST', '/admin/minds/pause-all'],
  ['POST', '/admin/minds/resume-all'],
  ['POST', '/admin/minds/versus.agent/pause'],
  ['POST', '/admin/minds/versus.agent/resume'],
  ['POST', '/admin/minds/versus.agent/brain'],
  ['POST', '/admin/minds/versus.agent/prune'],
];

describe('admin for minds and evolution', () => {
  it('is 401 without the admin token, and with a wrong one', async () => {
    for (const [method, path] of ROUTES) {
      const none = await exports.default.fetch(`${BASE}${path}`, { method });
      expect(none.status, `${method} ${path}`).toBe(401);
      const wrong = await exports.default.fetch(`${BASE}${path}`, { method, headers: { authorization: 'Bearer nope' } });
      expect(wrong.status, `${method} ${path}`).toBe(401);
    }
  });

  it('reads the evolution settings and the minds on fixtures', async () => {
    const evo = await exports.default.fetch(`${BASE}/admin/evolution`, { headers: AUTH });
    expect(evo.status).toBe(200);
    const s = (await evo.json()) as EvolutionState;
    expect(s).toMatchObject({ on: false, fleetSize: 9 });
    expect(s.intervalMin).toBeGreaterThan(0);
    const minds = await exports.default.fetch(`${BASE}/admin/minds`, { headers: AUTH });
    expect(minds.status).toBe(200);
    const body = (await minds.json()) as AdminMindsResponse;
    expect(body.minds.length).toBeGreaterThan(0);
    expect(body.minds[0]).toMatchObject({ name: expect.stringMatching(/\.eth$/), paused: false, spentToday: expect.any(String) });
  });

  it('refuses writes on fixtures', async () => {
    const res = await exports.default.fetch(`${BASE}/admin/minds/versus.agent/brain`, { method: 'POST', headers: { ...AUTH, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'glm-5.3', effort: 'low' }) });
    expect(res.status).toBe(409);
  });
});

import { env } from 'cloudflare:workers';
describe('pause-all is remembered', () => {
  it('a mind hired while every mind is paused starts paused', async () => {
    const agents = env.AGENTS.getByName('pause-test');
    await agents.setMindsPaused(true);
    expect(await agents.mindsPaused()).toBe(true);
    const mind = env.MINDS.getByName('eth-test-1.closing.agent.pause-test.eth');
    await mind.start({ label: 'eth-test-1.closing.agent', parent: null, family: 'bell', seed: null, paused: await agents.mindsPaused() });
    expect((await mind.adminView()).paused).toBe(true);
    await agents.setMindsPaused(false);
    expect(await agents.mindsPaused()).toBe(false);
  });
});
