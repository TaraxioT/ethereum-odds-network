// The Wire (D59): the one aria-live region. It replaces both the visible
// announcer and the recogniser bar. It carries what the network writes (ENS
// record writes with previous → new, marks, title events, champions crowned,
// spawns, prunes, settlements) and the outcome of the viewer's own actions,
// one line each, newest on top. Each line holds the top for at least 2s
// (longer with ?pace=video) before the next one takes it. On phones it is a
// one-line strip under the top bar; at 1080px and wider it is the right rail.
//
// Automation reads `#announcer` (the list): its text contains every line shown.

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { EventEnvelope } from '../../core/events';
import { shortName } from '../../core/describe';
import { formatUsd } from '../../core/money';
import { circuitColor, kindOf } from '../lib/circuit';
import { subscribe } from '../lib/live';
import { wireHoldMs } from '../lib/pace';
import { formatAgo, useNow } from '../lib/time';

export const ANNOUNCER_ID = 'announcer';

/** ok and info: an action's outcome or progress; error: it failed; keeper: the network acted. */
export type Tone = 'ok' | 'error' | 'info' | 'keeper' | 'ens' | 'title' | 'hostile';

export interface WireLine {
  id: string;
  text: string;
  tone: Tone;
  at: number;
  /** Etherscan transaction, when the line is an on-chain write. */
  txHash?: string;
  /** The name the line is about (its colour marks the line). */
  who?: string;
  /** A previous → new diff (ENS record writes). */
  diff?: { key: string; before?: string; after: string };
}

type Push = (line: Omit<WireLine, 'id' | 'at'>) => void;
let push: Push | null = null;
const early: Array<Omit<WireLine, 'id' | 'at'>> = [];

function send(line: Omit<WireLine, 'id' | 'at'>) {
  if (push) push(line);
  else early.push(line);
}

/** An action's outcome (or progress, tone info), for people, screen readers and automation. */
export function announce(message: string, tone: Tone = 'ok'): void {
  send({ text: message, tone });
}

/** The network acted (a settlement, a lapse): a keeper line. */
export function recognise(message: string): void {
  send({ text: message, tone: 'keeper' });
}

// ---- events → lines --------------------------------------------------------------

/** "v1 bets=6 won=4 lost=2 net=+6.40" or "4-2" → "4 won, 2 lost". */
export function oddsRecordText(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const won = /won=(\d+)/.exec(value)?.[1];
  const lost = /lost=(\d+)/.exec(value)?.[1];
  if (won !== undefined && lost !== undefined) return `${won} won, ${lost} lost`;
  const m = /^(\d+)-(\d+)$/.exec(value.trim());
  if (m) return `${m[1]} won, ${m[2]} lost`;
  return value;
}

/** Turn a log event into a Wire line, or null when it isn't Wire news. */
export function lineFor(e: EventEnvelope): Omit<WireLine, 'id' | 'at'> | null {
  switch (e.type) {
    case 'record.written': {
      const d = e.data as typeof e.data & { previous?: string };
      const after = d.key === 'odds-record' ? oddsRecordText(d.value)! : d.value;
      const before = d.key === 'odds-record' ? oddsRecordText(d.previous) : d.previous;
      return {
        text: `${d.name} ${d.key} ${before ? `${before} → ` : '→ '}${after}`,
        tone: 'ens',
        who: d.name,
        diff: { key: d.key, ...(before ? { before } : {}), after },
        ...(d.txHash ? { txHash: d.txHash } : {}),
      };
    }
    case 'mark.written':
      return { text: `marked-by ${shortName(e.data.mark.by)} written on ${shortName(e.data.mark.on)}`, tone: 'hostile', who: e.data.mark.by, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'title.won':
      return { text: `${shortName(e.data.holder)} took ${shortName(e.data.title)}${e.data.from ? ` from ${shortName(e.data.from)}` : ''}`, tone: 'title', who: e.data.holder, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'title.defended':
      return { text: `${shortName(e.data.holder)} defended ${shortName(e.data.title)}: defences ${e.data.defences - 1} → ${e.data.defences}`, tone: 'title', who: e.data.holder, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'title.lapsed':
      return { text: `${shortName(e.data.title)} lapsed: ${shortName(e.data.holder)} did not defend it`, tone: 'hostile', who: e.data.holder, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'champion.crowned':
      return { text: `${shortName(e.data.champion.holder)} crowned: ${e.data.champion.name}, a permanent name`, tone: 'title', who: e.data.champion.holder, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'agent.spawned':
      return { text: `${shortName(e.data.parent)} spawned ${e.data.agent}`, tone: 'ok', who: e.data.agent };
    case 'agent.pruned':
      return { text: `${shortName(e.data.agent)} pruned: name not renewed, left to expire`, tone: 'hostile', who: e.data.agent };
    case 'bet.settled':
      return { text: `Settled ${e.data.betId}: paid ${formatUsd(e.data.payout)} to the ${e.data.outcome}`, tone: 'keeper', ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'bet.refunded':
      return { text: `Refunded ${e.data.betId}: ${e.data.reason}`, tone: 'keeper' };
    default:
      return null;
  }
}

// ---- the component ---------------------------------------------------------------

const MAX_LINES = 12;
/** Network lines waiting for their turn; older ones are dropped in a burst. */
const MAX_WAITING = 6;
/** An outcome of the viewer's own action (announce), as opposed to a line from the event log. */
const isOutcome = (l: WireLine) => l.tone === 'ok' || l.tone === 'error';
const ETHERSCAN = 'https://sepolia.etherscan.io/tx/';

export function Wire() {
  const [lines, setLines] = useState<WireLine[]>([]);
  const queue = useRef<WireLine[]>([]);
  const lastShown = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const n = useRef(0);
  const now = useNow();

  useEffect(() => {
    const drain = () => {
      clearTimeout(timer.current);
      const next = queue.current[0];
      if (!next) return;
      const wait = lastShown.current + wireHoldMs() - Date.now();
      if (wait > 0) {
        timer.current = setTimeout(drain, wait);
        return;
      }
      queue.current.shift();
      lastShown.current = Date.now();
      setLines((prev) => [{ ...next, at: Date.now() }, ...prev].slice(0, MAX_LINES));
      if (queue.current.length) timer.current = setTimeout(drain, wireHoldMs());
    };
    push = (line) => {
      const l: WireLine = { ...line, id: `w${++n.current}`, at: Date.now() };
      // Progress lines of one action replace each other in place: no queue, no hold.
      if (l.tone === 'info') {
        setLines((prev) => (prev[0]?.tone === 'info' && queue.current.length === 0 ? [{ ...l }, ...prev.slice(1)] : [l, ...prev].slice(0, MAX_LINES)));
        return;
      }
      const q = queue.current;
      if (isOutcome(l)) {
        // The viewer's own outcome goes ahead of the network's lines (after earlier outcomes).
        const at = q.findIndex((x) => !isOutcome(x));
        if (at < 0) q.push(l);
        else q.splice(at, 0, l);
      } else {
        q.push(l);
        // A burst of network lines: keep the newest few, drop the oldest waiting ones.
        let network = q.filter((x) => !isOutcome(x)).length;
        for (let i = 0; network > MAX_WAITING && i < q.length; ) {
          if (!isOutcome(q[i]!)) {
            q.splice(i, 1);
            network--;
          } else i++;
        }
      }
      drain();
    };
    for (const l of early.splice(0)) push(l);
    const seen = new Set<number>();
    const unsub = subscribe((e) => {
      if (!e || seen.has(e.seq)) return;
      seen.add(e.seq);
      const line = lineFor(e);
      if (line) push?.(line);
    });
    return () => {
      push = null;
      unsub();
      clearTimeout(timer.current);
    };
  }, []);

  return (
    <aside className="wire" aria-label="The Wire: what the network just wrote" data-state={lines.length ? 'on' : 'idle'}>
      <h2 className="wire-head">The Wire</h2>
      <ol id={ANNOUNCER_ID} className="wire-lines" role="log" aria-live="polite" aria-atomic="false" aria-relevant="additions">
        {lines.length === 0 && <li className="wire-idle">Quiet. Records, titles, marks and settlements appear here as they are written.</li>}
        {lines.map((l, i) => (
          <li
            key={l.id}
            className="wire-line"
            data-tone={l.tone}
            data-fresh={i === 0 ? 'true' : undefined}
            style={l.who ? ({ ['--who' as string]: circuitColor(l.who, kindOf(l.who)) } as CSSProperties) : undefined}
          >
            <span className="wire-text">
              {l.diff ? (
                <>
                  <b className="wire-name">{l.who}</b> <code>{l.diff.key}</code> {l.diff.before && <span className="wire-before num">{l.diff.before}</span>} <span className="wire-arrow">→</span> <b className="wire-after num">{l.diff.after}</b>
                </>
              ) : (
                l.text
              )}
            </span>
            <span className="wire-meta num">
              {l.txHash && (
                <a href={`${ETHERSCAN}${l.txHash}`} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open transaction ${l.txHash.slice(0, 10)} on Etherscan`}>
                  tx {l.txHash.slice(2, 8)}
                </a>
              )}
              <time dateTime={new Date(l.at).toISOString()} aria-hidden="true">
                {formatAgo(l.at, now)}
              </time>
            </span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
