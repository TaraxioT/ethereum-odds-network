// The identity disc (D59, simplified). Two parts only:
//  - the outer ring shows the record: the bright arc is the share of settled
//    bets won, the dim rest is lost; no settled bets yet = a thin dim ring.
//  - the core says what it is: a diamond for a program (agent), a ring with a
//    point of light for a user (person).
// States: `thinking` pulses the core (agent.thought until agent.landed),
// `live` glows (a bet is running), `dark` is a pruned agent or a lapsed holder.
// `mark="won"` draws the winner's ring; `mark="lost"` derezzes the disc.
// Lineage (agents): an outer hairline in the parent's own colour.

import type { CSSProperties } from 'react';
import type { PartyKind, ProfileRecord } from '../../core/types';
import { circuitColor } from '../lib/circuit';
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
  /** Lineage: the agent that spawned this one; draws a hairline in the parent's colour. */
  parent?: string | null;
  /** Kept for callers; the simplified disc no longer draws ticks. */
  ticks?: number;
  /** Override the identity colour (e.g. a taker forced white when both sides share a hue). */
  color?: string;
}

export function IdentityDisc({ name, kind, record, size = 40, mark, state, className, parent, color: forced }: IdentityDiscProps) {
  const color = forced ?? circuitColor(name, kind);
  if (mark === 'lost') {
    return <Derez size={size} color={color} className={`disc ${className ?? ''}`} kind={kind} />;
  }
  const c = size / 2;
  const sw = Math.max(2, size / 13);
  const R = c - sw / 2 - (parent ? 3 : 1);
  const C = 2 * Math.PI * R;
  const settled = record ? record.won + record.lost : 0;
  const won = settled > 0 ? record!.won / settled : 0;
  const core = R * 0.3;
  const style = { ['--c' as string]: color } as CSSProperties;

  return (
    <svg
      className={`disc ${className ?? ''}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      data-kind={kind}
      data-mark={mark ?? undefined}
      data-state={state ?? undefined}
      style={style}
    >
      <circle cx={c} cy={c} r={R + sw / 2} fill="var(--surface-2)" />
      <circle cx={c} cy={c} r={R} fill="none" stroke="var(--c)" strokeOpacity={settled ? 0.22 : 0.35} strokeWidth={settled ? sw : 1} />
      {settled > 0 && won > 0 && (
        <circle className="disc-arc" cx={c} cy={c} r={R} fill="none" stroke="var(--c)" strokeWidth={sw} strokeLinecap="butt" strokeDasharray={`${C * won} ${C}`} transform={`rotate(-90 ${c} ${c})`} />
      )}
      <g className="disc-core">
        {kind === 'agent' ? (
          <rect x={c - core} y={c - core} width={core * 2} height={core * 2} fill="var(--c)" transform={`rotate(45 ${c} ${c})`} />
        ) : (
          <>
            <circle cx={c} cy={c} r={core} fill="none" stroke="var(--c)" strokeWidth={Math.max(1.25, size / 28)} />
            <circle cx={c} cy={c} r={core * 0.4} fill="var(--c)" />
          </>
        )}
      </g>
      {parent && <circle className="disc-parent" cx={c} cy={c} r={c - 0.75} fill="none" stroke={circuitColor(parent, 'agent')} strokeOpacity={0.8} strokeWidth={1} />}
      {mark === 'won' && <circle className="disc-ring-new" cx={c} cy={c} r={c - 0.75} fill="none" stroke="var(--c)" strokeWidth={1.5} pathLength={1} transform={`rotate(-90 ${c} ${c})`} />}
    </svg>
  );
}
