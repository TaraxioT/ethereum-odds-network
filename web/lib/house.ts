// Where a name sits in the house (D74), for drawing: the desk, a permanent
// department, a mortal worker, a person's own agent, or a person. The API's
// `house` field (HouseIdentity on PersonSummary and FleetAgent) wins when it is
// there; otherwise the role is read from the name itself, so live data that has
// no `house` yet (and people, who never have one) still draws correctly.
//
//   agent.oddsdesk.eth                          desk
//   closing.agent.oddsdesk.eth                  department
//   eth-closes-3.closing.agent.oddsdesk.eth     worker, generation 3
//   agent.maya.oddsdesk.eth                     person-agent
//   maya.oddsdesk.eth                           person

import type { AgentJob, AgentRole, DeskStats, Department, HouseIdentity } from '../../core/jobs';
import { formatUsd } from '../../core/money';
import type { PartyKind } from '../../core/types';
import { nameParts } from './names';

export const DEPARTMENTS: readonly Department[] = ['closing', 'targets', 'versus', 'markets'];
const isDepartment = (s: string | undefined): s is Department => !!s && (DEPARTMENTS as readonly string[]).includes(s);

export type Role = AgentRole | 'person' | 'agent';

export interface HouseView {
  role: Role;
  /** The department a name belongs to (its own, for a department). */
  department: Department | null;
  /** Worker generation, from `house` or the label's last number. */
  generation: number | null;
  job: AgentJob | null;
  stats: DeskStats | null;
}

/** The role, department and generation of a name, from `house` when given, else from the name. */
export function houseOf(name: string, house?: HouseIdentity | null, kind?: PartyKind): HouseView {
  const labels = nameParts(name).own.split('.');
  const agentAt = labels.lastIndexOf('agent');
  let role: Role;
  let department: Department | null = null;
  if (labels.length === 1 && labels[0] === 'agent') role = 'desk';
  else if (labels[0] === 'agent' && labels.length === 2) role = 'person-agent';
  else if (agentAt === labels.length - 1 && labels.length === 2 && isDepartment(labels[0])) {
    role = 'department';
    department = labels[0];
  } else if (agentAt === labels.length - 1 && labels.length >= 3 && isDepartment(labels[labels.length - 2])) {
    role = 'worker';
    department = labels[labels.length - 2] as Department;
  } else role = kind === 'agent' || agentAt >= 0 ? 'agent' : 'person';
  if (house?.role) role = house.role;
  if (house?.job?.department) department = house.job.department;
  const fromLabel = /-(\d+)$/.exec(labels[0] ?? '')?.[1];
  const generation = house?.generation ?? (role === 'worker' && fromLabel ? Number(fromLabel) : null);
  return { role, department, generation, job: house?.job ?? null, stats: house?.stats ?? null };
}

/** The CSS colour token for a name: a department's colour, white for the desk, gold for titles and the Hall, cyan for people. */
export function identityVar(name: string, kind?: PartyKind): string {
  const own = nameParts(name).own;
  if (/(^|\.)(title|hall)$/.test(own)) return 'var(--gold)';
  const h = houseOf(name, null, kind);
  if (h.role === 'desk') return '#ffffff';
  if (h.department) return `var(--${h.department})`;
  if (h.role === 'agent') return 'var(--ink-2)';
  return 'var(--you)';
}

/** The letter or number inside a disc: a worker's generation, a department's initial, a person's initial. */
export function discGlyph(name: string, view: HouseView): string {
  const labels = nameParts(name).own.split('.');
  if (view.role === 'worker' && view.generation !== null) return String(view.generation);
  if (view.role === 'desk') return 'D';
  if (view.role === 'person-agent') return (labels[1] ?? '?').charAt(0).toUpperCase();
  return (labels[0] ?? '?').charAt(0).toUpperCase();
}

/** "up $1.70", "down $0.20", "even". */
export function netWords(units: string | bigint): { word: 'up' | 'down' | 'even'; amount: string; tone: 'win' | 'loss' | null } {
  const v = typeof units === 'bigint' ? units : BigInt(units || '0');
  if (v === 0n) return { word: 'even', amount: '', tone: null };
  return v > 0n ? { word: 'up', amount: formatUsd(v), tone: 'win' } : { word: 'down', amount: formatUsd(-v), tone: 'loss' };
}

/** "Job from closing: ETH closes · max $5" for a worker with a job on its name. */
export function jobLine(job: AgentJob): string {
  return `Job from ${nameParts(job.by).own.split('.')[0] ?? job.department}: ${job.text}`;
}
