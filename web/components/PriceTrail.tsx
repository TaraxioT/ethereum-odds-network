// The price as a light trail running at the deadline wall. In the Arena the
// trail is ridden by both sides: each stretch is drawn in the colour of the
// side that would win if the bet ended there, so you watch the lead change
// hands. Head-to-head draws both assets as change from the start, each in its
// backer's colour. Before the bet starts (offer page, composer preview) the
// trail is plain white light. The line (or band) the question asks about is a
// dashed hairline; the wall is the deadline.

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
  /** The two sides' circuit colours: the offerer's ("yes") and the taker's ("no"). */
  sides?: { yes: string; no: string };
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

/** Would the offerer win if the bet ended at price p (single-feed templates)? `touched` carries touch state. */
function offererLeads(params: OfferParams, p: number, s0: number, touched: boolean): boolean {
  switch (params.template) {
    case 'touch':
      return touched || (params.direction === 'up' ? p >= params.lineCents / 100 : p <= params.lineCents / 100);
    case 'above-below':
      return params.side === 'above' ? p >= params.lineCents / 100 : p < params.lineCents / 100;
    case 'range':
      return p >= params.lowCents / 100 && p <= params.highCents / 100;
    case 'big-move':
      return touched || Math.abs(p / s0 - 1) >= params.moveBps / 10_000;
    case 'moonshot': {
      const line = params.moveBps !== undefined ? s0 * (1 + params.moveBps / 10_000) : params.lineCents / 100;
      return p >= line;
    }
    default:
      return false;
  }
}

export function PriceTrail({ params, series, from, start, deadline, now, startPrices, state = 'live', height = 260, label, sides }: PriceTrailProps) {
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
  const pts = symbols.map((s) => (series[s] ?? []).filter(([t]) => t >= from));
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

  const narrow = w < 520;
  const padL = 8;
  const padR = narrow ? 64 : 96;
  const padT = 18;
  const padB = 26;
  const end = deadline + (deadline - from) * 0.05;
  const X = (t: number) => padL + ((t - from) / (end - from)) * (w - padL - padR);
  const Y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
  const wallX = X(deadline);
  const P = (t: number, v: number) => `${X(t).toFixed(1)} ${Y(v).toFixed(1)}`;

  // Segments: [path, colour]. Before the bet starts the trail is plain light.
  const NEUTRAL = 'var(--text-2)';
  const segs: Array<{ d: string; color: string; key: string }> = [];
  const heads: Array<{ x: number; y: number; text: string; color: string; key: string }> = [];
  if (pair) {
    pts.forEach((arr, i) => {
      if (arr.length === 0) return;
      const color = sides ? (i === 0 ? sides.yes : sides.no) : NEUTRAL;
      segs.push({ key: `p${i}`, color, d: arr.map(([t, p], k) => `${k === 0 ? 'M' : 'L'}${P(t, value(i, p))}`).join('') });
      const last = arr.at(-1)!;
      heads.push({ key: `h${i}`, x: X(last[0]), y: Y(value(i, last[1])), text: `${assetLabel(symbols[i]!)} ${pctText(value(i, last[1]))}`, color });
    });
  } else {
    const arr = pts[0] ?? [];
    const s0 = base[0]!;
    let touched = false;
    let cur: { color: string; pts: string[] } | null = null;
    let prev: string | null = null;
    arr.forEach(([t, p], k) => {
      let color = NEUTRAL;
      if (sides && start !== undefined && t >= start) {
        const leads = offererLeads(params, p, s0, touched);
        if ((params.template === 'touch' || params.template === 'big-move') && leads) touched = true;
        color = leads ? sides.yes : sides.no;
      }
      const pt = P(t, p);
      if (!cur || cur.color !== color) {
        if (cur) segs.push({ key: `s${k}`, color: cur.color, d: `M${cur.pts.join('L')}` });
        cur = { color, pts: prev ? [prev, pt] : [pt] };
      } else cur.pts.push(pt);
      prev = pt;
    });
    if (cur) segs.push({ key: 'last', color: (cur as { color: string }).color, d: `M${(cur as { pts: string[] }).pts.join('L')}` });
    const last = arr.at(-1);
    if (last) heads.push({ key: 'h', x: X(last[0]), y: Y(last[1]), text: formatPrice(symbols[0]!, last[1]), color: segs.at(-1)?.color ?? NEUTRAL });
  }

  // Two head labels (head-to-head) that would sit on top of each other: one goes above its head, one below.
  const labelDy = heads.map(() => -9);
  if (heads.length === 2 && Math.abs(heads[0]!.y - heads[1]!.y) < 16) {
    const upper = heads[0]!.y <= heads[1]!.y ? 0 : 1;
    labelDy[1 - upper] = 16;
  }

  const ticks = 4;
  const grid = Array.from({ length: ticks + 1 }, (_, k) => lo + ((hi - lo) * k) / ticks);
  const fmt = (v: number) => (pair ? pctText(v) : formatPrice(symbols[0]!, v));
  const soon = deadline - now < 5 * 60_000 && deadline > now;

  return (
    <figure className="price-trail" data-state={state}>
      <svg ref={ref} viewBox={`0 0 ${w} ${height}`} height={height} role="img" aria-label={label}>
        <defs>
          <filter id={`${gid}-glow`} x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="3" />
          </filter>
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
              <rect x={padL} y={Y(g.y2!)} width={Math.max(0, wallX - padL)} height={Math.max(1, Y(g.y1) - Y(g.y2!))} />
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
        <g className="pt-wall" data-soon={soon}>
          <rect x={wallX - 1} y={padT - 8} width={2} height={height - padT - padB + 8} />
          {Array.from({ length: Math.floor((height - padT - padB) / 14) }, (_, k) => (
            <rect key={k} className="pt-wall-cell" x={wallX + 3} y={padT + k * 14} width={5} height={10} />
          ))}
          <text x={wallX - 6} y={height - 8} textAnchor="end">
            deadline
          </text>
        </g>
        <g filter={`url(#${gid}-glow)`} className="pt-glow">
          {segs.map((s) => (
            <path key={s.key} d={s.d} stroke={s.color} />
          ))}
        </g>
        {segs.map((s) => (
          <path key={s.key} className="pt-path" d={s.d} stroke={s.color} />
        ))}
        {heads.map((h, i) => (
          <g key={h.key} className="pt-head">
            <rect x={h.x - 7} y={h.y - 2.5} width={10} height={5} rx={2.5} fill={h.color} />
            <text x={Math.min(h.x + 8, wallX - 4)} y={h.y + labelDy[i]!} textAnchor={h.x + 90 > wallX ? 'end' : 'start'} fill={h.color}>
              {h.text}
            </text>
          </g>
        ))}
      </svg>
    </figure>
  );
}
