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

/**
 * The CSS custom property that is cyan for the signed-in person and unset for everyone else
 * ("--p-maya_oddsdesk_eth"). The session sets it on the page root (web/lib/session.tsx), so a
 * name turns cyan when its owner signs in without any component having to draw again.
 */
export function viewerProp(person: string): string {
  return `--p-${person.toLowerCase().replace(/[^a-z0-9-]/g, '_')}`;
}

/** The person a name belongs to: a person is their own, "agent.maya.oddsdesk.eth" is maya's. */
function personOf(name: string): string {
  return name.startsWith('agent.') ? name.slice('agent.'.length) : name;
}

/** Which family of colour a name draws in. `desk` and `person` are both white. */
export type IdentityTone = 'gold' | 'desk' | 'department' | 'agent' | 'person';

export function identityTone(name: string, kind?: PartyKind): IdentityTone {
  if (/(^|\.)(title|hall)$/.test(nameParts(name).own)) return 'gold';
  const h = houseOf(name, null, kind);
  if (h.role === 'desk') return 'desk';
  if (h.department) return 'department';
  return h.role === 'agent' ? 'agent' : 'person';
}

/**
 * The CSS colour for a name: a department's colour, white for the desk, gold for titles and the
 * Hall, grey for other agents. A person, or a person's own agent, is white; cyan is the viewer
 * only (D81), so it is cyan only when that person is the one signed in. `other` is what a person
 * who is not the viewer gets (a bet's second side passes a grey so two people stay apart).
 */
export function identityVar(name: string, kind?: PartyKind, other = 'var(--ink)'): string {
  const tone = identityTone(name, kind);
  if (tone === 'gold') return 'var(--gold)';
  if (tone === 'desk') return '#ffffff';
  if (tone === 'department') return `var(--${houseOf(name, null, kind).department})`;
  if (tone === 'agent') return 'var(--ink-2)';
  // An unnamed person (shown by a short address) is never the viewer's cyan: only a real ENS name can be "you".
  if (!name.endsWith('.eth')) return other;
  return `var(${viewerProp(personOf(name))}, ${other})`;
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
