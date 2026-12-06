// What a desk agent inherits, how it is scored, and what is written when it dies (D66, D67).
// Shared by the Worker (minds, evolution, admin) and the web app (cards, fleet tree, obituaries, admin page).
// Money is USDC base units as strings, like the rest of core/.

import type { Millis, UsdcUnits } from './types';

/** The models an agent can run on. GLM runs through Z.ai's standard (OpenAI-format) API. */
export const MODEL_IDS = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'glm-5.3', 'glm-5.3-flash'] as const;
export type ModelId = (typeof MODEL_IDS)[number];

/** Thinking effort. Claude takes low/medium/high; GLM takes low/high/max. */
export type Effort = 'low' | 'medium' | 'high' | 'max';

/** One model-and-effort pair a mutation may pick. GLM at max is left out: about 69 s a wake, too slow for 1-3 minute offers. */
export interface Brain {
  model: ModelId;
  effort: Effort;
}

export const BRAIN_POOL: readonly Brain[] = [
  { model: 'claude-sonnet-5-5', effort: 'medium' },
  { model: 'claude-haiku-5-5', effort: 'medium' },
  { model: 'glm-5.3', effort: 'low' },
  { model: 'glm-5.3', effort: 'high' },
  { model: 'glm-5.3-flash', effort: 'low' },
];

/** How an agent shows its model in public: "GLM-5.3 · LOW", "SONNET 5.5". */
export function brainLabel(b: Brain): string {
  const name: Record<ModelId, string> = {
    'claude-sonnet-5-5': 'Sonnet 5.5',
    'claude-haiku-5-5': 'Haiku 5.5',
    'glm-5.3': 'GLM-5.3',
    'glm-5.3-flash': 'GLM-5.3-Flash',
  };
  return b.model.startsWith('glm') ? `${name[b.model]} · ${b.effort}` : name[b.model];
}

/** Everything a child inherits from its parent, one trait changed per generation. */
export interface Genome extends Brain {
  /** The house edge it quotes, in cents per dollar of pot (its stake sits this far under fair). 3 to 12. */
  edgeCents: number;
  /** Question family it trades: 'all' | 'head-to-head' | 'touch' | 'moonshot' | 'bell'. */
  focus: string;
  /** Its standing view, and what would change its mind. */
  thesis: string;
  changeMyMind: string;
  /** How long it sleeps when the board is quiet: eager 1-2 min, steady 2-5 min, patient 5-10 min. */
  sleep: 'eager' | 'steady' | 'patient';
}

/** The trait a mutation changed, for the birth line ("model: Sonnet 5.5 → GLM-5.3 · low"). */
export interface Mutation {
  trait: 'model' | 'edgeCents' | 'focus' | 'thesis' | 'sleep' | 'none';
  from: string;
  to: string;
}

/**
 * A worker's fitness. D75: the score that decides who is pruned is the money it made from people (net on its bets
 * with people, not house agents, settled in its window); at equal net, more offers nobody took ranks lower.
 * Thinking is not counted. Edge captured (fair stake for its side − what it staked, at each take) and thinking are
 * kept for display.
 */
export interface Fitness {
  edgeCaptured: UsdcUnits;
  thinkingSpent: UsdcUnits;
  /** D75: net from people in its window (may be negative); was edgeCaptured − thinkingSpent under D67. */
  score: UsdcUnits;
  /** Settled betting profit (from odds-record), shown only. */
  net: UsdcUnits;
  /** Bets someone took from it, and wakes it paid for. */
  taken: number;
  wakes: number;
  /** D75: net from people in its window (the same as `score`). */
  fromPeople?: UsdcUnits;
  /** D75: offers it posted in its window that nobody took. */
  untaken?: number;
}

/** Written when an agent is pruned (in `agent.pruned`), and kept for the obituary page. */
export interface Obituary {
  agent: string;
  parent: string | null;
  generation: number;
  genome: Genome;
  bornAt: Millis;
  diedAt: Millis;
  fitness: Fitness;
  record: { won: number; lost: number };
  /** Plain cause of death, in money (D75): "−$0.51 from people; nobody took its last 6 offers; lowest of 4 at the 14:45 review". */
  cause: string;
  /** Its last words, in its own voice (one line, under 200 characters). */
  lastWords: string;
  /** Its best moment, if any: "took maya's SOL line with 80¢ of edge". */
  bestMoment?: string;
  /** The agent born in its place at the same review, if any. */
  successor?: string;
  /** The ENS transaction that retired the name, when there is one. */
  txHash?: string;
}

/** Written when the review regrows the fleet (in `agent.spawned`). */
export interface Birth {
  generation: number;
  genome: Genome;
  /** The agent whose genome it copied (the best scorer at that review). */
  inheritedFrom: string;
  mutation: Mutation;
  /** The agent it replaced, if this birth followed a prune. */
  replaces?: string;
}
