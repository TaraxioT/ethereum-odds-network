// A shared one-second clock, corrected to the server's time.

import { useSyncExternalStore } from 'react';

let offset = 0;
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let current = Date.now();
const seen = new Set<number>();

/** Call with a server `now` from any API response to correct for clock skew. */
export function syncClock(serverNow: number): void {
  // A response is read once: effects that re-run on every render with the same
  // (now stale) server time must not drag the clock back.
  if (seen.has(serverNow)) return;
  seen.add(serverNow);
  if (seen.size > 200) seen.clear();
  const next = serverNow - Date.now();
  // Only move for real skew; ignore network jitter.
  if (Math.abs(next - offset) > 1_500) offset = next;
}

export function serverNow(): number {
  return Date.now() + offset;
}

function start() {
  if (timer) return;
  timer = setInterval(() => {
    current = serverNow();
    for (const s of subs) s();
  }, 1_000);
}

/** Re-renders once a second with the server-corrected time. */
export function useNow(): number {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      start();
      return () => {
        subs.delete(cb);
        if (subs.size === 0) {
          clearInterval(timer);
          timer = undefined;
        }
      };
    },
    () => current,
  );
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "52:07", "2h 14m", "1d 03h"; "settling" at zero. */
export function formatLeft(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s <= 0) return 'settling';
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  const x = s % 60;
  if (d) return `${d}d ${pad(h)}h`;
  if (h) return `${h}h ${pad(m)}m`;
  return `${pad(m)}:${pad(x)}`;
}

/** "4 min ago", "just now", "2 h ago". */
export function formatAgo(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 20) return 'just now';
  if (s < 90) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** "in 12 min" style, for spoken labels. */
export function formatInWords(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return 'in under a minute';
  if (m < 90) return `in ${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.round(m / 60);
  return `in ${h} hour${h === 1 ? '' : 's'}`;
}
