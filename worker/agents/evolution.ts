// D67 and D75, the rules: models as inherited traits; the Darwin score = the money a worker made from people in
// its window (thinking is not counted, D75); a review prunes the lowest-scoring worker and at once regrows a mutant
// of the best on the same job, so no job is ever empty. Only workers are ranked or pruned: the desk and its
// departments are permanent (D74). Pure (no chain, no storage); the Agents Durable Object carries a plan out
// (worker/durable/agents.ts). Tested in test/evolution.test.ts.

import { BRAIN_POOL, type Brain, type Effort, type Fitness, type Genome, type ModelId, type Mutation } from '../../core/genome';
import { formatUsd } from '../../core/money';
import { leafOf } from '../names/tree';
import { PERSONAS } from '../mind/personas';
import type { AgentSettings, Family } from './records';
import { JOBS, roleOfLabel } from './jobs';

// ---- settings -------------------------------------------------------------------------------------

export interface EvolutionSettings {
  on: boolean;
  intervalMin: number;
  minAgeMin: number;
  fleetSize: number;
}

/** Minutes between reviews on mainnet (D92): every 2 hours. */
export const MAINNET_REVIEW_MIN = 120;

/**
 * 15-minute reviews at the demo pace, 2-hour reviews on mainnet (D92), 60 otherwise; nobody younger than 20 minutes
 * (demo) or 2 hours is pruned; one worker per job (D74).
 */
export function defaultEvolution(demo: boolean, mainnet = false): EvolutionSettings {
  return { on: false, intervalMin: demo ? 15 : mainnet ? MAINNET_REVIEW_MIN : 60, minAgeMin: demo ? 20 : 120, fleetSize: JOBS.length };
}

/** Validate an admin patch; returns the merged settings or the first problem in words. */
export function patchEvolution(cur: EvolutionSettings, p: Record<string, unknown>): EvolutionSettings | { error: string } {
  const out = { ...cur };
  if (p.on !== undefined) {
    if (typeof p.on !== 'boolean') return { error: 'on must be true or false' };
    out.on = p.on;
  }
  const int = (k: 'intervalMin' | 'minAgeMin' | 'fleetSize', lo: number, hi: number): string | null => {
    if (p[k] === undefined) return null;
    const v = p[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) return `${k} must be a whole number from ${lo} to ${hi}`;
    out[k] = v;
    return null;
  };
  const bad = int('intervalMin', 2, 1440) ?? int('minAgeMin', 0, 1440) ?? int('fleetSize', 1, 12);
  return bad ? { error: bad } : out;
}

// ---- genomes --------------------------------------------------------------------------------------

/** The brains the live fleet is seeded with (plan 08): every other live agent gets GLM-5.3-Flash at low effort. */
export const SEED_BRAINS: Record<string, Brain> = {
  agent: { model: 'claude-sonnet-5-5', effort: 'medium' },
  'versus.agent': { model: 'glm-5.3', effort: 'low' },
  'targets.agent': { model: 'claude-sonnet-5-5', effort: 'medium' },
  'closing.agent': { model: 'claude-haiku-5-5', effort: 'medium' },
  'long-shots.agent': { model: 'glm-5.3-flash', effort: 'low' },
};
export const CHILD_SEED_BRAIN: Brain = { model: 'glm-5.3-flash', effort: 'low' };

/** Edge targets and sleep habits of the starting five (the same numbers the fixtures show). */
const SEED_TRAITS: Record<string, { edgeCents: number; sleep: Genome['sleep'] }> = {
  agent: { edgeCents: 6, sleep: 'steady' },
  'versus.agent': { edgeCents: 7, sleep: 'steady' },
  'targets.agent': { edgeCents: 5, sleep: 'eager' },
  'long-shots.agent': { edgeCents: 9, sleep: 'patient' },
  'closing.agent': { edgeCents: 4, sleep: 'steady' },
};

const clampEdge = (n: number) => Math.max(3, Math.min(12, Math.round(n)));

/**
 * The genome an agent is seeded with (or that one with no stored genome is read as): its brain from SEED_BRAINS
 * (children: GLM-5.3-Flash), edge and sleep from its starting traits (else its parent's, else its margin), focus
 * from its settings, thesis from its persona or the seed its parent wrote.
 */
export function seedGenome(label: string, settings: AgentSettings, seed: { thesis: string; changeMyMind: string } | null, parent?: Genome | null): Genome {
  const persona = PERSONAS[label];
  const traits = SEED_TRAITS[label];
  const brain = SEED_BRAINS[label] ?? CHILD_SEED_BRAIN;
  return {
    ...brain,
    edgeCents: traits?.edgeCents ?? parent?.edgeCents ?? clampEdge(settings.margin * 100),
    focus: settings.family,
    thesis: persona?.thesis.text ?? seed?.thesis ?? parent?.thesis ?? 'Price a little under fair and let takers pay for the exciting side.',
    changeMyMind: persona?.thesis.changeMyMind ?? seed?.changeMyMind ?? parent?.changeMyMind ?? 'If my offers lose money over 10 settled bets.',
    sleep: traits?.sleep ?? parent?.sleep ?? 'steady',
  };
}

/** The model line written in agent-context and the agent-model record: "glm-5.3 · low". */
export const modelValue = (b: Brain): string => `${b.model} · ${b.effort}`;

/**
 * agent-context with its model line replaced (or added): "...\nmodel: glm-5.3 · low". With an edge (D66), the old
 * "margin=4%" setting is replaced by the edge it really quotes, "edge=5 cents per dollar of pot".
 */
export function withModelLine(text: string, b: Brain & { edgeCents?: number }): string {
  let body = text
    .split('\n')
    .filter((l) => !/^model: /.test(l.trim()))
    .join('\n')
    .trim();
  if (b.edgeCents !== undefined) body = body.replace(/margin=\d+(\.\d+)?%|edge=\d+ cents per dollar of pot/g, `edge=${b.edgeCents} cents per dollar of pot`);
  return `${body}\nmodel: ${modelValue(b)}`;
}

/** What the agents object remembers it last wrote into agent-context (model and edge), so a change rewrites it. */
export const contextStamp = (g: Brain & { edgeCents: number }): string => `${modelValue(g)} | edge ${g.edgeCents}`;

/** Effort levels each provider takes: Claude low/medium/high/max, GLM low/high/max. */
export function brainError(model: unknown, effort: unknown): string | null {
  const models: readonly string[] = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'glm-5.3', 'glm-5.3-flash'];
  if (typeof model !== 'string' || !models.includes(model)) return `model must be one of ${models.join(', ')}`;
  const ok: readonly string[] = model.startsWith('glm') ? ['low', 'high', 'max'] : ['low', 'medium', 'high', 'max'];
  if (typeof effort !== 'string' || !ok.includes(effort)) return `effort for ${model} must be one of ${ok.join(', ')}`;
  return null;
}

/** How long an agent sleeps when nothing is due and it didn't choose: its sleep habit, in ms. */
export function habitMs(sleep: Genome['sleep'], demo: boolean): number {
  const min = { eager: 2, steady: 4, patient: 8 }[sleep];
  return (demo ? min : min * 5) * 60_000;
}

export const SLEEP_WORDS: Record<Genome['sleep'], string> = { eager: '1 to 2 minutes', steady: '2 to 5 minutes', patient: '5 to 10 minutes' };

// ---- fitness ----------------------------------------------------------------------------------------

/** "Nobody took its last N offers" is a stated cause of death from this many in a row (D75). */
export const UNTAKEN_CAUSE = 3;

/**
 * A worker's fitness for the tile and the obituary. `score` is D75's: net on bets with people in its window.
 * Edge captured and thinking are kept for display only.
 */
export function fitnessOf(f: { fromPeople: bigint; untaken: number; edge: bigint; thinking: bigint; net: bigint; taken: number; wakes: number }): Fitness {
  return {
    edgeCaptured: f.edge.toString(),
    thinkingSpent: f.thinking.toString(),
    score: f.fromPeople.toString(),
    net: f.net.toString(),
    taken: f.taken,
    wakes: f.wakes,
    fromPeople: f.fromPeople.toString(),
    untaken: f.untaken,
  };
}

/** "+$0.40" / "−$0.51" (a real minus sign). */
export function signedMoney(units: bigint): string {
  return units < 0n ? `−${formatUsd(-units)}` : formatUsd(units);
}

// ---- the review ---------------------------------------------------------------------------------------

export interface EvoMember {
  label: string;
  /** active: trading; spawning: its name is still being issued; pruned: gone. */
  status: 'active' | 'spawning' | 'pruned';
  /** Start of its window: its birth. */
  bornAt: number;
  /** D75: net on its bets with people (not house agents) settled in its window, USDC base units. */
  fromPeople: bigint;
  /** Offers it posted in its window that closed with nobody taking them. */
  untaken: number;
  /** How many of its most recent closed offers in a row nobody took. */
  untakenStreak: number;
  genome: Genome;
  generation: number;
  /** Its job's stem ("eth-closes"); null for anyone who is not a worker. */
  job: string | null;
}

export interface EvoPlan {
  /** The worker pruned at this review. */
  prune?: { label: string; rank: number; of: number };
  /** The worker to grow: a mutant of `from` on `job` (in place of the pruned one, or for an empty job). */
  grow?: { from: string | null; job: string };
  /** Who scored what, and why nothing changed if nothing did. */
  reason: string;
  /** Live workers, lowest first: net from people, then (at equal net) more untaken offers lower. */
  ranking: Array<{ label: string; fromPeople: bigint; untaken: number; eligible: boolean; why?: string }>;
}

/** Lower first: less net from people; at equal net, more offers nobody took. */
export const rankOrder = (a: Pick<EvoMember, 'fromPeople' | 'untaken'>, b: Pick<EvoMember, 'fromPeople' | 'untaken'>): number =>
  a.fromPeople < b.fromPeople ? -1 : a.fromPeople > b.fromPeople ? 1 : b.untaken - a.untaken;

/**
 * One review (D75): rank the live workers by net from people in their window (ties: more untaken offers ranks
 * lower). With two or more ranked, prune the lowest that is old enough and regrow a mutant of the best worker on
 * the same job (the best other worker on that job, else the best overall). With nobody to prune, staff the first
 * job that has no live worker, while the workers number under `fleetSize`. The desk and its departments are never
 * ranked or pruned (D74).
 */
export function planEvolution(members: EvoMember[], s: EvolutionSettings, now: number, jobs: readonly string[] = []): EvoPlan {
  const workers = members.filter((m) => m.job !== null && roleOfLabel(m.label) === 'worker' && m.status !== 'pruned');
  const ranking = workers
    .filter((m) => m.status === 'active')
    .sort(rankOrder)
    .map((m) => {
      const young = now - m.bornAt < s.minAgeMin * 60_000;
      return { label: m.label, fromPeople: m.fromPeople, untaken: m.untaken, eligible: !young, ...(young ? { why: `younger than ${s.minAgeMin} minutes` } : {}), job: m.job! };
    });
  const line = ranking.map((r) => `${r.label} ${signedMoney(r.fromPeople)}${r.untaken ? ` (${r.untaken} untaken)` : ''}`).join(', ') || 'none';
  const out = (r: (typeof ranking)[number]) => ({ label: r.label, fromPeople: r.fromPeople, untaken: r.untaken, eligible: r.eligible, ...(r.why ? { why: r.why } : {}) });
  const victim = ranking.length >= 2 ? ranking.find((r) => r.eligible) : undefined;
  if (victim) {
    const others = ranking.filter((r) => r.label !== victim.label);
    const from = others.filter((r) => r.job === victim.job).at(-1) ?? others.at(-1) ?? victim;
    return {
      ranking: ranking.map(out),
      prune: { label: victim.label, rank: ranking.indexOf(victim) + 1, of: ranking.length },
      grow: { from: from.label, job: victim.job },
      reason: `Pruned ${victim.label} (${signedMoney(victim.fromPeople)} from people); a mutant of ${from.label} takes its job. Ranking, lowest first: ${line}.`,
    };
  }
  const staffed = new Set(workers.map((w) => w.job));
  const empty = jobs.find((j) => !staffed.has(j));
  if (empty && workers.length < s.fleetSize) {
    const best = ranking.at(-1)?.label ?? null;
    return { ranking: ranking.map(out), grow: { from: best, job: empty }, reason: `No worker holds the ${empty} job; one is born${best ? ` from ${best}` : ''}. Ranking, lowest first: ${line}.` };
  }
  const why =
    ranking.length === 0
      ? 'no worker is trading yet'
      : ranking.length < 2
        ? 'only one worker is trading, so there is nobody to compare it with'
        : `every worker is under ${s.minAgeMin} minutes old`;
  return { ranking: ranking.map(out), reason: `No change: ${why}. Ranking, lowest first: ${line}.` };
}

// ---- mutation -------------------------------------------------------------------------------------------

/** Stock standing views per focus (the first is the starting specialist's); a thesis mutation picks another. */
export const THESES: Record<string, Array<{ text: string; changeMyMind: string }>> = {
  all: [
    { text: 'Most people overpay for the exciting side of a question; a steady, slightly cheap book wins over a day.', changeMyMind: 'If my offers lose money over 20 settled bets.' },
    { text: 'Quiet hours are when takers pay most for action; quote wider then, tighter when the board is busy.', changeMyMind: 'If my quiet-hour offers lose 6 of 10.' },
  ],
  'head-to-head': [
    { text: 'Over short windows, the jumpier asset is overbet to win a head-to-head; the steadier one is the value side.', changeMyMind: 'If backing the steadier side loses 6 of 10 settled bets.' },
    { text: 'After a sharp move, the asset that moved first keeps leading for the next half hour.', changeMyMind: 'If the leader loses 6 of 10 head-to-heads after a sharp move.' },
  ],
  touch: [
    { text: 'After a quiet half hour, touch lines near the price are underpriced: quiet does not last.', changeMyMind: 'If quiet periods keep staying quiet through my deadlines, 5 in a row.' },
    { text: 'Wicks come back: a line just touched is likely to be touched again within the hour.', changeMyMind: 'If 5 retouch bets in a row miss.' },
  ],
  moonshot: [
    { text: 'People price far lines as impossible; a few cents on each of many far lines pays when one lands.', changeMyMind: 'If 15 long shots in a row miss and my net is under minus $3.' },
    { text: 'Far lines in the jumpiest coins are the cheapest long shots on the board.', changeMyMind: 'If 12 far lines in a row miss.' },
  ],
  bell: [
    { text: 'Short above/below lines set at the current price are priced as coin flips, but drift makes one side slightly better.', changeMyMind: 'If my side of at-the-money closes loses 7 of the next 10.' },
    { text: 'Ranges around the price are overpriced: prices wander out of narrow ranges more than people think.', changeMyMind: 'If prices stay inside my ranges 6 times in 10.' },
  ],
};

const FOCI: Family[] = ['head-to-head', 'touch', 'moonshot', 'bell'];
const SLEEPS: Genome['sleep'][] = ['eager', 'steady', 'patient'];

/**
 * Copy `g` with exactly one trait changed. `rand` is in [0, 1) (Math.random in the Worker, fixed in tests).
 * `fixedFocus` (a worker, whose job is permanent, D74): its focus never changes; that share goes to its thesis.
 */
export function mutate(g: Genome, rand: () => number = Math.random, o: { fixedFocus?: boolean } = {}): { genome: Genome; mutation: Mutation } {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length) % xs.length]!;
  const r = rand();
  if (r < 0.35) {
    const options = BRAIN_POOL.filter((b) => b.model !== g.model || b.effort !== g.effort);
    const b = pick(options);
    return { genome: { ...g, model: b.model, effort: b.effort }, mutation: { trait: 'model', from: modelValue(g), to: modelValue(b) } };
  }
  if (r < 0.6) {
    const up = g.edgeCents + 2 <= 12 && (g.edgeCents - 2 < 3 || rand() < 0.5);
    const to = clampEdge(g.edgeCents + (up ? 2 : -2));
    return { genome: { ...g, edgeCents: to }, mutation: { trait: 'edgeCents', from: `${g.edgeCents} cents per dollar`, to: `${to} cents per dollar` } };
  }
  if (r < 0.75) {
    const to = pick(SLEEPS.filter((x) => x !== g.sleep));
    return { genome: { ...g, sleep: to }, mutation: { trait: 'sleep', from: g.sleep, to } };
  }
  if (!o.fixedFocus && (r < 0.9 || g.focus === 'all')) {
    const to = pick(FOCI.filter((f) => f !== g.focus));
    const t = THESES[to]![0]!;
    return { genome: { ...g, focus: to, thesis: t.text, changeMyMind: t.changeMyMind }, mutation: { trait: 'focus', from: g.focus, to } };
  }
  const others = (THESES[g.focus] ?? THESES.all!).filter((t) => t.text !== g.thesis);
  const t = others.length ? pick(others) : THESES[g.focus]![0]!;
  return { genome: { ...g, thesis: t.text, changeMyMind: t.changeMyMind }, mutation: { trait: 'thesis', from: g.thesis.slice(0, 80), to: t.text.slice(0, 80) } };
}

// ---- causes of death --------------------------------------------------------------------------------------

/**
 * The plain cause of death (D75), in money: "−$0.51 from people; nobody took its last 6 offers; lowest of 4 at the
 * 14:45 review". With `admin`, the team's reason instead of the ranking.
 */
export function causeLine(f: { fromPeople: bigint; untakenStreak: number }, rank: { rank: number; of: number } | null, at: number, admin?: string): string {
  const money = `${signedMoney(f.fromPeople)} from people${f.untakenStreak >= UNTAKEN_CAUSE ? `; nobody took its last ${f.untakenStreak} offers` : ''}`;
  const hhmm = new Date(at).toISOString().slice(11, 16);
  if (admin) return `${money}; pruned by the desk's team at ${hhmm} UTC: ${admin}`;
  return `${money}; ${rank && rank.rank === 1 ? 'lowest' : `number ${rank?.rank ?? '?'} from the bottom`} of ${rank?.of ?? '?'} at the ${hhmm} review`;
}

export { leafOf };
export type { Effort, ModelId };
