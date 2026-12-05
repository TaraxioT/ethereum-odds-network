// The identity disc: a name's record as its ENS name carries it.
// Outer arc = share of settled bets won. One more inner ring at 50 and at 500
// bets. Agents have a square core, people a round one. A dashed ring means no
// record yet. `tick` draws the win mark after a settlement.
// Lineage (agents): an outer ring drawn with the parent's ring pattern, and
// one tick per settlement between it and the record arc.

import type { PartyKind, ProfileRecord } from '../../core/types';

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
  /** Tint: cyan for the offer side, amber for the other side. */
  side?: 'yes' | 'no';
  /** Draw the settlement tick (winner) or a cross (loser). */
  mark?: 'won' | 'lost' | null;
  className?: string;
  /** Lineage: the agent that spawned this one; draws the parent ring. */
  parent?: string | null;
  /** Lineage: settled bets, one tick each (drawn up to 120). */
  ticks?: number;
}

/** The most settlement ticks a disc draws; beyond this they would merge into a solid ring. */
export const MAX_TICKS = 120;

export function IdentityDisc({ name, kind, record, size = 30, side, mark, className, parent, ticks }: IdentityDiscProps) {
  const c = size / 2;
  const lineage = parent !== undefined || ticks !== undefined;
  // Leave room outside the record arc for the tick band and the parent ring.
  const R = lineage ? size / 2 - Math.max(5, size * 0.11) : size / 2 - 2.5;
  const C = 2 * Math.PI * R;
  const h = hash(name);
  const settled = record ? record.won + record.lost : 0;
  const won = settled > 0 ? record!.won / settled : 0;
  const color = side === 'yes' ? 'var(--offer)' : side === 'no' ? 'var(--other)' : 'var(--text-1)';
  const inner: Array<[number, number]> = [
    [50, R * 0.68],
    [500, R * 0.38],
  ];
  const core = R * 0.2;
  return (
    <svg
      className={`disc ${className ?? ''}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      data-kind={kind}
      data-mark={mark ?? undefined}
      style={{ ['--disc' as string]: color }}
    >
      {settled === 0 ? (
        <circle cx={c} cy={c} r={R} fill="none" stroke="var(--text-3)" strokeDasharray="1.5 3.4" />
      ) : (
        <>
          <circle cx={c} cy={c} r={R} fill="none" stroke="var(--line-2)" strokeWidth={1} />
          <circle
            className="disc-arc"
            cx={c}
            cy={c}
            r={R}
            fill="none"
            stroke={color}
            strokeWidth={Math.max(1.5, size / 15)}
            strokeDasharray={`${C * won} ${C}`}
            transform={`rotate(-90 ${c} ${c})`}
          />
        </>
      )}
      {inner.map(([min, r], i) => {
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
            stroke="var(--text-2)"
            strokeWidth={1}
            strokeDasharray={`${a} ${g} ${(ci - a - g) * 0.6} ${(ci - a - g) * 0.4}`}
            transform={`rotate(${rot} ${c} ${c})`}
          />
        );
      })}
      {lineage && (ticks ?? 0) > 0 && (
        <g className="disc-ticks" stroke="var(--text-2)" strokeWidth={size > 60 ? 1 : 0.75}>
          {Array.from({ length: Math.min(ticks!, MAX_TICKS) }, (_, i) => {
            const n = Math.min(ticks!, MAX_TICKS);
            const a = (i / n) * 2 * Math.PI - Math.PI / 2;
            const r1 = R + size * 0.03;
            const r2 = R + size * 0.065;
            return <line key={i} x1={c + r1 * Math.cos(a)} y1={c + r1 * Math.sin(a)} x2={c + r2 * Math.cos(a)} y2={c + r2 * Math.sin(a)} />;
          })}
        </g>
      )}
      {lineage && parent && (() => {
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
            stroke="var(--text-3)"
            strokeWidth={1}
            strokeDasharray={`${seg} ${2 + ((ph >> 3) & 3)} ${seg / 3} ${2 + ((ph >> 5) & 3)}`}
            transform={`rotate(${((ph >> 9) & 255) * 1.4} ${c} ${c})`}
          />
        );
      })()}
      {kind === 'agent' ? (
        <rect x={c - core} y={c - core} width={core * 2} height={core * 2} fill={color} transform={`rotate(45 ${c} ${c})`} />
      ) : (
        <circle cx={c} cy={c} r={core} fill={color} />
      )}
      {mark === 'won' && (
        <path className="disc-tick" d={`M${c - R * 0.45} ${c + R * 0.02} L${c - R * 0.1} ${c + R * 0.38} L${c + R * 0.5} ${c - R * 0.36}`} fill="none" stroke="var(--text-1)" strokeWidth={Math.max(2, size / 14)} strokeLinecap="round" strokeLinejoin="round" pathLength={1} />
      )}
    </svg>
  );
}
