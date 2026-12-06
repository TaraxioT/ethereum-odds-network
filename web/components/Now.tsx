// What is happening now (D64), in real numbers: open odds, live bets, the next
// settlement and the agents thinking. An agent that just woke reads as
// "targets is reading maya's odds…" until its next thought or action (Plan 08 E,
// `agent.woke`). Home shows it as one mono line under the chips; from 1080px the
// rail shows it as a small block above the Wire.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { BoardResponse } from '../../core/api';
import type { EventEnvelope } from '../../core/events';
import { nameText } from '../lib/names';
import { useLive } from '../lib/api';
import { useFreshEvents } from '../lib/live';
import { formatAgo, formatLeft, useNow } from '../lib/time';
import { kindIn, readingAgents, readingThing, thinkingAgents } from './cards/data';
import { RowName } from './cards/rows';
import { IdentityDisc } from './IdentityDisc';

export interface DeskStatus {
  open: number;
  live: number;
  /** The soonest deadline of a live bet still to come. */
  next: number | null;
  thinking: string[];
  /** Agents that woke and are reading something, newest first: "maya's odds". */
  reading: { agent: string; what: string }[];
  /** Who posted odds last, and when. */
  last: { name: string; at: number } | null;
}

export function deskStatus(board: BoardResponse, thinking: Set<string>, now: number, events: EventEnvelope[] = []): DeskStatus {
  const open = board.offers.filter((o) => o.status === 'open' && o.expiresAt > now).length;
  const live = board.bets.filter((b) => b.status === 'live');
  const next = live.map((b) => b.deadline).filter((d) => d > now).sort((a, b) => a - b)[0] ?? null;
  let last: DeskStatus['last'] = null;
  for (const o of [...board.offers, ...board.bets.map((b) => b.offer)]) if (!last || o.createdAt > last.at) last = { name: o.offerer.ensName, at: o.createdAt };
  const reading = readingAgents(events, now).map((r) => ({ agent: r.agent, what: readingThing(r, board.offers, board.bets) }));
  const busy = new Set(reading.map((r) => r.agent));
  return { open, live: live.length, next, thinking: [...thinking].filter((n) => !busy.has(n)), reading, last };
}

/** "targets is reading maya's odds…", plus "and 2 more are reading" when several woke at once. */
export function readingText(reading: DeskStatus['reading']): string | null {
  const [first, ...rest] = reading;
  if (!first) return null;
  return `${nameText(first.agent)} is reading ${first.what}…${rest.length ? ` (${rest.length} more reading)` : ''}`;
}

/** "touch is thinking…", "touch and pairs are thinking…", "touch, pairs and 2 more are thinking…". */
export function thinkingText(names: string[]): string | null {
  const s = names.map(nameText);
  if (s.length === 0) return null;
  if (s.length === 1) return `${s[0]} is thinking…`;
  if (s.length === 2) return `${s[0]} and ${s[1]} are thinking…`;
  return `${s[0]}, ${s[1]} and ${s.length - 2} more are thinking…`;
}

function counts(st: DeskStatus, now: number): string {
  const parts = [`${st.open} open`, `${st.live} live`];
  if (st.next !== null) parts.push(`next settles in ${formatLeft(st.next - now)}`);
  return parts.join(' · ');
}

/** Home: one 13px mono row under the chips. `lead` goes first (the live-updates dot). */
export function StatusLine({ status: st, now, lead }: { status: DeskStatus; now: number; lead?: ReactNode }) {
  const thinking = [readingText(st.reading), thinkingText(st.thinking)].filter(Boolean).join(' · ') || null;
  const empty = st.open === 0;
  return (
    <p className="home-status num" data-state={empty ? 'empty' : 'open'} data-open={st.open} data-live={st.live}>
      {lead}
      <span className="home-status-text">
        {empty ? (
          <>
            No open odds right now.
            {st.last ? ` ${nameText(st.last.name)} last posted ${formatAgo(st.last.at, now)}.` : ''}
          </>
        ) : (
          counts(st, now)
        )}
      </span>
      {thinking && (
        <span className="home-status-thinking" data-state={st.reading.length ? 'reading' : 'thinking'}>
          {thinking}
        </span>
      )}
    </p>
  );
}

function useWide(query = '(min-width: 1080px)'): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setWide(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return wide;
}

/** The rail's "Now" block (1080px and up only; phones never load it). */
export function NowBlock() {
  const wide = useWide();
  const board = useLive<BoardResponse>(wide ? '/api/offers' : null, 30_000);
  const fresh = useFreshEvents(60);
  const now = useNow();
  const tick = now - (now % 2_000);
  const thinking = useMemo(() => thinkingAgents(fresh, tick), [fresh, tick]);
  if (!wide || board.state !== 'ready') return null;
  const st = deskStatus(board.value, thinking, now, fresh);
  const people = board.value.people;
  return (
    <section className="now" aria-label="Now" data-state={st.open ? 'open' : 'empty'}>
      <h2 className="wire-head">Now</h2>
      <p className="now-counts num">
        {st.open} open · {st.live} live
      </p>
      <p className="now-next num">{st.next !== null ? `Next settles in ${formatLeft(st.next - now)}` : st.last ? `${nameText(st.last.name)} last posted ${formatAgo(st.last.at, now)}` : 'Nothing to settle'}</p>
      {st.thinking.length + st.reading.length > 0 && (
        <ul className="now-thinking">
          {st.reading.slice(0, 4).map((r) => (
            <li key={r.agent} data-state="reading">
              <IdentityDisc name={r.agent} kind={kindIn(people, r.agent, 'agent')} size={20} state="thinking" />
              <RowName name={r.agent} kind={kindIn(people, r.agent, 'agent')} />
              <span className="now-word">reading {r.what}…</span>
            </li>
          ))}
          {st.thinking.slice(0, Math.max(0, 4 - st.reading.length)).map((n) => (
            <li key={n}>
              <IdentityDisc name={n} kind={kindIn(people, n, 'agent')} size={20} state="thinking" />
              <RowName name={n} kind={kindIn(people, n, 'agent')} />
              <span className="now-word">thinking…</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
