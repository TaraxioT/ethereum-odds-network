// Births and obituaries in words (D67, D71): the birth line, a mutation, a score with its sign. Shared by the
// Wire, the birth and obituary cards, the obituary page and the tree.

import { formatUsd } from '../../core/money';
import { brainLabel, type Birth, type Genome, type Mutation, type Obituary } from '../../core/genome';
import { nameText } from './names';

/** "+$0.26", "-$0.51", "$0". */
export function signedMoney(units: string | bigint): string {
  const v = typeof units === 'bigint' ? units : BigInt(units || '0');
  if (v === 0n) return '$0';
  return v > 0n ? `+${formatUsd(v)}` : formatUsd(v);
}

const cents = (v: string) => (/^\d+$/.test(v) ? `${v}¢` : v);

/** One trait changed, in words: "model Sonnet 5.5 → GLM-5.3 · low", "edge 7¢ → 5¢ a dollar". */
export function mutationWords(m: Mutation): string {
  switch (m.trait) {
    case 'model':
      return `model ${m.from} → ${m.to}`;
    case 'edgeCents':
      return `edge ${cents(m.from)} → ${cents(m.to)} a dollar`;
    case 'focus':
      return `focus ${m.from} → ${m.to}`;
    case 'sleep':
      return `sleep ${m.from} → ${m.to}`;
    case 'thesis':
      return 'a new thesis';
    default:
      return 'an exact copy';
  }
}

/** "GLM-5.3 · low" for any genome. */
export const modelOf = (g: Genome | undefined | null): string | null => (g ? brainLabel(g) : null);

/** "Born: sol-steady.targets.agent.oddsdesk.eth · gen 1 · copied from targets · model Sonnet 5.5 → GLM-5.3 · low" */
export function birthLine(agent: string, b: Birth): string {
  return `Born: ${agent} · gen ${b.generation} · copied from ${nameText(b.inheritedFrom)} · ${mutationWords(b.mutation)}`;
}

/** "edge $0.21 minus thinking $0.64 = -$0.43" */
export function scoreWords(o: Pick<Obituary, 'fitness'>): string {
  return `edge ${formatUsd(o.fitness.edgeCaptured)} minus thinking ${formatUsd(o.fitness.thinkingSpent)} = ${signedMoney(o.fitness.score)}`;
}

/** The cause of death with its money part rebuilt from the fitness, so the sum always adds up (older obituaries showed a negative edge as $0). */
export function causeWords(o: Pick<Obituary, 'fitness' | 'cause'>): string {
  return o.cause.replace(/^edge [^=]+= [^,;]+/i, scoreWords(o));
}

/** "6 h", "2 d 4 h", "35 min": how long an agent lived. */
export function lifespan(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 90) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** "14:02 UTC, 5 Dec" */
export function utcWords(ms: number): string {
  const d = new Date(ms);
  return `${d.toISOString().slice(11, 16)} UTC, ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
}
