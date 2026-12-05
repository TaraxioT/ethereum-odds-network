// The price as a light trail running at the deadline wall. The offer's line
// (or band) is cyan; the wall is the deadline. Head-to-head draws both assets
// as change from the start: cyan for the offerer's pick, amber for the other.

import { useEffect, useId, useRef, useState } from 'react';
import { assetLabel, formatPrice } from '../../core/describe';
import type { OfferParams } from '../../core/types';

export type Series = Record<string, Array<[number, number]>>;

export interface PriceTrailProps {
  params: OfferParams;
  series: Series;
  /** Left edge of the chart (ms). */
  from: number;
  /** When the bet started (start prices), if it has. */
  start?: number;
  deadline: number;
  now: number;
  /** Start prices in USD by symbol (head-to-head and relative lines). */
  startPrices?: Record<string, number>;
  state?: string;
  height?: number;
  label: string;
}

interface Guide {
  kind: 'line' | 'band';
  y1: number;
  y2?: number;
  text: string;
}

function pctText(v: number): string {
  const s = (v * 100).toFixed(2);
  return `${v >= 0 ? '+' : ''}${s}%`;
}

export function PriceTrail({ params, series, from, start, deadline, now, startPrices, state = 'live', height = 260, label }: PriceTrailProps) {
  const ref = useRef<SVGSVGElement>(null);
  const [w, setW] = useState(720);
  const gid = useId().replace(/:/g, '');
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pair = params.template === 'head-to-head';
  const symbols = pair ? [params.a, params.b] : [params.feed];
  const pts = symbols.map((s) => series[s] ?? []);
  const base = symbols.map((s, i) => startPrices?.[s] ?? pts[i]?.[0]?.[1] ?? 1);
  const value = (i: number, p: number) => (pair ? p / base[i]! - 1 : p);

  const guides: Guide[] = [];
  if (!pair) {
    const s0 = base[0]!;
    const f = params.feed;
    switch (params.template) {
      case 'touch':
      case 'above-below':
        guides.push({ kind: 'line', y1: params.lineCents / 100, text: `${params.template === 'touch' ? 'touch' : params.side === 'above' ? 'at or above' : 'below'} ${formatPrice(f, params.lineCents / 100)}` });
        break;
      case 'range':
        guides.push({ kind: 'band', y1: params.lowCents / 100, y2: params.highCents / 100, text: `${formatPrice(f, params.lowCents / 100)} to ${formatPrice(f, params.highCents / 100)}` });
        break;
      case 'big-move':
        guides.push({ kind: 'line', y1: s0 * (1 + params.moveBps / 10_000), text: `+${params.moveBps / 100}%` });
        guides.push({ kind: 'line', y1: s0 * (1 - params.moveBps / 10_000), text: `-${params.moveBps / 100}%` });
        break;
      case 'moonshot': {
        const line = params.moveBps !== undefined ? s0 * (1 + params.moveBps / 10_000) : params.lineCents / 100;
        guides.push({ kind: 'line', y1: line, text: formatPrice(f, line) });
        break;
      }
    }
  }

  const values: number[] = [];
  pts.forEach((arr, i) => arr.forEach(([, p]) => values.push(value(i, p))));
  guides.forEach((g) => {
    values.push(g.y1);
    if (g.y2 !== undefined) values.push(g.y2);
  });
  if (pair) values.push(0);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  const pad = (hi - lo || Math.abs(hi) * 0.01 || 1) * 0.14;
  lo -= pad;
  hi += pad;

  const padL = 8;
  const padR = small(w) ? 64 : 96;
  const padT = 18;
  const padB = 26;
  const end = deadline + (deadline - from) * 0.05;
  const X = (t: number) => padL + ((t - from) / (end - from)) * (w - padL - padR);
  const Y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
  const wallX = X(deadline);

  const paths = pts.map((arr, i) => arr.filter(([t]) => t >= from).map(([t, p], k) => `${k === 0 ? 'M' : 'L'}${X(t).toFixed(1)} ${Y(value(i, p)).toFixed(1)}`).join(''));
  const heads = pts.map((arr, i) => {
    const last = arr.at(-1);
    return last ? { x: X(last[0]), y: Y(value(i, last[1])), v: value(i, last[1]), raw: last[1] } : null;
  });

  const ticks = 4;
  const grid = Array.from({ length: ticks + 1 }, (_, k) => lo + ((hi - lo) * k) / ticks);
  const fmt = (v: number) => (pair ? pctText(v) : formatPrice(symbols[0]!, v));
  const colors = pair ? ['var(--offer)', 'var(--other)'] : ['var(--text-1)'];

  return (
    <figure className="price-trail" data-state={state}>
      <svg ref={ref} viewBox={`0 0 ${w} ${height}`} height={height} role="img" aria-label={label}>
        <defs>
          {colors.map((c, i) => (
            <linearGradient key={i} id={`${gid}-g${i}`} x1="0" x2="1" gradientUnits="objectBoundingBox">
              <stop offset="0" stopColor={c} stopOpacity=".08" />
              <stop offset=".75" stopColor={c} stopOpacity=".7" />
              <stop offset="1" stopColor={c} stopOpacity="1" />
            </linearGradient>
          ))}
        </defs>
        {grid.map((v, k) => (
          <g key={k} className="pt-grid">
            <path d={`M${padL} ${Y(v).toFixed(1)}H${wallX.toFixed(1)}`} />
            <text x={w - 4} y={Y(v) + 3} textAnchor="end">
              {fmt(v)}
            </text>
          </g>
        ))}
        {guides.map((g, k) =>
          g.kind === 'band' ? (
            <g key={k} className="pt-guide" data-kind="band">
              <rect x={padL} y={Y(g.y2!)} width={wallX - padL} height={Math.max(1, Y(g.y1) - Y(g.y2!))} />
              <path d={`M${padL} ${Y(g.y1).toFixed(1)}H${wallX.toFixed(1)}M${padL} ${Y(g.y2!).toFixed(1)}H${wallX.toFixed(1)}`} />
              <text x={padL + 4} y={Y(g.y2!) - 6}>
                {g.text}
              </text>
            </g>
          ) : (
            <g key={k} className="pt-guide" data-kind="line">
              <path d={`M${padL} ${Y(g.y1).toFixed(1)}H${wallX.toFixed(1)}`} />
              <text x={padL + 4} y={Y(g.y1) - 6}>
                {g.text}
              </text>
            </g>
          ),
        )}
        {pair && (
          <g className="pt-guide" data-kind="zero">
            <path d={`M${padL} ${Y(0).toFixed(1)}H${wallX.toFixed(1)}`} />
          </g>
        )}
        {start !== undefined && start > from && (
          <g className="pt-start">
            <path d={`M${X(start).toFixed(1)} ${padT}V${height - padB}`} />
            <text x={X(start) + 4} y={height - 8}>
              start
            </text>
          </g>
        )}
        <g className="pt-wall" data-soon={deadline - now < 5 * 60_000 && deadline > now}>
          <rect x={wallX - 1} y={padT - 8} width={2} height={height - padT - padB + 8} />
          <text x={wallX - 6} y={height - 8} textAnchor="end">
            deadline
          </text>
        </g>
        {paths.map((d, i) => (
          <path key={`glow${i}`} className="pt-glow" d={d} stroke={colors[i]} />
        ))}
        {paths.map((d, i) => (
          <path key={i} className="pt-path" d={d} stroke={`url(#${gid}-g${i})`} />
        ))}
        {heads.map((h, i) =>
          h ? (
            <g key={i} className="pt-head" data-asset={symbols[i]}>
              <circle cx={h.x} cy={h.y} r={3.5} fill={colors[i]} />
              <text x={Math.min(h.x + 8, wallX - 4)} y={h.y - 8} textAnchor={h.x + 90 > wallX ? 'end' : 'start'} fill={colors[i]}>
                {pair ? `${assetLabel(symbols[i]!)} ${pctText(h.v)}` : formatPrice(symbols[0]!, h.raw)}
              </text>
            </g>
          ) : null,
        )}
      </svg>
    </figure>
  );
}

function small(w: number) {
  return w < 520;
}
