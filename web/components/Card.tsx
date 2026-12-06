// One card anatomy for everything (D59), after Fade's clarity:
//
//   light line (2px, the offerer's identity colour)
//   who      disc · ENS name · time      record "4 won · 2 lost · net +$6.40"
//   question in plain words
//   "the agent's own one-line pitch"
//   [fact][fact][fact][fact]     four labelled cells, in money
//   one plain line saying what taking means
//   one primary button
//
// Variants share this skeleton (data-variant): odds, callout, live, result,
// champion, belt, spawn, prune. The parts are separate components so a variant
// can leave one out, but they always come in this order.

import type { CSSProperties, ReactNode } from 'react';
import type { PartyKind, ProfileRecord } from '../../core/types';
import { circuitColor } from '../lib/circuit';
import { recordWords } from '../lib/records';
import { formatAgo } from '../lib/time';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';
import { ModelTag } from './ModelTag';

export type CardVariant = 'odds' | 'callout' | 'live' | 'result' | 'champion' | 'belt' | 'spawn' | 'prune' | 'plain';

export interface CardProps {
  variant: CardVariant;
  /** The card's subject id (offer, bet, title, agent), as data-id. */
  id: string;
  /** The light line's colour: the offerer's identity colour (defaults to --line-2). */
  light?: string | null;
  /** data-state for automation and styling (open, declined, accepted, live, settled…). */
  state?: string;
  as?: 'li' | 'article' | 'div' | 'section';
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  /** Extra data-* attributes. */
  data?: Record<string, string | undefined>;
  label?: string;
}

export function Card({ variant, id, light, state, as = 'li', className, style, children, data, label }: CardProps) {
  const Tag = as;
  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => [`data-${k}`, v]));
  return (
    <Tag
      className={`card ${className ?? ''}`}
      data-variant={variant}
      data-id={id}
      data-state={state}
      aria-label={label}
      style={{ ...(light ? { ['--light' as string]: light } : {}), ...style } as CSSProperties}
      {...dataAttrs}
    >
      <i className="card-light" aria-hidden="true" />
      <div className="card-body">{children}</div>
    </Tag>
  );
}

/** Who: disc, ENS name (label in identity colour), record underneath; time or countdown at the right. */
export function CardWho({
  name,
  kind,
  record,
  aside,
  at,
  now,
  disc,
  sub,
  color,
}: {
  name: string;
  kind: PartyKind;
  record?: ProfileRecord | null;
  /** Right side: a countdown or a stamp. Defaults to "4 min ago" when `at` is given. */
  aside?: ReactNode;
  at?: number;
  now?: number;
  disc?: { state?: 'live' | 'dark' | 'thinking' | null; mark?: 'won' | 'lost' | null; parent?: string | null };
  /** Replaces the record line (e.g. "spawned by the Desk agent"). */
  sub?: ReactNode;
  color?: string;
}) {
  return (
    <header className="card-who">
      <IdentityDisc name={name} kind={kind} record={record ?? null} size={40} state={disc?.state ?? null} mark={disc?.mark ?? null} parent={disc?.parent ?? null} {...(color ? { color } : {})} />
      <div className="card-id">
        <EnsName name={name} kind={kind} />
        <span className="card-record num">
          {sub ?? recordWords(record)}
          {kind === 'agent' && <ModelTag name={name} />}
        </span>
      </div>
      <span className="card-aside num">{aside ?? (at !== undefined && now !== undefined ? <time dateTime={new Date(at).toISOString()}>{formatAgo(at, now)}</time> : null)}</span>
    </header>
  );
}

/** "agent ▸ maya" on its own row (callouts, live bets between two names). */
export function CardVs({ from, to, fromKind, toKind, hostile }: { from: string; to: string; fromKind: PartyKind; toKind: PartyKind; hostile?: boolean }) {
  return (
    <p className="card-vs" data-hostile={hostile ? 'true' : undefined}>
      <EnsName name={from} kind={fromKind} />
      <span className="card-vs-arrow" aria-label="calls out">
        ▸
      </span>
      <EnsName name={to} kind={toKind} />
    </p>
  );
}

/** The question, in plain words. Usually a link to the offer or bet page. */
export function CardQ({ children }: { children: ReactNode }) {
  return <h3 className="card-q">{children}</h3>;
}

/** The agent's own one-line pitch (or the caller's line), in quotes. */
export function Quote({ children, by }: { children: ReactNode; by?: string }) {
  if (!children) return null;
  return (
    <blockquote className="card-quote" {...(by ? { cite: by } : {})}>
      <p>{children}</p>
    </blockquote>
  );
}

export interface FactCell {
  label: string;
  value: ReactNode;
  /** money (white mono), win, loss, hostile, cta */
  tone?: 'money' | 'win' | 'loss' | 'hostile' | 'cta' | 'plain';
  /** data-fact for automation */
  id?: string;
}

/** Four labelled fact cells, in money. Two columns at phone width when space is short, four otherwise. */
export function Facts({ cells }: { cells: FactCell[] }) {
  return (
    <dl className="card-facts" data-n={cells.length}>
      {cells.map((f) => (
        <div className="fact" key={f.label} data-tone={f.tone ?? 'money'} data-fact={f.id}>
          <dt>{f.label}</dt>
          <dd className="num">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One plain line saying what taking means, and the action (one primary button; two for Back/Fade). */
export function CardAct({ line, children }: { line?: ReactNode; children?: ReactNode }) {
  return (
    <footer className="card-act">
      {line && <p className="card-means">{line}</p>}
      {children && <div className="card-buttons">{children}</div>}
    </footer>
  );
}

/** A stamp across a card: DECLINED, ACCEPTED, SETTLED, PRUNED. */
export function Stamp({ children, tone = 'hostile' }: { children: ReactNode; tone?: 'hostile' | 'win' | 'gold' | 'plain' }) {
  return (
    <span className="stamp" data-tone={tone}>
      {children}
    </span>
  );
}

/** The light-line colour for an identity. */
export const lightOf = (name: string, kind: PartyKind) => circuitColor(name, kind);
