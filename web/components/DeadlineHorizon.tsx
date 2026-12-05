// The deadline horizon: every open offer and live bet stands as a post at its
// deadline on a log time axis (now .. 3 days). Cyan is the offerer's stake,
// amber the other side's; the post's height is the pot. A reflection falls on
// a perspective floor under the horizon. Posts within five minutes glow.

import { useEffect, useRef, useState } from 'react';
import { toBigUnits } from '../../core/money';

export interface HorizonPost {
  id: string;
  deadline: number;
  yes: string;
  no: string;
  /** Live bets are solid; open offers are lighter. */
  live: boolean;
}

const LO = Math.log(120);
const HI = Math.log(3 * 86_400);

export function DeadlineHorizon({ posts, now, hot }: { posts: HorizonPost[]; now: number; hot?: string | null }) {
  const ref = useRef<SVGSVGElement>(null);
  const [w, setW] = useState(960);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.max(280, Math.round(entry!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const small = w < 600;
  const top = small ? 56 : 92;
  const floor = small ? 56 : 92;
  const H = top + floor;
  const hy = top + 0.5;
  const x = (s: number) => {
    const f = (Math.log(Math.max(120, Math.min(3 * 86_400, s))) - LO) / (HI - LO);
    return 8 + f * (w - 16);
  };

  const n = small ? 9 : 16;
  const floorPaths: string[] = [];
  for (let i = -n; i <= n; i++) floorPaths.push(`M${w / 2} ${hy}L${w / 2 + (i * w) / (n * 0.3)} ${H}`);
  for (let k = 1; k <= 6; k++) {
    const y = Math.round(hy + floor * Math.pow(k / 6, 2.2)) + 0.5;
    floorPaths.push(`M0 ${y}H${w}`);
  }

  const marks: Array<[number, string]> = small
    ? [[120, 'now'], [3600, '1h'], [6 * 3600, '6h'], [86_400, '1d'], [3 * 86_400, '3d']]
    : [[120, 'now'], [900, '15m'], [3600, '1h'], [3 * 3600, '3h'], [6 * 3600, '6h'], [12 * 3600, '12h'], [86_400, '1d'], [2 * 86_400, '2d'], [3 * 86_400, '3d']];

  const maxPot = Math.max(10, ...posts.map((p) => Number(toBigUnits(p.yes) + toBigUnits(p.no)) / 1e6));

  return (
    <svg ref={ref} className="horizon" data-hot={hot ? 'true' : 'false'} viewBox={`0 0 ${w} ${H}`} height={H} role="img" aria-label={`${posts.length} open offers and live bets, each drawn at its deadline, from now to three days out`}>
      <defs>
        <linearGradient id="hz-line" x1="0" x2="1">
          <stop offset="0" stopColor="#f2f7fa" stopOpacity=".2" />
          <stop offset=".5" stopColor="#f2f7fa" />
          <stop offset="1" stopColor="#f2f7fa" stopOpacity=".2" />
        </linearGradient>
        <radialGradient id="hz-side" cx=".5" cy="0" r=".75">
          <stop offset=".1" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <mask id="hz-mask">
          <rect y={top} width={w} height={floor} fill="url(#hz-side)" />
        </mask>
      </defs>
      <g mask="url(#hz-mask)" stroke="#3d5678" strokeWidth={1} fill="none" className="hz-floor">
        {floorPaths.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
      {posts.map((p) => {
        const left = Math.max(0, (p.deadline - now) / 1000);
        const px = Math.round(x(left)) + 0.5;
        const pot = Number(toBigUnits(p.yes) + toBigUnits(p.no)) / 1e6;
        const h = 14 + (top - 22) * Math.min(1, Math.log(1 + pot) / Math.log(1 + maxPot));
        const share = Number(toBigUnits(p.yes)) / Number(toBigUnits(p.yes) + toBigUnits(p.no));
        const cy = h * share;
        const soon = left < 300;
        return (
          <g
            key={p.id}
            className="hz-post"
            data-id={p.id}
            data-live={p.live}
            data-soon={soon}
            data-hot={hot === p.id}
            style={{ ['--x' as string]: (px / w).toFixed(3) }}
          >
            <path d={`M${px} ${hy}v${-cy}`} stroke="var(--offer)" strokeWidth={2} />
            <path d={`M${px} ${hy - cy}v${-(h - cy)}`} stroke="var(--other)" strokeWidth={2} />
            <path d={`M${px} ${hy + 1}v${cy * 0.4}`} stroke="var(--offer)" strokeWidth={2} opacity={0.22} />
            <path d={`M${px} ${hy + 1 + cy * 0.4}v${(h - cy) * 0.4}`} stroke="var(--other)" strokeWidth={2} opacity={0.16} />
          </g>
        );
      })}
      <rect className="hz-line" x={0} y={top} width={w} height={1} fill="url(#hz-line)" />
      {marks.map(([s, l], i) => {
        const px = Math.round(x(s)) + 0.5;
        const anchor = i === 0 ? 'start' : i === marks.length - 1 ? 'end' : 'middle';
        return (
          <g key={l} className="hz-mark">
            <path d={`M${px} ${hy}v5`} stroke="#8496a8" />
            <text x={i === 0 ? 0 : i === marks.length - 1 ? w : px} y={hy + 18} textAnchor={anchor}>
              {l}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
