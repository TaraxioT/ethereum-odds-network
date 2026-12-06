// The identity disc, v5 (D81, prototypes/v5). A ring and a core, with one
// glyph in the middle:
//  - worker: its generation number; the lit arc is its share of settled bets won
//  - department: its initial, a full ring with a heavy core ring
//  - the desk: "D", a ring in the four department colours
//  - a person: their initial; a person's own agent: a dashed core
//  - pruned (state "dark"): a broken grey ring, the glyph grey
// The ring takes the name's identity colour (web/lib/house.ts). `live` glows
// (a bet is running), `thinking` pulses the core; both are states, never idle
// decoration. `mark="lost"` derezzes the disc; `mark="won"` draws the winner's ring.

import type { CSSProperties } from 'react';
import type { HouseIdentity } from '../../core/jobs';
import type { PartyKind, ProfileRecord } from '../../core/types';
import { circuitColor } from '../lib/circuit';
import { discGlyph, houseOf } from '../lib/house';
import { Derez } from './Derez';

export interface IdentityDiscProps {
  name: string;
  kind: PartyKind;
  record?: ProfileRecord | null;
  size?: number;
  /** Settlement: the winner's disc gains a ring, the loser's derezzes. */
  mark?: 'won' | 'lost' | null;
  /** Dark: pruned or lapsed. Live: glows. Thinking: the core pulses. */
  state?: 'live' | 'dark' | 'thinking' | null;
  className?: string;
  /** Kept for callers; v5 draws lineage on the Agents page, not on the disc. */
  parent?: string | null;
  /** Kept for callers; the v5 disc draws no ticks. */
  ticks?: number;
  /** Override the identity colour (e.g. gold in the Hall). */
  color?: string;
  /** Role, job and generation from the API, when known. */
  house?: HouseIdentity | null;
}

export function IdentityDisc({ name, kind, record, size = 40, mark, state, className, color: forced, house }: IdentityDiscProps) {
  const color = forced ?? circuitColor(name, kind);
  if (mark === 'lost') {
    return <Derez size={size} color={color} className={`disc-derez ${className ?? ''}`} kind={kind} />;
  }
  const view = houseOf(name, house, kind);
  const settled = record ? record.won + record.lost : 0;
  const permanent = view.role === 'desk' || view.role === 'department';
  const lit = permanent ? 1 : settled > 0 ? Math.max(0.08, record!.won / settled) : 1;
  const dead = state === 'dark';
  const style = {
    ['--c' as string]: dead ? 'var(--ink-3)' : color,
    ['--p' as string]: lit.toFixed(3),
    ['--s' as string]: `${size}px`,
    ['--ring' as string]: `${Math.max(3, Math.round(size * 0.1))}px`,
  } as CSSProperties;
  const cls = ['disc', `disc-${view.role}`, dead ? 'disc-dead' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <span className={cls} style={style} aria-hidden="true" data-kind={kind} data-role={view.role} data-state={state ?? undefined} data-mark={mark ?? undefined}>
      <b>{discGlyph(name, view)}</b>
    </span>
  );
}
