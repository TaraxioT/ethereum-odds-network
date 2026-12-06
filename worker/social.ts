// The social layer and the agents' side of the network, in DATA=fixtures:
// profiles with their ENS records, follow, reactions, the house agent's fleet
// (with a dev-only tick that spawns or prunes one specialist), and "Bring
// your agent" (API token, a name, a wallet, funding). Every write appends
// events to the same log, so the board and the fleet react over the WebSocket.

import { FIXTURE_GENOMES, fixtureFitness, fixtureGenome, lastWordsFor } from '../core/fixtures-evolution';
import { BRAIN_POOL, brainLabel, type Birth, type Fitness, type Genome, type Mutation, type Obituary } from '../core/genome';
import type {
  AgentResponse,
  ClaimAgentRequest,
  ConnectResponse,
  FleetAgent,
  FleetResponse,
  FleetStatus,
  FollowResponse,
  FundAgentRequest,
  OwnAgent,
  ProfileResponse,
  ReactRequest,
  ReactResponse,
  TokenResponse,
} from '../core/api';
import { describeClaim, shortName } from '../core/describe';
import { buildFixtureMinds, fakeTx, fixtureAddress, fixtureEnsRecords, fixtureErc8004, fixtureHouse, fixtureName, fixtureRecordWriters, fixtureResolver, FIXTURE_PARENT, FLEET, SPAWN_FUNDING, SPAWN_QUEUE } from '../core/fixtures';
import { formatUsd, toBigUnits, toUnitsString, usd } from '../core/money';
import { A2A_CARD_URL, AGENT_TOOLS, MCP_URL } from '../core/network';
import { agentOf, type BroughtAgent } from '../core/social';
import type { Bet, Profile, ProfileRecord } from '../core/types';
import { body, openNow, requireUser, run, units } from './api';
import { ActionError, loadBook, mutate, type BookState, type Timed } from './book';
import { error, json } from './http';
import { sessionUser, testLoginEnabled } from './session';
import { liveProfile } from './live/api';

const HOUSE = fixtureName('agent');
/** A specialist is below the keep line with at least this many settled bets and a net under -$5. */
const BAR_BETS = 10;
const BAR_NET = usd(-5);
const SPAWNING_FOR = 12_000;
export const REACTIONS = ['🔥', '👀', '😬', '🎯'] as const;
/** The contract's cap on each bet, either side ($100). */
const PER_BET_CAP = usd(100);

export const FLEET_RULE =
  'A specialist is spawned when a template family has enough demand. One whose record falls below the bar is pruned, its name is not renewed, and the best one is copied with one setting changed.';
export const FLEET_BAR = `Keep line: at least ${BAR_BETS} settled bets and a net above ${formatUsd(BAR_NET)}.`;

function belowBar(rec: ProfileRecord): boolean {
  return rec.won + rec.lost >= BAR_BETS && toBigUnits(rec.net) < BAR_NET;
}

const labelOf = (name: string) => shortName(name);

function recordOf(state: BookState, name: string): ProfileRecord {
  return state.people[name]?.record ?? { bets: 0, won: 0, lost: 0, net: '0' };
}

function fleetStatus(state: BookState, name: string): FleetStatus | undefined {
  if (name === HOUSE) return 'active';
  const m = state.social.fleet.get(name);
  if (!m) return undefined;
  if (m.prunedAt !== undefined) return 'pruned';
  if (state.now - m.spawnedAt < SPAWNING_FOR) return 'spawning';
  return belowBar(recordOf(state, name)) ? 'probation' : 'active';
}

function fundingOf(name: string): number {
  return FLEET[labelOf(name) as keyof typeof FLEET]?.funding ?? SPAWN_FUNDING;
}

function settingsOf(state: BookState, name: string): string | undefined {
  if (name === HOUSE) return FLEET.house.settings;
  return state.social.fleet.get(name)?.settings;
}

// ---- profiles ----------------------------------------------------------------

/** A fixtures name's profile basics and its ENS records, as getProfile serves them (also read by the tree, D71). */
export function fixtureNameRecords(state: BookState, name: string) {
  const summary = state.people[name];
  if (!summary) return null;
  const base = state.fixtures.profiles.find((p) => p.name === name);
  const member = state.social.fleet.get(name);
  const brought = state.social.brought.get(name);
  const address = brought?.address ?? base?.address ?? fixtureAddress(name);
  const description = base?.description ?? (member ? `Specialist for ${member.topic}.` : brought ? `${labelOf(brought.owner)}'s agent, brought over MCP.` : undefined);
  // Children the agents' minds spawned (the fixture lineage) carry their parent and thesis on ENS.
  const node = buildFixtureMinds(state.now).lineage.find((l) => l.name === name && l.parent);
  const parent = member?.parent ?? node?.parent ?? null;
  const settings = settingsOf(state, name);
  const records = fixtureEnsRecords(
    {
      name,
      kind: summary.kind,
      address,
      record: summary.record,
      ...(description ? { description } : {}),
      ...(parent ? { parent } : {}),
      ...(settings ? { settings } : {}),
      ...(brought ? { owner: brought.owner } : {}),
      ...(node?.thesis ? { thesis: node.thesis } : {}),
    },
    state.now,
  );
  return { summary, base, member, brought, address, description, parent, records };
}

/** GET /api/profiles/:name */
export function getProfile(request: Request, env: Env, name: string): Promise<Response> {
  if (env.DATA === 'live') return liveProfile(env, name);
  return run(env, async () => {
    const state = await loadBook(env);
    const found = fixtureNameRecords(state, name);
    if (!found) return error(404, `no profile ${name}`);
    const { summary, base, member, brought, address, description, parent, records } = found;
    const inFleet = name === HOUSE || member !== undefined;
    const followers = [...(state.social.followers.get(name) ?? [])];
    const following = [...(state.social.following.get(name) ?? [])];
    const viewer = sessionUser(request, env);
    const profile: Profile = {
      name,
      kind: summary.kind,
      address,
      record: summary.record,
      followers: followers.length,
      following: following.length,
      ...(description ? { description } : {}),
      ...(base?.endpoints ? { endpoints: base.endpoints } : {}),
      ...(base?.accounts ? { accounts: base.accounts } : {}),
    };
    const offers = [...state.book.offers.values()].filter((o) => o.offerer.ensName === name && openNow(o, state.now)).sort((a, b) => a.deadline - b.deadline);
    const order = (b: Bet) => (b.status === 'live' ? b.deadline : Number.MAX_SAFE_INTEGER - b.deadline);
    const bets = [...state.book.bets.values()].filter((b) => b.offer.offerer.ensName === name || b.taker.ensName === name).sort((a, b) => order(a) - order(b));
    const status = fleetStatus(state, name);
    const erc8004 = fixtureErc8004(name, records);
    const body: ProfileResponse = {
      now: state.now,
      profile,
      records,
      offers,
      bets,
      followers,
      following,
      viewerFollows: viewer ? followers.includes(viewer.ensName) : false,
      settlements: summary.record.won + summary.record.lost,
      ...(inFleet ? { lineage: { parent, children: [...state.social.fleet.values()].filter((m) => m.parent === name).map((m) => m.name) } } : {}),
      ...(status ? { fleetStatus: status } : {}),
      ...(brought ? { owner: brought.owner } : {}),
      ...(summary.kind === 'agent' ? { resolver: fixtureResolver(name) } : {}),
      people: state.people,
      writers: fixtureRecordWriters(name, summary.kind, records),
      ...(erc8004 ? { erc8004 } : {}),
    };
    return json(body);
  });
}

/** POST /api/profiles/:name/follow and /unfollow */
export function setFollow(request: Request, env: Env, name: string, follow: boolean): Promise<Response> {
  return run(env, async () => {
    const user = requireUser(request, env);
    const res = await mutate(env, (state) => {
      if (!state.people[name]) throw new ActionError(404, `no profile ${name}`);
      if (name === user.ensName) throw new ActionError(409, "you can't follow yourself");
      const already = state.social.following.get(user.ensName)?.has(name) ?? false;
      const events: Timed[] = already === follow ? [] : [{ type: follow ? 'follow' : 'unfollow', data: { from: user.ensName, to: name } }];
      const before = state.social.followers.get(name)?.size ?? 0;
      const after = before + (already === follow ? 0 : follow ? 1 : -1);
      return { events, result: (): FollowResponse => ({ ok: true, following: follow, followers: after }) };
    });
    return json(res);
  });
}

// ---- reactions ---------------------------------------------------------------

/** POST /api/bets/:id/react */
export function react(request: Request, env: Env, id: string): Promise<Response> {
  return run(env, async () => {
    const user = requireUser(request, env);
    const req = await body<ReactRequest>(request);
    if (!(REACTIONS as readonly string[]).includes(req.emoji)) throw new ActionError(400, `react with one of ${REACTIONS.join(' ')}`);
    const res = await mutate(env, (state) => {
      if (!state.book.bets.has(id)) throw new ActionError(404, `no bet ${id}`);
      const mine = (emoji: string) => state.social.reactedBy.get(id)?.get(emoji)?.has(user.ensName) ?? false;
      if (mine(req.emoji)) throw new ActionError(409, `you already reacted ${req.emoji}`);
      const myReactions = REACTIONS.filter((e) => mine(e) || e === req.emoji);
      return {
        events: [{ type: 'reaction', data: { betId: id, from: user.ensName, emoji: req.emoji } }],
        result: (book): ReactResponse => ({ ok: true, reactions: book.reactions.get(id) ?? {}, myReactions }),
      };
    });
    return json(res, { status: 201 });
  });
}

// ---- the fleet -----------------------------------------------------------------

function fleetAgent(state: BookState, name: string, lives = fixtureLives(state)): FleetAgent {
  const m = state.social.fleet.get(name);
  const rec = recordOf(state, name);
  const status = fleetStatus(state, name) ?? 'active';
  const settings = settingsOf(state, name);
  const bankroll = status === 'pruned' ? 0n : usd(fundingOf(name)) + toBigUnits(rec.net);
  const house = fixtureHouse(name);
  return {
    name,
    parent: m?.parent ?? null,
    topic: name === HOUSE ? FLEET.house.topic : (m?.topic ?? ''),
    ...(settings ? { settings } : {}),
    status,
    record: rec,
    bankroll: toUnitsString(bankroll > 0n ? bankroll : 0n),
    openQuotes: [...state.book.offers.values()].filter((o) => o.offerer.ensName === name && openNow(o, state.now)).length,
    ...(m ? { spawnedAt: m.spawnedAt } : {}),
    ...(m?.prunedAt !== undefined ? { prunedAt: m.prunedAt } : {}),
    ...(m?.pruneReason ? { reason: m.pruneReason } : m?.spawnReason ? { reason: m.spawnReason } : {}),
    // A pruned specialist's name is not renewed: it still resolves until its one-day lease ends.
    ...(name === HOUSE ? {} : fleetLease(m?.prunedAt ?? null, m?.spawnedAt ?? state.now, state.now)),
    ...fixtureTraits(name, m?.parent ?? null, rec.net, lives.get(name)),
    ...(house ? { house } : {}),
  };
}

/** D67 on fixtures: each agent's birth and obituary, from the log (`agent.spawned.birth`, `agent.pruned.obituary`). */
export function fixtureLives(state: BookState): Map<string, { birth?: Birth; obituary?: Obituary }> {
  const out = new Map<string, { birth?: Birth; obituary?: Obituary }>();
  for (const e of state.events) {
    if (e.type === 'agent.spawned' && e.data.birth) out.set(e.data.agent, { ...out.get(e.data.agent), birth: e.data.birth });
    if (e.type === 'agent.pruned' && e.data.obituary) out.set(e.data.agent, { ...out.get(e.data.agent), obituary: e.data.obituary });
  }
  return out;
}

/** A newborn's fitness: nothing captured, nothing spent yet. */
const blankFitness = (net: string): Fitness => ({ edgeCaptured: '0', thinkingSpent: '0', score: '0', net, taken: 0, wakes: 0 });

/**
 * D67 on fixtures: genome, generation, fitness, birth and obituary. A regrown agent's genome and generation come
 * from its birth; a pruned one's from its obituary; otherwise from core/fixtures-evolution.ts (first label).
 */
function fixtureTraits(
  name: string,
  parent: string | null,
  net: string,
  life: { birth?: Birth; obituary?: Obituary } = {},
): Pick<FleetAgent, 'genome' | 'generation' | 'fitness' | 'birth' | 'obituary' | 'address' | 'resolver'> {
  const label = name.split('.')[0]!;
  const genome = life.birth?.genome ?? life.obituary?.genome ?? fixtureGenome(label, parent ? parent.split('.')[0] : null);
  const generation = life.birth?.generation ?? life.obituary?.generation ?? (FIXTURE_GENOMES[label] ? 0 : 1);
  const fitness = life.obituary?.fitness ?? fixtureFitness(label, net) ?? (life.birth ? blankFitness(net) : undefined);
  return {
    ...(genome ? { genome, generation } : {}),
    ...(fitness ? { fitness } : {}),
    ...(life.birth ? { birth: life.birth } : {}),
    ...(life.obituary ? { obituary: life.obituary } : {}),
    address: fixtureAddress(name),
    resolver: fixtureResolver(name),
  };
}

/** Fixtures: specialists hold one-day leases, renewed while they earn; a pruned one is left to expire. */
function fleetLease(prunedAt: number | null, spawnedAt: number, now: number): Pick<FleetAgent, 'nameState' | 'leaseEndsAt'> {
  const DAY = 24 * 60 * 60_000;
  if (prunedAt === null) return { nameState: 'live', leaseEndsAt: now + DAY - ((now - spawnedAt) % DAY) };
  const endsAt = prunedAt + DAY - ((prunedAt - spawnedAt) % DAY);
  return { nameState: endsAt > now ? 'left to expire' : 'lapsed', leaseEndsAt: endsAt };
}

/** The house agent, then each specialist after its parent (depth first, in spawn order). */
function fleetOrder(state: BookState): string[] {
  const out: string[] = [];
  const visit = (name: string) => {
    out.push(name);
    for (const m of state.social.fleet.values()) if (m.parent === name && !out.includes(m.name)) visit(m.name);
  };
  visit(HOUSE);
  return out;
}

/** The fleet in DATA=fixtures, parent before child (GET /api/fleet, the tree, the obituaries). */
export function fixtureFleet(state: BookState): FleetAgent[] {
  const lives = fixtureLives(state);
  return fleetOrder(state).map((n) => fleetAgent(state, n, lives));
}

/** GET /api/fleet */
export function getFleet(env: Env): Promise<Response> {
  return run(env, async () => {
    const state = await loadBook(env);
    const body: FleetResponse = {
      now: state.now,
      latestSeq: state.book.latestSeq,
      agents: fixtureFleet(state),
      bar: FLEET_BAR,
      rule: FLEET_RULE,
    };
    return json(body);
  });
}

/** "+$0.26", "-$0.51": a score or net with its sign. */
const signed = (units: bigint): string => (units > 0n ? `+${formatUsd(units)}` : formatUsd(units));

/** The best thing a fixture agent did: its biggest winning pot, in money words. */
function bestMomentOf(state: BookState, name: string): string | undefined {
  let best: { pot: bigint; claim: string } | null = null;
  for (const b of state.book.bets.values()) {
    if (b.status !== 'settled' || !b.outcome) continue;
    const side = b.offer.offerer.ensName === name ? 'offerer' : b.taker.ensName === name ? 'taker' : null;
    if (!side || b.outcome !== side) continue;
    const pot = toBigUnits(b.offer.offererStake) + toBigUnits(b.offer.takerStake);
    if (!best || pot > best.pot) best = { pot, claim: describeClaim(b.offer.params) };
  }
  return best ? `won the ${formatUsd(best.pot)} pot on "${best.claim}"` : undefined;
}

/** The obituary the fixture review writes when it prunes `name` (D67). */
export function fixtureObituary(state: BookState, name: string, cause: string, liveCount: number): Obituary {
  const m = state.social.fleet.get(name);
  const rec = recordOf(state, name);
  const life = fixtureLives(state).get(name) ?? {};
  const traits = fixtureTraits(name, m?.parent ?? null, rec.net, life);
  const genome: Genome = traits.genome ?? FIXTURE_GENOMES.agent!;
  const fitness = traits.fitness ?? blankFitness(rec.net);
  const best = bestMomentOf(state, name);
  return {
    agent: name,
    parent: m?.parent ?? null,
    generation: traits.generation ?? 1,
    genome,
    bornAt: m?.spawnedAt ?? state.now,
    diedAt: state.now,
    fitness,
    record: { won: rec.won, lost: rec.lost },
    cause: `${cause} Edge ${formatUsd(fitness.edgeCaptured)} minus thinking ${formatUsd(fitness.thinkingSpent)} = ${signed(toBigUnits(fitness.score))}, one of ${liveCount} at the review.`,
    lastWords: lastWordsFor(labelOf(name), genome),
    ...(best ? { bestMoment: best } : {}),
    txHash: fakeTx(`prune:${name}`),
  };
}

/**
 * One trait changed per generation (D67), alternating by how many agents this review has regrown since the
 * fixtures were seeded: first the edge (two cents sharper for a winner, two looser for a loser, kept to 3-12),
 * then the model (the next brain in BRAIN_POOL).
 */
export function fixtureMutation(parent: Genome, nth: number, winning: boolean): { genome: Genome; mutation: Mutation } {
  if (nth % 2 === 0) {
    const to = Math.min(12, Math.max(3, parent.edgeCents + (winning ? -2 : 2)));
    return { genome: { ...parent, edgeCents: to }, mutation: { trait: 'edgeCents', from: `${parent.edgeCents}¢`, to: `${to}¢` } };
  }
  const at = BRAIN_POOL.findIndex((b) => b.model === parent.model && b.effort === parent.effort);
  const next = BRAIN_POOL[(at + 1) % BRAIN_POOL.length]!;
  return { genome: { ...parent, model: next.model, effort: next.effort }, mutation: { trait: 'model', from: brainLabel(parent), to: brainLabel(next) } };
}

/**
 * One deterministic step of the house agent's review, in a cycle of three:
 * spawn a specialist for the family with demand and none, prune the worst one
 * below the keep line (with its obituary), then copy the best one with one
 * trait changed (with its birth: genome, generation, the mutation, who it replaces).
 */
export function fleetTick(state: BookState): { events: Timed[]; action: 'spawned' | 'pruned'; agent: string; reason: string } {
  const { social, book, now } = state;
  const sinceSeed = state.events.filter((e) => (e.type === 'agent.spawned' || e.type === 'agent.pruned') && e.ts > state.anchor);
  const step = sinceSeed.length % 3;
  const live = [...social.fleet.values()].filter((m) => m.prunedAt === undefined);
  const spawn = (agent: string, parent: string, topic: string, settings: string, reason: string, birth?: Birth) => ({
    events: [
      { type: 'agent.spawned', data: { agent, parent, topic, settings, reason, ...(birth ? { birth } : {}) } },
      { type: 'agent.action', data: { agent: HOUSE, action: `spawned ${agent}`, reason } },
      { type: 'follow', data: { from: HOUSE, to: agent } },
    ] as Timed[],
    action: 'spawned' as const,
    agent,
    reason,
  });
  const used = (label: string) => state.people[fixtureName(label)] !== undefined || social.fleet.has(fixtureName(label));

  if (step === 1) {
    const worst = live
      .filter((m) => belowBar(recordOf(state, m.name)))
      .sort((a, b) => (toBigUnits(recordOf(state, a.name).net) < toBigUnits(recordOf(state, b.name).net) ? -1 : 1))[0];
    if (worst) {
      const rec = recordOf(state, worst.name);
      const reason = `Net ${formatUsd(rec.net)} over ${rec.won + rec.lost} bets; below the keep line. Name not renewed; ${formatUsd(usd(fundingOf(worst.name)) + toBigUnits(rec.net) > 0n ? usd(fundingOf(worst.name)) + toBigUnits(rec.net) : 0n)} back to the treasury.`;
      const obituary = fixtureObituary(state, worst.name, `Net ${formatUsd(rec.net)} over ${rec.won + rec.lost} settled bets, below the keep line.`, live.length + 1);
      const cancels: Timed[] = [...book.offers.values()]
        .filter((o) => o.offerer.ensName === worst.name && openNow(o, now))
        .map((o) => ({ type: 'offer.cancelled', data: { offerId: o.id, by: HOUSE } }));
      return {
        events: [
          { type: 'agent.pruned', data: { agent: worst.name, reason, obituary } },
          { type: 'agent.action', data: { agent: HOUSE, action: `pruned ${worst.name}`, reason } },
          ...cancels,
        ],
        action: 'pruned',
        agent: worst.name,
        reason,
      };
    }
  }

  if (step === 0) {
    const family = SPAWN_QUEUE.find((f) => !used(f.label));
    if (family) {
      const demand = [...book.offers.values()].filter((o) => family.templates.includes(o.template)).length;
      return spawn(fixtureName(family.label), HOUSE, family.topic, family.settings, `Demand for ${family.topic.split(':')[0]}: ${demand} ${family.templates[0]} offers on the book and no specialist.`);
    }
  }

  // Copy the best specialist with one trait changed (D67): the edge (its margin, one point) or its model.
  const best = live
    .filter((m) => !belowBar(recordOf(state, m.name)))
    .sort((a, b) => (toBigUnits(recordOf(state, b.name).net) > toBigUnits(recordOf(state, a.name).net) ? 1 : -1))[0];
  const parent = best ?? { name: HOUSE, topic: FLEET.house.topic, settings: FLEET.house.settings };
  const base = labelOf(parent.name).replace(/-\d+$/, '');
  let n = 2;
  while (used(`${base}-${n}`)) n++;
  const rec = recordOf(state, parent.name);
  const lives = fixtureLives(state);
  const parentTraits = fixtureTraits(parent.name, social.fleet.get(parent.name)?.parent ?? null, rec.net, lives.get(parent.name));
  const parentGenome = parentTraits.genome ?? FIXTURE_GENOMES.agent!;
  const nth = sinceSeed.filter((e) => e.type === 'agent.spawned' && e.data.birth).length;
  const { genome, mutation } = fixtureMutation(parentGenome, nth, toBigUnits(rec.net) >= 0n);
  const settings = parent.settings ?? '';
  const margin = Number(/margin=(\d+)%/.exec(settings)?.[1] ?? 4);
  const nextMargin = margin > 1 ? margin - 1 : margin + 1;
  const edge = mutation.trait === 'edgeCents';
  const changed = !edge ? settings : settings.includes('margin=') ? settings.replace(/margin=\d+%/, `margin=${nextMargin}%`) : `${settings}; margin=${nextMargin}%`;
  // The most recent prune nobody has replaced yet: this birth takes its place.
  const replaced = new Set([...lives.values()].map((l) => l.birth?.replaces).filter(Boolean));
  const replaces = [...social.fleet.values()]
    .filter((m) => m.prunedAt !== undefined && !replaced.has(m.name) && !lives.get(m.name)?.obituary?.successor)
    .sort((a, b) => b.prunedAt! - a.prunedAt!)[0]?.name;
  const birth: Birth = {
    generation: (parentTraits.generation ?? 0) + 1,
    genome,
    inheritedFrom: parent.name,
    mutation,
    ...(replaces ? { replaces } : {}),
  };
  return spawn(
    fixtureName(`${base}-${n}`),
    parent.name,
    parent.topic,
    changed,
    edge
      ? `Copy of ${labelOf(parent.name)}, the best record (net ${formatUsd(rec.net)}), with margin ${nextMargin}% instead of ${margin}%.`
      : `Copy of ${labelOf(parent.name)}, the best record (net ${formatUsd(rec.net)}), with one trait changed: model ${mutation.from} → ${mutation.to}.`,
    birth,
  );
}

/** POST /dev/fleet/tick: spawn or prune one specialist now (automation only). */
export async function devFleetTick(env: Env): Promise<Response> {
  if (!testLoginEnabled(env)) return error(404, 'not found');
  return run(env, async () => {
    const res = await mutate(env, (state) => {
      const t = fleetTick(state);
      return { events: t.events, result: () => ({ ok: true as const, action: t.action, agent: t.agent, reason: t.reason }) };
    });
    return json(res, { status: 201 });
  });
}

// ---- bring your agent ----------------------------------------------------------

function ownAgent(a: BroughtAgent): OwnAgent {
  return { name: a.name, address: a.address, balance: a.balance };
}

const LABEL = /^[a-z0-9](?:[a-z0-9.-]{1,40}[a-z0-9])$/;
const RESERVED = new Set(['house', 'agent', 'momentum', 'admin', 'network', 'odds', ...SPAWN_QUEUE.map((f) => f.label)]);

function labelFree(state: BookState, label: string): boolean {
  return !RESERVED.has(label) && !state.people[fixtureName(label)] && !state.social.fleet.has(fixtureName(label));
}

/** Fixtures: is this agent label free (GET /api/agents/check)? */
export async function fixtureAgentLabelFree(env: Env, label: string): Promise<boolean> {
  return LABEL.test(label) && labelFree(await loadBook(env), label);
}

/** GET /api/agents/connect */
export function getConnect(request: Request, env: Env): Promise<Response> {
  return run(env, async () => {
    const state = await loadBook(env);
    const user = sessionUser(request, env);
    const mine = user ? agentOf(state.social, user.ensName) : null;
    // D62: a person's one agent is agent.<person>.<parent>; there is no label to pick.
    const me = user ? labelOf(user.ensName) : null;
    const body: ConnectResponse = {
      ...(me ? { agentParent: fixtureName(me), agentName: fixtureName(`agent.${me}`) } : {}),
      mcpUrl: MCP_URL,
      a2aUrl: A2A_CARD_URL,
      parent: FIXTURE_PARENT,
      tools: [...AGENT_TOOLS],
      perBetCap: toUnitsString(PER_BET_CAP),
      agent: mine ? ownAgent(mine) : null,
      suggestions: [],
    };
    return json(body);
  });
}

/** POST /api/tokens: an API token for the signed-in person's agent, shown once. */
export function issueToken(request: Request, env: Env): Promise<Response> {
  return run(env, async () => {
    requireUser(request, env);
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    // Fixtures: a stand-in token. It is not stored and opens nothing.
    const body: TokenResponse = { ok: true, token: `eon_test_${hex}`, mcpUrl: MCP_URL, createdAt: Date.now() };
    return json(body, { status: 201, headers: { 'cache-control': 'no-store' } });
  });
}

/** POST /api/agents: claim agent.<person>.<parent> for the signed-in person's agent (D62; any label sent is ignored). */
export function claimAgent(request: Request, env: Env): Promise<Response> {
  return run(env, async () => {
    const user = requireUser(request, env);
    await body<ClaimAgentRequest>(request).catch(() => ({}));
    const label = `agent.${labelOf(user.ensName)}`;
    const res = await mutate(env, (state) => {
      const mine = agentOf(state.social, user.ensName);
      if (mine) throw new ActionError(409, `you already have ${mine.name}`);
      if (!labelFree(state, label)) throw new ActionError(409, `${fixtureName(label)} is taken`);
      const name = fixtureName(label);
      // Live: derived from the network's seed at the next index and held by the Worker.
      const address = fixtureAddress(`agent-wallet:${name}`);
      return {
        events: [
          { type: 'agent.joined', data: { agent: name, owner: user.ensName, address } },
          { type: 'follow', data: { from: user.ensName, to: name } },
        ],
        result: (): AgentResponse => ({ ok: true, agent: { name, address, balance: '0' } }),
      };
    });
    return json(res, { status: 201 });
  });
}

/** POST /api/agents/:name/fund: move money from the owner to their agent's wallet. */
export function fundAgent(request: Request, env: Env, name: string): Promise<Response> {
  return run(env, async () => {
    const user = requireUser(request, env);
    const req = await body<FundAgentRequest>(request);
    const amount = units(req.amount, 'amount');
    if (amount < usd(1) || amount > usd(100)) throw new ActionError(400, `fund ${formatUsd(usd(1))} to ${formatUsd(usd(100))} at a time`);
    const res = await mutate(env, (state) => {
      const a = state.social.brought.get(name);
      if (!a) throw new ActionError(404, `no agent ${name}`);
      if (a.owner !== user.ensName) throw new ActionError(403, `only ${a.owner} can fund ${name}`);
      const balance = toUnitsString(toBigUnits(a.balance) + amount);
      return {
        events: [{ type: 'agent.funded', data: { agent: name, from: user.ensName, amount: toUnitsString(amount) } }],
        result: (): AgentResponse => ({ ok: true, agent: { name, address: a.address, balance } }),
      };
    });
    return json(res, { status: 201 });
  });
}
