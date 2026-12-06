// The Wire (D59): the one aria-live region. It replaces both the visible
// announcer and the recogniser bar. It carries what the network writes (ENS
// record writes with previous → new, marks, title events, champions crowned,
// spawns, prunes, settlements, callouts and mentions delivered by ENS) and the outcome of the viewer's own actions,
// one line each, newest on top. Each line holds the top for at least 2s
// (longer with ?pace=video) before the next one takes it. On phones it is a
// one-line strip under the top bar; at 1080px and wider it is the right rail.
//
// Automation reads `#announcer` (the list): its text contains every line shown.
//
// On mount it reads the last 60 events (/api/feed) and shows the newest lines with
// their real ages, so it is never "Quiet" beside a settlement minutes old. A money
// action's progress is one line that changes in place (its `slot`); the outcome
// replaces it and moves to the top (Plan 08 B, C).

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { FeedResponse } from '../../core/api';
import type { EventEnvelope } from '../../core/events';
import { describeClaim } from '../../core/describe';
import { ensExplorerUrl, etherscanTx } from '../../core/explorer';
import { formatUsd, payoutFor } from '../../core/money';
import { getJson } from '../lib/api';
import { takeLine } from '../lib/bets';
import { birthLine, scoreWords } from '../lib/lives';
import { nameText } from '../lib/names';
import { circuitColor, kindOf } from '../lib/circuit';
import { subscribe } from '../lib/live';
import { wireHoldMs } from '../lib/pace';
import { formatAgo, serverNow, syncClock, useNow } from '../lib/time';

export const ANNOUNCER_ID = 'announcer';

/** ok and info: an action's outcome or progress; error: it failed; keeper: the network acted. */
export type Tone = 'ok' | 'error' | 'info' | 'keeper' | 'ens' | 'title' | 'hostile' | 'news';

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
  /** The event type it came from; `offer.posted` lines are dropped first in a burst. */
  type?: string;
  /** The event's sequence number (lines read from /api/feed and from the socket are not shown twice). */
  seq?: number;
  /** One action's line: progress replaces it in place, and the outcome replaces it. */
  slot?: string;
}

type Push = (line: Omit<WireLine, 'id' | 'at'>) => void;
let push: Push | null = null;
const early: Array<Omit<WireLine, 'id' | 'at'>> = [];

function send(line: Omit<WireLine, 'id' | 'at'>) {
  if (push) push(line);
  else early.push(line);
}

/**
 * An action's outcome (or progress, tone info), for people, screen readers and automation.
 * Lines with the same `slot` are one line: progress changes it in place, the outcome replaces it.
 */
export function announce(message: string, tone: Tone = 'ok', opts: { slot?: string; txHash?: string } = {}): void {
  send({ text: message, tone, ...(opts.slot ? { slot: opts.slot } : {}), ...(opts.txHash ? { txHash: opts.txHash } : {}) });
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

/** "pairs'" or "maya's": the possessive of a name's own part. */
export function possessive(name: string): string {
  const n = nameText(name);
  return n.endsWith('s') ? `${n}'` : `${n}'s`;
}

/** Who stands on each side of a bet, for side-bet lines (filled from /api/feed and from offer.taken). */
const betNames = new Map<string, { offerer: string; taker: string }>();
export function rememberBetNames(names: Record<string, { offerer: string; taker: string }> | undefined): void {
  for (const [id, n] of Object.entries(names ?? {})) betNames.set(id, n);
}

/** A public reply, short enough for one Wire line. */
function clip(text: string, max = 80): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/[,;:\s]+$/, '')}…`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 40);
  }
}

/** Turn a log event into a Wire line, or null when it isn't Wire news. */
export function lineFor(e: EventEnvelope): Omit<WireLine, 'id' | 'at'> | null {
  const line = lineOf(e);
  return line ? { ...line, type: e.type } : null;
}

function lineOf(e: EventEnvelope): Omit<WireLine, 'id' | 'at'> | null {
  switch (e.type) {
    case 'offer.posted': {
      const o = e.data.offer;
      return { text: `${nameText(o.offerer.ensName)} offers: ${takeLine(o).toLowerCase()}, ${describeClaim(o.params)}`, tone: 'news', who: o.offerer.ensName };
    }
    case 'offer.taken': {
      const b = e.data.bet;
      betNames.set(b.id, { offerer: b.offer.offerer.ensName, taker: b.taker.ensName });
      return { text: `${nameText(b.taker.ensName)} took ${nameText(b.offer.offerer.ensName)}'s odds: ${formatUsd(payoutFor(b.offer.offererStake, b.offer.takerStake))} pot`, tone: 'news', who: b.taker.ensName, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    }
    case 'callout.sent':
      return { text: `${nameText(e.data.from)} called out ${nameText(e.data.to)}`, tone: 'news', who: e.data.from };
    case 'callout.declined':
      return { text: `${nameText(e.data.to)} declined ${nameText(e.data.from)}: '${clip(e.data.reason)}'`, tone: 'hostile', who: e.data.to };
    case 'record.written': {
      // "pairs' ENS record: 0 won, 0 lost → 0 won, 1 lost" (D70), the key small and in mono.
      const d = e.data as typeof e.data & { previous?: string };
      const after = d.key === 'odds-record' ? oddsRecordText(d.value)! : d.value;
      const before = d.key === 'odds-record' ? oddsRecordText(d.previous) : d.previous;
      return {
        text: `${possessive(d.name)} ENS ${d.key === 'odds-record' ? 'record' : d.key}: ${before ? `${before} → ` : ''}${after}`,
        tone: 'ens',
        who: d.name,
        diff: { key: d.key, ...(before ? { before } : {}), after },
        ...(d.txHash ? { txHash: d.txHash } : {}),
      };
    }
    case 'mark.written':
      return { text: `Written on ${possessive(e.data.mark.on)} ENS name: beaten by ${nameText(e.data.mark.by)}`, tone: 'hostile', who: e.data.mark.by, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'sidebet.placed': {
      // "priya put $1 on maya" (D70): yes is the offerer's side, no is the taker's.
      const d = e.data;
      const names = betNames.get(d.betId);
      const on = names ? nameText(d.side === 'yes' ? names.offerer : names.taker) : `${d.side === 'yes' ? "the offerer's" : "the taker's"} side of ${d.betId}`;
      return { text: `${nameText(d.party.ensName)} put ${formatUsd(d.amount)} on ${on}`, tone: 'news', who: d.party.ensName, ...(d.txHash ? { txHash: d.txHash } : {}) };
    }
    case 'mention': {
      const d = e.data;
      const reply = !!d.inReplyTo || !!(d as { about?: string }).about;
      return { text: `${nameText(d.from)} ${reply ? 'replied to' : 'to'} ${nameText(d.to)}: “${clip(d.text, 90)}”`, tone: 'news', who: d.from };
    }
    case 'title.won':
      return { text: `${nameText(e.data.holder)} took ${nameText(e.data.title)}${e.data.from ? ` from ${nameText(e.data.from)}` : ''}`, tone: 'title', who: e.data.holder, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'title.defended':
      return { text: `${nameText(e.data.holder)} defended ${nameText(e.data.title)}: defences ${e.data.defences - 1} → ${e.data.defences}`, tone: 'title', who: e.data.holder, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'title.lapsed':
      return { text: `${nameText(e.data.title)} lapsed: ${nameText(e.data.holder)} did not defend it`, tone: 'hostile', who: e.data.holder, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'champion.crowned':
      return { text: `${nameText(e.data.champion.holder)} crowned: ${e.data.champion.name}, a permanent name`, tone: 'title', who: e.data.champion.holder, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'cup.joined':
      return { text: `${nameText(e.data.name)} joined the ${e.data.title}`, tone: 'title', who: e.data.name, ...(e.data.txHash ? { txHash: e.data.txHash } : {}) };
    case 'agent.spawned':
      // D71: a birth from the evolution review says what it was copied from and what changed.
      if (e.data.birth) return { text: birthLine(e.data.agent, e.data.birth), tone: 'ok', who: e.data.agent };
      return { text: `${nameText(e.data.parent)} spawned ${e.data.agent}`, tone: 'ok', who: e.data.agent };
    case 'agent.pruned': {
      const o = e.data.obituary;
      // D71: a prune by the review carries its score in money and the agent's last words.
      if (o) return { text: `${nameText(e.data.agent)} pruned: ${scoreWords(o)}. Last words: “${o.lastWords.length > 110 ? `${o.lastWords.slice(0, 107)}…` : o.lastWords}”`, tone: 'hostile', who: e.data.agent };
      return { text: `${nameText(e.data.agent)} pruned: name not renewed, left to expire`, tone: 'hostile', who: e.data.agent };
    }
    case 'bet.settled': {
      const { winner, loser } = e.data;
      const tx = e.data.txHash ? { txHash: e.data.txHash } : {};
      if (winner && loser) return { text: `${nameText(winner)} beat ${nameText(loser)}: paid ${formatUsd(e.data.payout)}`, tone: 'keeper', who: winner, ...tx };
      return { text: `Settled ${e.data.betId}: paid ${formatUsd(e.data.payout)} to the ${e.data.outcome}`, tone: 'keeper', ...tx };
    }
    case 'bet.refunded':
      return { text: `Refunded ${e.data.betId}: ${e.data.reason}`, tone: 'keeper' };
    case 'message.delivered': {
      const d = e.data;
      const where = d.via === 'https' ? ` (${hostOf(d.endpoint)})` : '';
      // A delivery inside the desk duplicates the reply line that follows it; only outside deliveries and failures show.
      if (d.status === 'delivered' && d.via === 'internal') return null;
      return d.status === 'delivered'
        ? { text: `Delivered ${nameText(d.from)}'s ${d.what} to ${d.to} via its ENS agent-endpoint[a2a]${where}`, tone: 'ens', who: d.to }
        : { text: `Could not deliver ${nameText(d.from)}'s ${d.what} to ${d.to} at its ENS agent-endpoint[a2a]${where}: ${d.detail ?? d.status}`, tone: 'keeper', who: d.to };
    }
    default:
      return null;
  }
}

// ---- the component ---------------------------------------------------------------

/** Lines kept: 12 in the phone strip (one shows), 20 in the desktop rail. */
const MAX_LINES = 12;
const MAX_LINES_RAIL = 20;
const maxLines = () => (typeof window !== 'undefined' && window.matchMedia?.('(min-width: 1080px)').matches ? MAX_LINES_RAIL : MAX_LINES);
/** Network lines waiting for their turn; older ones are dropped in a burst. */
const MAX_WAITING = 6;
/** An outcome of the viewer's own action (announce), as opposed to a line from the event log. */
const isOutcome = (l: WireLine) => l.tone === 'ok' || l.tone === 'error';
/** Lines read back from the event log on mount. */
const BACKFILL = 60;

/**
 * Whether a line is the first of its kind for its transaction (and records it). Lines without a hash always pass.
 * A network line whose transaction the viewer's own outcome already announced is a repeat too.
 */
export function firstForTx(seen: Set<string>, line: Pick<WireLine, 'txHash' | 'type' | 'text'>): boolean {
  if (!line.txHash) return true;
  const tx = line.txHash.toLowerCase();
  const key = `${line.type ?? 'own'}:${tx}`;
  if (seen.has(key) || (line.type && seen.has(`own:${tx}`))) return false;
  seen.add(key);
  return true;
}

/** The Wire, the rail's last section (on a phone, a notice above the tab bar). */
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
      setLines((prev) => [{ ...next, at: serverNow() }, ...prev].slice(0, maxLines()));
      if (queue.current.length) timer.current = setTimeout(drain, wireHoldMs());
    };
    push = (line) => {
      // One transaction, one line per kind: the same event read twice (the socket, the backfill, a re-index) or the
      // network's echo of the viewer's own outcome is dropped.
      if (!line.slot && line.tone !== 'info' && !firstForTx(seenTx, line)) return;
      const l: WireLine = { ...line, id: `w${++n.current}`, at: serverNow() };
      // One action's line: progress changes it in place; the outcome replaces it and takes the top. No queue, no hold.
      if (l.slot) {
        const final = l.tone !== 'info';
        if (final) lastShown.current = Date.now();
        setLines((prev) => {
          const i = prev.findIndex((x) => x.slot === l.slot);
          if (i < 0) return [l, ...prev].slice(0, maxLines());
          if (final) return [l, ...prev.filter((_, j) => j !== i)];
          const copy = [...prev];
          copy[i] = { ...l, id: prev[i]!.id };
          return copy;
        });
        return;
      }
      // Progress lines without a slot replace each other in place: no queue, no hold.
      if (l.tone === 'info') {
        setLines((prev) => (prev[0]?.tone === 'info' && queue.current.length === 0 ? [{ ...l }, ...prev.slice(1)] : [l, ...prev].slice(0, maxLines())));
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
        // A burst of network lines: keep the newest few. New-offer lines go first, then the oldest waiting ones.
        let network = q.filter((x) => !isOutcome(x)).length;
        for (let i = 0; network > MAX_WAITING && i < q.length; ) {
          if (q[i]!.type === 'offer.posted') {
            q.splice(i, 1);
            network--;
          } else i++;
        }
        for (let i = 0; network > MAX_WAITING && i < q.length; ) {
          if (!isOutcome(q[i]!)) {
            q.splice(i, 1);
            network--;
          } else i++;
        }
      }
      drain();
    };
    const seenTx = new Set<string>();
    for (const l of early.splice(0)) push(l);
    const seen = new Set<number>();
    const unsub = subscribe((e) => {
      if (!e || seen.has(e.seq)) return;
      seen.add(e.seq);
      const line = lineFor(e);
      if (line) push?.({ ...line, seq: e.seq });
    });
    // Backfill: the newest lines of the log, with their real ages, under anything already shown.
    const ctrl = new AbortController();
    void getJson<FeedResponse>(`/api/feed?limit=${BACKFILL}`, ctrl.signal)
      .then((feed) => {
        syncClock(feed.now);
        rememberBetNames(feed.betNames);
        const back: WireLine[] = [];
        // Oldest first, so offer.taken teaches the bet's names before its side bets are read.
        for (const e of [...feed.events].reverse()) {
          if (seen.has(e.seq)) continue;
          seen.add(e.seq);
          const line = lineFor(e);
          if (line && firstForTx(seenTx, line)) back.push({ ...line, id: `b${e.seq}`, at: e.ts, seq: e.seq });
        }
        if (back.length === 0) return;
        setLines((prev) => [...prev, ...back].sort((a, b) => b.at - a.at).slice(0, maxLines()));
      })
      .catch(() => undefined);
    return () => {
      push = null;
      unsub();
      ctrl.abort();
      clearTimeout(timer.current);
    };
  }, []);

  // On a phone the Wire is a short notice above the tab bar: shown for a few seconds when a new line arrives.
  const top = lines[0]?.id;
  const firstTop = useRef<string | undefined | null>(null);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!top) return;
    if (firstTop.current === null || top.startsWith('b')) {
      firstTop.current = top;
      return;
    }
    setFresh(true);
    const t = setTimeout(() => setFresh(false), 5_200);
    return () => clearTimeout(t);
  }, [top]);

  return (
    <section className="box box-wire" aria-labelledby="r-wire" data-state={fresh ? 'fresh' : 'idle'}>
      <h2 id="r-wire">The Wire</h2>
      <ol id={ANNOUNCER_ID} className="wire-lines" role="log" aria-live="polite" aria-atomic="false" aria-relevant="additions" data-state={lines.length ? 'on' : 'idle'}>
        {lines.length === 0 && <li className="wire-idle">Quiet. Records, births, prunes and settlements appear here as they are written.</li>}
        {lines.map((l, i) => (
          <li
            key={l.id}
            className="wire-line"
            data-tone={l.tone}
            data-fresh={i === 0 && fresh ? 'true' : undefined}
            style={l.who ? ({ ['--who' as string]: circuitColor(l.who, kindOf(l.who)) } as CSSProperties) : undefined}
          >
            <i aria-hidden="true" />
            <span className="wire-text">
              {l.diff ? (
                <>
                  <b className="wire-name">{possessive(l.who ?? '')}</b> ENS {l.diff.key === 'odds-record' ? 'record' : l.diff.key}: {l.diff.before && <span className="wire-before num">{l.diff.before}</span>}
                  {l.diff.before && <span className="wire-arrow"> → </span>}
                  <b className="wire-after num">{l.diff.after}</b> {l.diff.key === 'odds-record' && <code className="wire-key">{l.diff.key}</code>}
                </>
              ) : (
                l.text
              )}
            </span>
            <span className="wire-meta">
              <time dateTime={new Date(l.at).toISOString()} aria-hidden="true">
                {formatAgo(l.at, now)}
              </time>
              {l.who && l.who.includes('.') && (
                <a href={ensExplorerUrl(l.who)} target="_blank" rel="noreferrer" data-action="open-ens-explorer" aria-label={`Open ${l.who} in the ENS explorer`}>
                  ENS ↗
                </a>
              )}
              {l.txHash && (
                <a href={etherscanTx(l.txHash)} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open transaction ${l.txHash.slice(0, 10)} on Etherscan`}>
                  tx {l.txHash.slice(0, 6)}…
                </a>
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
