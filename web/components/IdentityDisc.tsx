// The identity disc. Its light is the name's circuit colour (web/lib/circuit.ts):
// white-blue for people, a saturated hue for agents. The thick arc is the share
// of settled bets won; an inner ring appears at 50 and at 500 bets. Agents have
// a diamond core, people a ring with a point of light. A dashed rim means no
// record yet. `mark="won"` adds the winner's ring (drawn, never faded in);
// `mark="lost"` derezzes the disc into grid squares (web/components/Derez.tsx).
// Lineage (agents): an outer ring in the parent's own colour, and one tick per
// settled bet between it and the record arc.

import type { CSSProperties } from 'react';
import type { PartyKind, ProfileRecord } from '../../core/types';
import { circuitColor } from '../lib/circuit';
import { Derez } from './Derez';

function hash(str: string): number {
  let h = 2166136261;
  for (const ch of str) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface IdentityDiscProps {
  name: string;
  kind: PartyKind;
  record?: ProfileRecord | null;
  size?: number;
  /** Settlement: the winner's disc gains a ring, the loser's derezzes. */
  mark?: 'won' | 'lost' | null;
  /** Dark: a pruned agent or a lapsed holder. Live: glows (state only). */
  state?: 'live' | 'dark' | null;
  className?: string;
  /** Lineage: the agent that spawned this one; draws the parent's ring in its colour. */
  parent?: string | null;
  /** Lineage: settled bets, one tick each (drawn up to 120). */
  ticks?: number;
  /** Deprecated (v2's cyan / amber sides). Ignored: a disc's colour is its name's circuit colour. */
  side?: 'yes' | 'no';
}

/** The most settlement ticks a disc draws; beyond this they would merge into a solid ring. */
export const MAX_TICKS = 120;

export function IdentityDisc({ name, kind, record, size = 30, mark, state, className, parent, ticks }: IdentityDiscProps) {
  const c = size / 2;
  const lineage = parent !== undefined || ticks !== undefined;
  const R = lineage ? size / 2 - Math.max(5, size * 0.11) : size / 2 - Math.max(2.5, size * 0.07);
  const C = 2 * Math.PI * R;
  const h = hash(name);
  const settled = record ? record.won + record.lost : 0;
  const won = settled > 0 ? record!.won / settled : 0;
  const color = circuitColor(name, kind);
  const sw = Math.max(1.5, size / 14);
  const core = R * 0.22;
  const style = { ['--c' as string]: color } as CSSProperties;

  if (mark === 'lost') {
    return <Derez size={size} color={color} className={`disc ${className ?? ''}`} kind={kind} />;
  }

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
      {/* the plate: a dark face so the disc reads over any line behind it */}
      <circle cx={c} cy={c} r={R + sw / 2} fill="var(--ground)" />
      {settled === 0 ? (
        <circle cx={c} cy={c} r={R} fill="none" stroke="var(--c)" strokeOpacity={0.7} strokeDasharray="1.5 3.4" />
      ) : (
        <>
          <circle cx={c} cy={c} r={R} fill="none" stroke="var(--line-2)" strokeWidth={sw} />
          <circle
            className="disc-arc"
            cx={c}
            cy={c}
            r={R}
            fill="none"
            stroke="var(--c)"
            strokeWidth={sw}
            strokeDasharray={`${C * won} ${C}`}
            transform={`rotate(-90 ${c} ${c})`}
          />
        </>
      )}
      <circle cx={c} cy={c} r={R * 0.64} fill="none" stroke="var(--c)" strokeOpacity={0.45} strokeWidth={size > 60 ? 1 : 0.75} />
      {(
        [
          [50, R * 0.8],
          [500, R * 0.48],
        ] as const
      ).map(([min, r], i) => {
        if (settled < min) return null;
        const ci = 2 * Math.PI * r;
        const a = ci * (0.18 + ((h >> (i * 7)) & 15) / 60);
        const g = 2 + ((h >> (i * 5 + 3)) & 3);
        const rot = (((h >> (i * 9)) & 255) / 255) * 360;
        return (
          <circle
            key={min}
            cx={c}
            cy={c}
            r={r}
            fill="none"
            stroke="var(--c)"
            strokeOpacity={0.6}
            strokeWidth={1}
            strokeDasharray={`${a} ${g} ${(ci - a - g) * 0.6} ${(ci - a - g) * 0.4}`}
            transform={`rotate(${rot} ${c} ${c})`}
          />
        );
      })}
      {lineage && (ticks ?? 0) > 0 && (
        <g className="disc-ticks" stroke="var(--c)" strokeOpacity={0.55} strokeWidth={size > 60 ? 1 : 0.75}>
          {Array.from({ length: Math.min(ticks!, MAX_TICKS) }, (_, i) => {
            const n = Math.min(ticks!, MAX_TICKS);
            const a = (i / n) * 2 * Math.PI - Math.PI / 2;
            const r1 = R + size * 0.03;
            const r2 = R + size * 0.065;
            return <line key={i} x1={c + r1 * Math.cos(a)} y1={c + r1 * Math.sin(a)} x2={c + r2 * Math.cos(a)} y2={c + r2 * Math.sin(a)} />;
          })}
        </g>
      )}
      {lineage &&
        parent &&
        (() => {
          const pr = size / 2 - 1;
          const pc = 2 * Math.PI * pr;
          const ph = hash(parent);
          const seg = pc * (0.08 + (ph & 7) / 80);
          return (
            <circle
              className="disc-parent"
              cx={c}
              cy={c}
              r={pr}
              fill="none"
              stroke={circuitColor(parent, 'agent')}
              strokeOpacity={0.75}
              strokeWidth={1}
              strokeDasharray={`${seg} ${2 + ((ph >> 3) & 3)} ${seg / 3} ${2 + ((ph >> 5) & 3)}`}
              transform={`rotate(${((ph >> 9) & 255) * 1.4} ${c} ${c})`}
            />
          );
        })()}
      {kind === 'agent' ? (
        <rect x={c - core} y={c - core} width={core * 2} height={core * 2} fill="var(--c)" transform={`rotate(45 ${c} ${c})`} />
      ) : (
        <>
          <circle cx={c} cy={c} r={core} fill="none" stroke="var(--c)" strokeWidth={Math.max(1, size / 40)} />
          <circle cx={c} cy={c} r={core * 0.38} fill="var(--c)" />
        </>
      )}
      {mark === 'won' && (
        <circle className="disc-ring-new" cx={c} cy={c} r={size / 2 - 0.75} fill="none" stroke="var(--c)" strokeWidth={1.5} pathLength={1} transform={`rotate(-90 ${c} ${c})`} />
      )}
    </svg>
  );
}
