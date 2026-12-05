// Plain-English text for questions, prices and templates, shared by the web
// app, the Worker (announcements, agent reasons) and later MCP answers.

import { FEEDS } from './feeds';
import type { OfferParams, TemplateId } from './types';

export interface TemplateInfo {
  id: TemplateId;
  name: string;
  /** One line on what the offerer claims. */
  blurb: string;
  /** A live example question. */
  example: string;
}

export const TEMPLATES: readonly TemplateInfo[] = [
  { id: 'head-to-head', name: 'Head-to-head', blurb: 'One asset does better than another from now to the deadline.', example: 'SOL beats ETH over the next 60 minutes' },
  { id: 'touch', name: 'Touch', blurb: 'The price reaches a line at any moment before the deadline.', example: 'BTC touches $44,200 in the next 3 hours' },
  { id: 'big-move', name: 'Big move', blurb: 'The price moves this much either way before the deadline.', example: 'ETH moves 2% either way in the next 30 minutes' },
  { id: 'above-below', name: 'Above or below', blurb: 'The price is on one side of a line at the deadline.', example: 'ETH at or above $1,400 at 18:00 UTC' },
  { id: 'range', name: 'Range', blurb: 'The price ends between two lines.', example: 'ETH ends between $1,360 and $1,400' },
  { id: 'moonshot', name: 'Moonshot', blurb: 'A far line: stake a little to win a lot.', example: 'DOGE up 10% today' },
];

export function templateName(id: TemplateId): string {
  return TEMPLATES.find((t) => t.id === id)?.name ?? id;
}

/** Short label for a feed symbol: "ETH/USD" -> "ETH", "XAU/USD" -> "Gold". */
export function assetLabel(symbol: string): string {
  return FEEDS.find((f) => f.symbol === symbol)?.label ?? symbol.split('/')[0] ?? symbol;
}

/** Format a price in the feed's natural unit: "$43,788", "$55.39", "$0.0448", "1.0828". */
export function formatPrice(symbol: string, value: number): string {
  if (symbol === 'EUR/USD') return value.toFixed(4);
  if (symbol === 'USD/JPY') return `¥${value.toFixed(2)}`;
  const abs = Math.abs(value);
  let digits = 2;
  if (abs >= 1_000) digits = 0;
  else if (abs < 1) digits = 4;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** A line stored in cents, formatted for its feed. */
export function formatLine(symbol: string, cents: number): string {
  const v = cents / 100;
  if (symbol === 'EUR/USD') return v.toFixed(2);
  if (symbol === 'USD/JPY') return `¥${v.toFixed(2)}`;
  if (Math.abs(v) >= 1_000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "18:00 UTC" for today, "Sun 18:00 UTC" further out. */
export function formatDeadline(ms: number, now: number): string {
  const d = new Date(ms);
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  const sameDay = new Date(now).toISOString().slice(0, 10) === d.toISOString().slice(0, 10);
  if (sameDay) return hm;
  return `${d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })} ${hm}`;
}

function pct(bps: number): string {
  const v = bps / 100;
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
}

/** The question, phrased as the offerer's claim: "SOL beats ETH by 19:12 UTC". */
export function describeQuestion(params: OfferParams, deadline: number, now: number): string {
  const when = formatDeadline(deadline, now);
  switch (params.template) {
    case 'head-to-head':
      return `${assetLabel(params.a)} beats ${assetLabel(params.b)} by ${when}`;
    case 'touch':
      return params.direction === 'up'
        ? `${assetLabel(params.feed)} touches ${formatLine(params.feed, params.lineCents)} before ${when}`
        : `${assetLabel(params.feed)} dips to ${formatLine(params.feed, params.lineCents)} before ${when}`;
    case 'big-move':
      return `${assetLabel(params.feed)} moves ${pct(params.moveBps)} either way before ${when}`;
    case 'above-below':
      return params.side === 'above'
        ? `${assetLabel(params.feed)} at or above ${formatLine(params.feed, params.lineCents)} at ${when}`
        : `${assetLabel(params.feed)} below ${formatLine(params.feed, params.lineCents)} at ${when}`;
    case 'range':
      return `${assetLabel(params.feed)} between ${formatLine(params.feed, params.lowCents)} and ${formatLine(params.feed, params.highCents)} at ${when}`;
    case 'moonshot':
      return params.moveBps !== undefined
        ? `${assetLabel(params.feed)} up ${pct(params.moveBps)} by ${when}`
        : `${assetLabel(params.feed)} at or above ${formatLine(params.feed, params.lineCents)} at ${when}`;
  }
}

/** The offerer's claim without its time: "BTC at or above $43,800". */
export function describeClaim(params: OfferParams): string {
  return describeQuestion(params, 0, 0).replace(/ (by|before|at) [^ ]+ UTC$/, '').replace(/ (by|before|at) \w{3} [^ ]+ UTC$/, '');
}

/** The taker's side, phrased plainly: "No: SOL doesn't beat ETH". */
export function describeOtherSide(params: OfferParams): string {
  switch (params.template) {
    case 'head-to-head':
      return `${assetLabel(params.b)} keeps up with ${assetLabel(params.a)}`;
    case 'touch':
      return `${assetLabel(params.feed)} never reaches ${formatLine(params.feed, params.lineCents)}`;
    case 'big-move':
      return `${assetLabel(params.feed)} stays inside the bands`;
    case 'above-below':
      return params.side === 'above'
        ? `${assetLabel(params.feed)} ends below ${formatLine(params.feed, params.lineCents)}`
        : `${assetLabel(params.feed)} ends at or above ${formatLine(params.feed, params.lineCents)}`;
    case 'range':
      return `${assetLabel(params.feed)} ends outside the range`;
    case 'moonshot':
      return `${assetLabel(params.feed)} falls short`;
  }
}

/** The first label of an ENS name: "maya.odds-zzcvgh.eth" -> "maya". */
export function shortName(ens: string): string {
  return ens.split('.')[0] ?? ens;
}
