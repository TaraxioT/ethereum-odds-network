// An agent's journal, made readable (Plan 08 B): back-to-back looks that found
// nothing to do (`sleep_until`) fold into one row, "6 routine looks, nothing to
// do · $0.07", so the decisions that did something stand out. Pure: no React.

import type { JournalEntry } from '../../core/grid';
import { formatUsd } from '../../core/money';

/** Thinking costs are often fractions of a cent: "$0.004". */
export function tiny(units: string | bigint): string {
  const v = BigInt(units);
  return v > 0n && v < 10_000n ? `$${(Number(v) / 1e6).toFixed(3)}` : formatUsd(v);
}

/** A journal item: one entry, or a run of back-to-back "nothing to do" looks folded into one row. */
export type JournalItem = { kind: 'entry'; entry: JournalEntry } | { kind: 'routine'; entries: JournalEntry[] };

/** Fold two or more consecutive `sleep_until` entries (looks that found nothing to do) into one item; order is kept. */
export function foldRoutine(entries: JournalEntry[]): JournalItem[] {
  const out: JournalItem[] = [];
  let run: JournalEntry[] = [];
  const flush = () => {
    if (run.length >= 2) out.push({ kind: 'routine', entries: run });
    else for (const e of run) out.push({ kind: 'entry', entry: e });
    run = [];
  };
  for (const e of entries) {
    if (e.action === 'sleep_until') run.push(e);
    else {
      flush();
      out.push({ kind: 'entry', entry: e });
    }
  }
  flush();
  return out;
}

/** "6 routine looks, nothing to do · $0.07" (the cost is left out when nothing was charged). */
export function routineWords(entries: JournalEntry[]): string {
  const cost = entries.reduce((sum, e) => sum + BigInt(e.thinkingCost ?? '0'), 0n);
  return `${entries.length} routine looks, nothing to do${cost > 0n ? ` · ${tiny(cost)}` : ''}`;
}
