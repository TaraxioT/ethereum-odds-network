// The Disc: the profile itself. Rings are settled bets, 40 to a ring, each
// segment lit (won) or dark (lost). The outer rim is the ENS lease, lit for the
// share left, with a notch where it runs out. Titles dock as plates on the
// rim; marks (a callout lost, written as `marked-by`) are amber-red scars
// across it. A pruned agent's disc is dark.

import type { CSSProperties } from 'react';
import type { Mark, Title } from '../../core/grid';
import type { PartyKind, ProfileRecord } from '../../core/types';
import { shortName } from '../../core/describe';
import { circuitColor } from '../lib/circuit';

function hash(str: string): number {
  let h = 2166136261;
  for (const ch of str) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const PER_RING = 40;
const MAX_RINGS = 3;

export interface ProfileDiscProps {
  name: string;
  kind: PartyKind;
  record: ProfileRecord;
  /** Share of the ENS lease left, 0..1. */
  lease: number;
  titles: Title[];
  marks: Mark[];
  dark?: boolean;
  parent?: string | null;
}

export function ProfileDisc({ name, kind, record, lease, titles, marks, dark, parent }: ProfileDiscProps) {
  const S = 300;
  const c = S / 2;
  const color = dark ? 'var(--line-2)' : circuitColor(name, kind);
  const settled = record.won + record.lost;
  const shown = Math.min(settled, PER_RING * MAX_RINGS);
  const per = settled > shown ? settled / shown : 1;
  // Spread wins evenly through the rings (a phase from the name keeps each
  // disc's pattern its own), so the rings read as a history, not two blocks.
  const wr = settled > 0 ? record.won / settled : 0;
  const phase = (hash(name) % 1000) / 1000;
  const segs = Array.from({ length: shown }, (_, i) => Math.floor((i + 1) * wr + phase) > Math.floor(i * wr + phase));
  const rings = Math.ceil(shown / PER_RING);
  const ringR = (k: number) => 108 - k * 16;

  const leaseR = 140;
  const leaseC = 2 * Math.PI * leaseR;
  const leaseLen = leaseC * Math.max(0, Math.min(1, lease));
  const notchA = -Math.PI / 2 + 2 * Math.PI * Math.max(0, Math.min(1, lease));

  return (
    <div className="profile-disc" data-state={dark ? 'dark' : 'lit'} style={{ ['--c' as string]: color } as CSSProperties}>
      <svg viewBox={`0 0 ${S} ${S}`} className="big-disc" role="img" aria-label={`${name}: ${record.won} won, ${record.lost} lost${titles.length ? `, holds ${titles.map((t) => t.topic).join(', ')}` : ''}${marks.length ? `, marked by ${marks.map((m) => shortName(m.by)).join(', ')}` : ''}`}>
        <circle cx={c} cy={c} r={146} fill="var(--ground)" />
        {/* the lease rim */}
        <circle cx={c} cy={c} r={leaseR} fill="none" stroke="var(--line-1)" strokeWidth={4} />
        <circle className="lease-arc" cx={c} cy={c} r={leaseR} fill="none" stroke="var(--c)" strokeWidth={4} strokeDasharray={`${leaseLen} ${leaseC}`} transform={`rotate(-90 ${c} ${c})`} />
        {lease > 0 && (
          <line className="lease-notch" x1={c + (leaseR - 9) * Math.cos(notchA)} y1={c + (leaseR - 9) * Math.sin(notchA)} x2={c + (leaseR + 9) * Math.cos(notchA)} y2={c + (leaseR + 9) * Math.sin(notchA)} stroke="var(--c)" strokeWidth={2} />
        )}
        <circle cx={c} cy={c} r={126} fill="none" stroke="var(--c)" strokeOpacity={0.35} />
        {/* rings of settled bets */}
        {Array.from({ length: rings }, (_, k) => {
          const r = ringR(k);
          const circ = 2 * Math.PI * r;
          const inRing = segs.slice(k * PER_RING, (k + 1) * PER_RING);
          const slot = circ / PER_RING;
          return (
            <g key={k} className="bet-ring" transform={`rotate(-90 ${c} ${c})`}>
              {inRing.map((won, i) => (
                <circle
                  key={i}
                  cx={c}
                  cy={c}
                  r={r}
                  fill="none"
                  stroke={won ? 'var(--c)' : 'var(--line-2)'}
                  strokeOpacity={won ? 1 : 0.9}
                  strokeWidth={7}
                  strokeDasharray={`${slot - 2.2} ${circ}`}
                  strokeDashoffset={-i * slot}
                  className={won ? 'seg-won' : 'seg-lost'}
                />
              ))}
            </g>
          );
        })}
        {settled === 0 && <circle cx={c} cy={c} r={ringR(0)} fill="none" stroke="var(--c)" strokeOpacity={0.6} strokeDasharray="2 5" />}
        <circle cx={c} cy={c} r={ringR(Math.max(rings, 1)) - 4} fill="none" stroke="var(--c)" strokeOpacity={0.5} />
        {kind === 'agent' ? (
          <rect x={c - 16} y={c - 16} width={32} height={32} fill="var(--c)" transform={`rotate(45 ${c} ${c})`} className="core" />
        ) : (
          <>
            <circle cx={c} cy={c} r={18} fill="none" stroke="var(--c)" strokeWidth={3} className="core" />
            <circle cx={c} cy={c} r={6} fill="var(--c)" />
          </>
        )}
        {parent && <circle cx={c} cy={c} r={149} fill="none" stroke={circuitColor(parent, 'agent')} strokeOpacity={0.7} strokeDasharray="22 5 7 5" />}
        {/* scars: marks across the rim */}
        {marks.map((m, i) => {
          const a = ((hash(m.betId) % 360) * Math.PI) / 180;
          const r1 = 118;
          const r2 = 150;
          const tilt = 0.12 + (i % 3) * 0.05;
          return (
            <g key={m.betId} className="scar">
              <title>{`Marked by ${m.by} in ${m.betId}`}</title>
              <line x1={c + r1 * Math.cos(a)} y1={c + r1 * Math.sin(a)} x2={c + r2 * Math.cos(a + tilt)} y2={c + r2 * Math.sin(a + tilt)} />
            </g>
          );
        })}
      </svg>
      {titles.length > 0 && (
        <ul className="dock" aria-label="Titles held">
          {titles.map((t, i) => (
            <li key={t.name} className="plate" style={{ ['--i' as string]: i } as CSSProperties}>
              {t.topic}
            </li>
          ))}
        </ul>
      )}
      {per > 1 && <p className="disc-scale small muted">One segment is about {per.toFixed(1)} bets.</p>}
    </div>
  );
}
