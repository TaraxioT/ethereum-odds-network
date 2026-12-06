// Where a price stands in a question (D81 price track and tug of war). Pure:
// it takes the question, live prices and, for a bet, the prices at its start.
//
//  - The track is the price axis cut into zones: the offerer's ground and the
//    taker's ground, with the line(s) as walls and the live price as a marker.
//  - The tug is one number: the offerer's share of the bar (0..1), more than
//    half while the offerer would win at this price.

import { assetLabel, formatLine, formatPrice } from '../../core/describe';
import type { OfferParams } from '../../core/types';

export type Side = 'offerer' | 'taker';

export interface Zone {
  side: Side;
  /** Width as a share of the track. */
  w: number;
}

export interface TrackModel {
  zones: Zone[];
  /** Lines, as text and position (0..1). */
  walls: Array<{ text: string; x: number }>;
  /** The live price's position (0..1); null when unknown. */
  x: number | null;
  /** What the marker says: "$1,387.50", "ETH ahead". */
  label: string;
  /** Whether the offerer would win at this price; null when it can't be told yet. */
  offererAhead: boolean | null;
  /** The offerer's share of the tug bar, 0.08..0.92. */
  share: number;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** The model for a question at the given prices. `start` holds a live bet's start prices (USD), by feed. */
export function trackModel(params: OfferParams, prices: Record<string, number>, start?: Record<string, number>): TrackModel | null {
  if (params.template === 'head-to-head') {
    const pa = prices[params.a];
    const pb = prices[params.b];
    const sa = start?.[params.a];
    const sb = start?.[params.b];
    if (!pa || !pb || !sa || !sb) {
      return { zones: [{ side: 'taker', w: 1 }, { side: 'offerer', w: 1 }], walls: [], x: 0.5, label: 'even so far', offererAhead: null, share: 0.5 };
    }
    const rel = pa / sa - pb / sb;
    const ahead = rel >= 0;
    return {
      zones: [{ side: 'taker', w: 1 }, { side: 'offerer', w: 1 }],
      walls: [],
      x: clamp(0.5 + rel * 70, 0.06, 0.94),
      label: `${assetLabel(ahead ? params.a : params.b)} ahead`,
      offererAhead: ahead,
      share: clamp(0.5 + rel * 90, 0.08, 0.92),
    };
  }

  const feed = params.feed;
  const p = prices[feed];
  if (!p) return null;
  const at = (v: number, min: number, max: number) => (v - min) / (max - min);
  const fmt = (v: number) => formatPrice(feed, v);

  /** One line: the offerer's ground above it (up) or below it. */
  const oneLine = (line: number, offererAbove: boolean, wallText: string): TrackModel => {
    const span = Math.max(Math.abs(p - line) * 1.8, line * 0.004);
    const min = line - span;
    const max = line + span;
    const k = at(line, min, max);
    const ahead = offererAbove ? p >= line : p < line;
    const depth = clamp(Math.abs(p - line) / span, 0, 1);
    return {
      zones: offererAbove ? [{ side: 'taker', w: k }, { side: 'offerer', w: 1 - k }] : [{ side: 'offerer', w: k }, { side: 'taker', w: 1 - k }],
      walls: [{ text: wallText, x: k }],
      x: clamp(at(p, min, max), 0.04, 0.96),
      label: fmt(p),
      offererAhead: ahead,
      share: clamp(0.5 + (ahead ? 1 : -1) * (0.08 + depth * 0.36), 0.08, 0.92),
    };
  };

  switch (params.template) {
    case 'above-below':
      return oneLine(params.lineCents / 100, params.side === 'above', formatLine(feed, params.lineCents));
    case 'touch':
      return oneLine(params.lineCents / 100, params.direction === 'up', formatLine(feed, params.lineCents));
    case 'moonshot': {
      const line = params.moveBps !== undefined ? (start?.[feed] ?? p) * (1 + params.moveBps / 10_000) : params.lineCents / 100;
      return oneLine(line, true, fmt(line));
    }
    case 'range': {
      const lo = params.lowCents / 100;
      const hi = params.highCents / 100;
      const w = hi - lo || 1;
      const min = Math.min(lo - w * 0.8, p - w * 0.2);
      const max = Math.max(hi + w * 0.8, p + w * 0.2);
      const inside = p >= lo && p <= hi;
      const depth = Math.min(p - lo, hi - p) / (w / 2);
      return {
        zones: [
          { side: 'taker', w: at(lo, min, max) },
          { side: 'offerer', w: at(hi, min, max) - at(lo, min, max) },
          { side: 'taker', w: 1 - at(hi, min, max) },
        ],
        walls: [
          { text: formatLine(feed, params.lowCents), x: at(lo, min, max) },
          { text: formatLine(feed, params.highCents), x: at(hi, min, max) },
        ],
        x: clamp(at(p, min, max), 0.04, 0.96),
        label: fmt(p),
        offererAhead: inside,
        share: clamp(0.5 + depth * 0.42, 0.08, 0.92),
      };
    }
    case 'big-move': {
      const base = start?.[feed] ?? p;
      const m = params.moveBps / 10_000;
      const lo = base * (1 - m);
      const hi = base * (1 + m);
      const w = hi - lo;
      const min = Math.min(lo - w * 0.5, p - w * 0.1);
      const max = Math.max(hi + w * 0.5, p + w * 0.1);
      const outside = p <= lo || p >= hi;
      const depth = Math.min(p - lo, hi - p) / (w / 2);
      return {
        zones: [
          { side: 'offerer', w: at(lo, min, max) },
          { side: 'taker', w: at(hi, min, max) - at(lo, min, max) },
          { side: 'offerer', w: 1 - at(hi, min, max) },
        ],
        walls: [
          { text: fmt(lo), x: at(lo, min, max) },
          { text: fmt(hi), x: at(hi, min, max) },
        ],
        x: clamp(at(p, min, max), 0.04, 0.96),
        label: fmt(p),
        offererAhead: outside,
        share: clamp(0.5 - depth * 0.42, 0.08, 0.92),
      };
    }
  }
}

/** A bet's start prices in USD, from its `startPrices` (cents). */
export function startUsd(startPrices: Record<string, number> | undefined): Record<string, number> | undefined {
  if (!startPrices) return undefined;
  return Object.fromEntries(Object.entries(startPrices).map(([k, v]) => [k, v / 100]));
}
