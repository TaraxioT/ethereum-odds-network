// One shared WebSocket to /ws for the whole app. Components subscribe to
// appended events; on (re)connect or a log reset every subscriber is told to
// reload from REST (there is no catch-up protocol over the socket).

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { EventEnvelope } from '../../core/events';

export type LiveStatus = 'connecting' | 'live' | 'offline';

/** `null` means "resync from REST" (connected, reconnected or the log was reset). */
type Listener = (event: EventEnvelope | null) => void;

const listeners = new Set<Listener>();
const statusListeners = new Set<() => void>();
let status: LiveStatus = 'connecting';
let socket: WebSocket | null = null;
let retry = 0;
let pingTimer: ReturnType<typeof setInterval> | undefined;
let started = false;

function setStatus(next: LiveStatus) {
  if (status === next) return;
  status = next;
  for (const l of statusListeners) l();
}

function emit(event: EventEnvelope | null) {
  for (const l of listeners) l(event);
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  socket = ws;
  setStatus('connecting');
  ws.addEventListener('open', () => {
    retry = 0;
    setStatus('live');
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, 25_000);
  });
  ws.addEventListener('message', (m) => {
    if (typeof m.data !== 'string' || m.data === 'pong') return;
    try {
      const msg = JSON.parse(m.data) as EventEnvelope | { hello: unknown } | { reset: unknown };
      if ('hello' in msg || 'reset' in msg) emit(null);
      else emit(msg);
    } catch {
      // ignore malformed frames
    }
  });
  ws.addEventListener('close', () => {
    clearInterval(pingTimer);
    if (socket !== ws) return;
    setStatus('offline');
    const delay = Math.min(10_000, 500 * 2 ** retry++);
    setTimeout(connect, delay);
  });
  ws.addEventListener('error', () => ws.close());
}

function ensureStarted() {
  if (started || typeof window === 'undefined') return;
  started = true;
  connect();
}

export function subscribe(listener: Listener): () => void {
  ensureStarted();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLiveStatus(): LiveStatus {
  ensureStarted();
  return useSyncExternalStore(
    (cb) => {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    () => status,
  );
}

/** The most recent events appended while this component has been mounted, newest first. */
export function useFreshEvents(max = 40): EventEnvelope[] {
  const [events, setEvents] = useState<EventEnvelope[]>([]);
  useEffect(
    () =>
      subscribe((e) => {
        if (e) setEvents((prev) => [e, ...prev.filter((p) => p.seq !== e.seq)].slice(0, max));
      }),
    [max],
  );
  return events;
}
