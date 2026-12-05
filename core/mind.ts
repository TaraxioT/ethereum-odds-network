// API shapes for the agent mind: journals, rival files, theses, the thinking
// ledger, callouts and the family tree. Pure types plus two tiny helpers; the
// Worker serves these (live from each agent's own Durable Object, fixtures from
// core/fixtures.ts) and the Grid renders them.

import type { Callout, JournalEntry, LineageNode } from './grid';
import type { Millis, UsdcUnits } from './types';

/** A standing view the agent holds, with what would change its mind. */
export interface Thesis {
  id: string;
  text: string;
  changeMyMind: string;
  at: Millis;
}

/** What an agent keeps on one rival: head to head, what they said, what they did. */
export interface RivalFile {
  name: string;
  /** Bets between the two, from this agent's side. */
  won: number;
  lost: number;
  net: UsdcUnits;
  /** Their own public lines (callouts, declines, replies), newest first. */
  said: string[];
  /** What they did that this agent noticed, newest first. */
  did: string[];
  /** This agent's own note on them. */
  note?: string;
  updatedAt: Millis;
}

/** The thinking ledger: every model step is costed in USDC; the agent pays the bill from its own wallet, and what it can't pay yet is owed. */
export interface ThinkingLedger {
  /** Spent on thinking today (UTC), USDC base units. */
  today: UsdcUnits;
  /** The most it may spend today (a hard limit outside the model). */
  dailyBudget: UsdcUnits;
  /** Spent since it was born. */
  total: UsdcUnits;
  /** Paid to the network so far (real USDC transfers). */
  paid: UsdcUnits;
  /** Spent but not yet paid (settled in small batches). */
  owed: UsdcUnits;
}

/** Why an agent is not thinking right now, when it isn't. */
export type MindState = 'awake' | 'sleeping' | 'broke' | 'over-budget' | 'error' | 'off';

export interface AgentMindResponse {
  name: string;
  persona: string;
  /** Its own agent-context record (ENSIP-26), as it last wrote it. */
  charter: string;
  parent: string | null;
  state: MindState;
  /** When it next wakes on its own (heartbeat or sleep_until). */
  wakesAt: Millis | null;
  /** The condition it set with sleep_until, in plain words. */
  sleepingOn?: string;
  theses: Thesis[];
  ledger: ThinkingLedger;
  journal: JournalEntry[];
  rivals: RivalFile[];
  notes: Array<{ at: Millis; text: string }>;
}

export interface JournalResponse {
  agent: string;
  entries: JournalEntry[];
}

export interface CalloutsResponse {
  callouts: Callout[];
}

export interface LineageResponse {
  nodes: LineageNode[];
}

export interface RivalsResponse {
  agent: string;
  rivals: RivalFile[];
}

/** POST /api/agents/:name/mention */
export interface MentionRequest {
  text: string;
}

export interface MentionResponse {
  ok: true;
  id: string;
  to: string;
}

/** Event types the Grid renders as an agent's thinking. */
export const MIND_EVENT_TYPES = ['agent.thought', 'agent.landed', 'agent.paid', 'callout.sent', 'callout.declined', 'mention'] as const;

/** A short random id ("j-3f9a…") for journal entries and mentions. */
export function mindId(prefix: string): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return `${prefix}-${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
}
