// D74: permanent departments, permanent jobs, mortal workers. Shared by the Worker and the web app.
// A worker's job is written by its department onto the worker's `settings` record; these are its parsed shapes.

import type { UsdcUnits } from './types';

/** Where a name sits in the house: the desk, a permanent department, a mortal worker, or a person's own agent. */
export type AgentRole = 'desk' | 'department' | 'worker' | 'person-agent';

/** The permanent departments under agent.oddsdesk.eth (D74). */
export type Department = 'closing' | 'targets' | 'versus' | 'markets';

/** The kinds of question a job can offer. */
export type QuestionKind = 'closes' | 'range' | 'touches' | 'beats';

/** One job, as its department wrote it on the worker's ENS name. */
export interface AgentJob {
  /** The department's full ENS name, the writer of the record. */
  by: string;
  department: Department;
  /** Feed labels from core/feeds.ts: one asset, or two for `beats`. */
  assets: string[];
  kind: QuestionKind;
  /** Largest stake the worker may put on one bet. */
  maxStake: UsdcUnits;
  /** What the worker may lose in total before it is pruned (D80; optional until then). */
  allowance?: UsdcUnits;
  /** The line a card shows, e.g. "ETH closes · max $5". */
  text: string;
}

/** A name's market-maker record as the card shows it: "posted 12 · taken 3 · up $1.70". */
export interface DeskStats {
  posted: number;
  taken: number;
  /** Net result on bets with people, USDC base units, may be negative. */
  net: UsdcUnits;
}

/** What the card needs beyond the existing record, for a house agent (all optional for people). */
export interface HouseIdentity {
  role: AgentRole;
  job?: AgentJob;
  /** Worker generation from its label (`eth-closes-3` → 3). */
  generation?: number;
  stats?: DeskStats;
}
