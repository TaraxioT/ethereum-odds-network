// D74: permanent departments, permanent jobs, mortal workers. Pure: unit-tested in test/jobs.test.ts.
//
// The desk agent (agent.oddsdesk.eth) has four departments that are never ranked or pruned: closing, targets,
// versus and markets (.agent.oddsdesk.eth). Each department has a fixed table of jobs (one asset or pair, one
// kind of question, a largest stake). A worker holds one job and is named <job word>-<n> under its department:
// eth-closes-3.closing.agent.oddsdesk.eth, eth-vs-sol-1.versus.agent.oddsdesk.eth. The number counts the workers
// that ever held the job, so a name is never reused (D62).
//
// At issue the department's wallet writes the job onto the worker's `settings` record (it alone holds that key on
// the worker's resolver), as one compact line:
//   job=closes; assets=ETH/USD; max=$5.00; allowance=$20.00; by=closing.agent.oddsdesk.eth
// The worker's offer tools read it back from ENS and refuse anything outside it.

import type { AgentJob, AgentRole, DeskStats, Department, HouseIdentity, QuestionKind } from '../../core/jobs';
import { feedByLabel } from '../../core/feeds';
import { formatUsd } from '../../core/money';
import type { OfferParams, TemplateId } from '../../core/types';
import type { Family } from './records';
import { HOUSE_LABEL, PARENT } from './roster';

export const DEPARTMENTS: readonly Department[] = ['closing', 'targets', 'versus', 'markets'];

/** A department's stored label ("closing.agent"). */
export const deptLabel = (d: Department): string => `${d}.${HOUSE_LABEL}`;

/** The question family each department's pricing and scripted quotes use (worker/agents/strategy.ts). */
export const DEPARTMENT_FAMILY: Record<Department, Family> = { closing: 'bell', targets: 'touch', versus: 'head-to-head', markets: 'rwa' };

/** What each department is for, in plain words (its topic on the fleet tile and in agent-context). */
export const DEPARTMENT_TOPIC: Record<Department, string> = {
  closing: 'above or below a line at a set time, for crypto',
  targets: 'whether a price touches a line before a deadline',
  versus: 'which of two assets does better',
  markets: 'stocks, metals and FX: above or below a line at a set time, also while their market is closed',
};

/** One job in a department's table. Stakes are USDC base units. */
export interface JobDef {
  department: Department;
  /** Feed symbols from core/feeds.ts: one asset, or two for `beats`. */
  assets: string[];
  kind: QuestionKind;
  maxStake: bigint;
  allowance?: bigint;
}

const $ = (dollars: number): bigint => BigInt(Math.round(dollars * 100)) * 10_000n;

/** The fixed job table (D74). One or two workers per job compete for customers. */
export const JOBS: readonly JobDef[] = [
  { department: 'closing', assets: ['ETH/USD'], kind: 'closes', maxStake: $(5), allowance: $(20) },
  { department: 'closing', assets: ['BTC/USD'], kind: 'closes', maxStake: $(5), allowance: $(20) },
  { department: 'closing', assets: ['SOL/USD'], kind: 'closes', maxStake: $(5), allowance: $(20) },
  { department: 'targets', assets: ['ETH/USD'], kind: 'touches', maxStake: $(5), allowance: $(20) },
  { department: 'targets', assets: ['BTC/USD'], kind: 'touches', maxStake: $(5), allowance: $(20) },
  { department: 'versus', assets: ['ETH/USD', 'SOL/USD'], kind: 'beats', maxStake: $(5), allowance: $(20) },
  { department: 'versus', assets: ['BTC/USD', 'ETH/USD'], kind: 'beats', maxStake: $(5), allowance: $(20) },
  { department: 'markets', assets: ['TSLA'], kind: 'closes', maxStake: $(5), allowance: $(20) },
  { department: 'markets', assets: ['QQQ'], kind: 'closes', maxStake: $(5), allowance: $(20) },
];

/** The templates a kind of question may use. */
export const KIND_TEMPLATES: Record<QuestionKind, readonly TemplateId[]> = {
  closes: ['above-below'],
  range: ['range'],
  touches: ['touch', 'big-move'],
  beats: ['head-to-head'],
};

const KIND_WORDS: Record<QuestionKind, string> = {
  closes: 'above or below a line at a set time',
  range: 'inside a range at a set time',
  touches: 'touches a line (or moves by a set amount) before the deadline',
  beats: 'which of the two does better by the deadline',
};

const word = (symbol: string): string => symbol.split('/')[0]!.toLowerCase();
const short = (symbol: string): string => feedByLabel(symbol)?.label ?? symbol;
const dollarsText = (units: bigint): string => formatUsd(units);
/** "$5.00": always two places and no thousands separator (the record format). */
const plain = (units: bigint): string => `$${units / 1_000_000n}.${((units % 1_000_000n) / 10_000n).toString().padStart(2, '0')}`;

/** The job's word in worker names: "eth-closes", "btc-touches", "eth-vs-sol". */
export function jobStem(j: Pick<JobDef, 'assets' | 'kind'>): string {
  return j.kind === 'beats' ? `${word(j.assets[0]!)}-vs-${word(j.assets[1]!)}` : `${word(j.assets[0]!)}-${j.kind}`;
}

/** The line a card shows: "ETH closes · max $5", "ETH against SOL · max $5". */
export function jobText(j: Pick<JobDef, 'assets' | 'kind' | 'maxStake'>): string {
  const what = j.kind === 'beats' ? `${short(j.assets[0]!)} against ${short(j.assets[1]!)}` : `${short(j.assets[0]!)} ${j.kind === 'range' ? 'ranges' : j.kind}`;
  return `${what} · max ${dollarsText(j.maxStake)}`;
}

/** The job as the shared shape (core/jobs.ts), written by its department. */
export function toAgentJob(j: JobDef, parent = PARENT): AgentJob {
  return {
    by: `${deptLabel(j.department)}.${parent}`,
    department: j.department,
    assets: [...j.assets],
    kind: j.kind,
    maxStake: j.maxStake.toString(),
    ...(j.allowance !== undefined ? { allowance: j.allowance.toString() } : {}),
    text: jobText(j),
  };
}

/** The compact `settings` record a department writes on its worker. */
export function formatJob(j: AgentJob): string {
  const parts = [`job=${j.kind}`, `assets=${j.assets.join(',')}`, `max=${plain(BigInt(j.maxStake))}`];
  if (j.allowance !== undefined) parts.push(`allowance=${plain(BigInt(j.allowance))}`);
  parts.push(`by=${j.by}`);
  return parts.join('; ');
}

const KINDS: readonly QuestionKind[] = ['closes', 'range', 'touches', 'beats'];
const money = (v: string | undefined): bigint | null => {
  const m = v ? /^\$(\d{1,6})(?:\.(\d{2}))?$/.exec(v.trim()) : null;
  return m ? BigInt(m[1]!) * 1_000_000n + BigInt(m[2] ?? '0') * 10_000n : null;
};

/** Parse a `settings` record written by formatJob; null for anything else (an older `family=...` line, empty). */
export function parseJob(text: string | null | undefined): AgentJob | null {
  if (!text || !text.startsWith('job=')) return null;
  const kv = new Map(
    text.split(';').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
    }),
  );
  const kind = kv.get('job') as QuestionKind | undefined;
  const assets = (kv.get('assets') ?? '').split(',').filter(Boolean);
  const max = money(kv.get('max'));
  const by = kv.get('by') ?? '';
  const department = DEPARTMENTS.find((d) => by.startsWith(`${d}.${HOUSE_LABEL}.`));
  if (!kind || !KINDS.includes(kind) || max === null || !department) return null;
  if (assets.length !== (kind === 'beats' ? 2 : 1) || !assets.every((a) => feedByLabel(a))) return null;
  const allowance = kv.has('allowance') ? money(kv.get('allowance')) : null;
  return {
    by,
    department,
    assets,
    kind,
    maxStake: max.toString(),
    ...(allowance !== null ? { allowance: allowance.toString() } : {}),
    text: jobText({ assets, kind, maxStake: max }),
  };
}

const assetsOf = (p: OfferParams): string[] => (p.template === 'head-to-head' ? [p.a, p.b] : [p.feed]);
const sameFeed = (a: string, b: string): boolean => feedByLabel(a)?.symbol === feedByLabel(b)?.symbol;

/**
 * Does this question and stake fit the job? Null when it does, else the refusal in plain words for the worker.
 * A head-to-head job takes its pair either way round. `stake` is what the worker puts on the bet.
 */
export function checkJob(job: AgentJob, params: OfferParams, stake: bigint): string | null {
  const mine = `your job from ${job.by.split('.')[0]} is "${job.text}" (${KIND_WORDS[job.kind]})`;
  if (!KIND_TEMPLATES[job.kind].includes(params.template)) return `${mine}; a ${params.template} question is outside it`;
  const qs = assetsOf(params);
  const fits = job.kind === 'beats' ? qs.length === 2 && job.assets.every((a) => qs.some((q) => sameFeed(a, q))) : qs.length === 1 && sameFeed(job.assets[0]!, qs[0]!);
  if (!fits) return `${mine}; ${qs.map(short).join(' and ')} is outside it`;
  if (stake > BigInt(job.maxStake)) return `${mine}; your stake ${formatUsd(stake)} is over its max of ${formatUsd(BigInt(job.maxStake))}`;
  return null;
}

/** The jobs in the table that cover this question (any stake); empty when no worker quotes it. */
export function jobsCovering(params: OfferParams): JobDef[] {
  const qs = assetsOf(params);
  return JOBS.filter((j) => {
    if (!KIND_TEMPLATES[j.kind].includes(params.template)) return false;
    return j.kind === 'beats' ? qs.length === 2 && j.assets.every((a) => qs.some((q) => sameFeed(a, q))) : qs.length === 1 && sameFeed(j.assets[0]!, qs[0]!);
  });
}

// ---- names -------------------------------------------------------------------------------------------

/** "eth-closes-3.closing.agent" -> its department, job stem and generation; null for anything else. */
export function parseWorker(label: string): { department: Department; stem: string; generation: number } | null {
  for (const d of DEPARTMENTS) {
    const suffix = `.${deptLabel(d)}`;
    if (!label.endsWith(suffix)) continue;
    const leaf = label.slice(0, -suffix.length);
    const m = /^([a-z]+(?:-[a-z]+)+)-(\d+)$/.exec(leaf);
    if (!m || leaf.includes('.')) return null;
    return { department: d, stem: m[1]!, generation: Number(m[2]) };
  }
  return null;
}

/** The job a worker label holds (from the fixed table), or null. */
export function jobOfLabel(label: string): JobDef | null {
  const w = parseWorker(label);
  if (!w) return null;
  return JOBS.find((j) => j.department === w.department && jobStem(j) === w.stem) ?? null;
}

/** The job with this stem ("eth-closes"), or null. */
export const jobByStem = (stem: string): JobDef | null => JOBS.find((j) => jobStem(j) === stem) ?? null;

/** The next worker label for a job: one more than the most workers that ever held it (eth-closes-4.closing.agent). */
export function nextWorkerLabel(job: JobDef, usedLeaves: Iterable<string>): string {
  const stem = jobStem(job);
  let n = 0;
  for (const leaf of usedLeaves) {
    const m = new RegExp(`^${stem}-(\\d+)$`).exec(leaf);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${stem}-${n + 1}.${deptLabel(job.department)}`;
}

/** Where a stored label sits in the house (D74). Person's agents are `agent.<person>`. */
export function roleOfLabel(label: string): AgentRole | null {
  if (label === HOUSE_LABEL) return 'desk';
  if (DEPARTMENTS.some((d) => label === deptLabel(d))) return 'department';
  if (label.endsWith(`.${HOUSE_LABEL}`)) return 'worker';
  if (label.startsWith(`${HOUSE_LABEL}.`) && label.split('.').length === 2) return 'person-agent';
  return null;
}

/** A full name's role, or null for a person (or a name outside the network). */
export function roleOfName(name: string, parent = PARENT): AgentRole | null {
  const n = name.toLowerCase();
  if (!n.endsWith(`.${parent}`)) return null;
  return roleOfLabel(n.slice(0, -parent.length - 1));
}

/** Is this name the house (the desk, a department or a worker)? A person's own agent is a customer, not the house (D73). */
export function isHouseName(name: string, parent = PARENT): boolean {
  const r = roleOfName(name, parent);
  return r === 'desk' || r === 'department' || r === 'worker';
}

/** The card's house identity for a name (D74), or undefined for people. `job` overrides the fixed table (read from ENS). */
export function houseIdentity(name: string, o: { job?: AgentJob | null; stats?: DeskStats } = {}, parent = PARENT): HouseIdentity | undefined {
  const role = roleOfName(name, parent);
  if (!role) return undefined;
  const label = name.toLowerCase().slice(0, -parent.length - 1);
  const w = role === 'worker' ? parseWorker(label) : null;
  const def = role === 'worker' ? jobOfLabel(label) : null;
  const job = o.job ?? (def ? toAgentJob(def, parent) : undefined);
  return {
    role,
    ...(job ? { job } : {}),
    ...(w ? { generation: w.generation } : {}),
    ...(o.stats ? { stats: o.stats } : {}),
  };
}

/** The department a stored label belongs to (itself, or the one its worker sits under). */
export function departmentOf(label: string): Department | null {
  for (const d of DEPARTMENTS) if (label === deptLabel(d) || label.endsWith(`.${deptLabel(d)}`)) return d;
  return null;
}

// ---- D78: a person's agent challenging the house ---------------------------------------------------------

/** "$5", "5", "5.50" -> USDC base units; null when the record is missing or not a plain dollar amount. */
export function parseChallengeCap(text: string | null | undefined): bigint | null {
  const m = /^\s*\$?(\d{1,6})(?:\.(\d{1,2}))?\s*$/.exec(text ?? '');
  if (!m) return null;
  return BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? '').padEnd(2, '0')) * 10_000n;
}

/**
 * Why a challenge from `from` to `to` with this stake is refused (D78), or null. Only a person's own agent
 * challenging a house agent is capped: by the `challenge-cap` its person wrote on the agent's ENS name.
 * Without the record it may not challenge the house at all. Nobody challenges the house from inside the house.
 */
export function challengeRefusal(from: string, to: string, stake: bigint, capText: string | null | undefined, parent = PARENT): string | null {
  if (!isHouseName(to, parent)) return null;
  const role = roleOfName(from, parent);
  if (role && role !== 'person-agent') return 'the house never challenges the house (D73)';
  if (role !== 'person-agent') return null;
  const cap = parseChallengeCap(capText);
  if (cap === null) return `${from} has no challenge-cap record, so it may not challenge the house; its person writes one on its ENS name (e.g. "$5")`;
  if (stake > cap) return `a stake of ${formatUsd(stake)} is over the ${formatUsd(cap)} challenge-cap its person wrote on ${from}`;
  return null;
}
