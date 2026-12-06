// Last-good snapshots for slow live reads (/api/grid, /api/fleet, /api/titles, /api/lineage).
//
// A read that depends on a busy Durable Object or on many chain calls must not
// hold a page on "Loading…". `snapshot()` serves a value younger than `fresh`
// straight away; otherwise it starts the live read and waits at most `wait` ms
// for it. If the live read is slower (or fails), the last good value is served
// and the read finishes in the background (ctx.waitUntil), refreshing the
// snapshot for the next request. Only the very first read, with nothing stored
// anywhere, waits for the live value.
//
// Values live in a per-isolate map and, so a cold isolate has something to
// serve, in a small table on the live EventLog Durable Object (`store`).

import { LIVE_LOG_NAME } from './durable/event-log';

export interface SnapshotStore {
  get(key: string): Promise<{ at: number; data: string } | null>;
  put(key: string, at: number, data: string): Promise<void>;
}

export interface SnapshotOptions {
  key: string;
  /** Serve a stored value younger than this without reading again (ms). */
  fresh: number;
  /** How long to wait for the live read before serving the last good value (ms). */
  wait: number;
  store?: SnapshotStore | null;
  /** Runs the background refresh past the response (ExecutionContext.waitUntil). */
  waitUntil?: (p: Promise<unknown>) => void;
  now?: () => number;
}

interface Entry {
  at: number;
  value: unknown;
}

const mem = new Map<string, Entry>();
const inflight = new Map<string, { started: number; p: Promise<unknown> }>();
/** A shared live read older than this is presumed dead (its request was cancelled) and replaced. */
const INFLIGHT_MAX_MS = 20_000;

/** Forget every snapshot held by this isolate (tests). */
export function clearSnapshots(): void {
  mem.clear();
  inflight.clear();
}

/** The value of `key`: fresh from memory, the live read if it answers within `wait`, else the last good value. */
export async function snapshot<T>(opts: SnapshotOptions, load: () => Promise<T>): Promise<T> {
  const now = opts.now ?? Date.now;
  let entry = mem.get(opts.key);
  if (!entry && opts.store) {
    const stored = await opts.store.get(opts.key).catch(() => null);
    if (stored) {
      try {
        entry = { at: stored.at, value: JSON.parse(stored.data) };
        mem.set(opts.key, entry);
      } catch {
        /* a corrupt row: read live */
      }
    }
  }
  if (entry && now() - entry.at < opts.fresh) return entry.value as T;

  const running = inflight.get(opts.key);
  let p = running && now() - running.started < INFLIGHT_MAX_MS ? (running.p as Promise<T>) : undefined;
  if (!p) {
    const mine: Promise<T> = (async () => {
      const value = await load();
      const at = now();
      mem.set(opts.key, { at, value });
      if (opts.store) await opts.store.put(opts.key, at, JSON.stringify(value)).catch(() => undefined);
      return value;
    })().finally(() => {
      if (inflight.get(opts.key)?.p === mine) inflight.delete(opts.key);
    });
    p = mine;
    inflight.set(opts.key, { started: now(), p });
    // Keep the shared read alive past this request even if the client goes away.
    opts.waitUntil?.(mine.catch(() => undefined));
  }
  if (!entry) return p;

  const last = entry.value as T;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), opts.wait);
  });
  try {
    const r = await Promise.race([p.then((v) => ({ v })), timeout]);
    if (r === 'timeout') return last;
    return r.v;
  } catch (err) {
    console.warn(JSON.stringify({ msg: 'snapshot: live read failed, serving the last good value', key: opts.key, error: String(err).slice(0, 200) }));
    return last;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read `load` now and store it as the last good value, whatever the age of the one held (the minute cron).
 * A request's background refresh lives at most 30 s past its response; a slow read (the ENS tree, the fleet)
 * that never finishes there would otherwise leave its snapshot stale for good.
 */
export async function refreshSnapshot<T>(opts: Pick<SnapshotOptions, 'key' | 'store' | 'now'>, load: () => Promise<T>): Promise<T> {
  const now = opts.now ?? Date.now;
  const value = await load();
  const at = now();
  mem.set(opts.key, { at, value });
  if (opts.store) await opts.store.put(opts.key, at, JSON.stringify(value)).catch(() => undefined);
  return value;
}

/** Resolve within `ms` or reject (so a partial read is never stored as the last good value). */
export function withinOrThrow<T>(ms: number, p: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Resolve within `ms` or fall back to `fallback` (the read keeps running). */
export function within<T>(ms: number, p: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The snapshot store on the live EventLog object. */
export function logStore(env: Env): SnapshotStore {
  const log = () => env.EVENT_LOG.getByName(LIVE_LOG_NAME);
  return {
    get: (key) => log().snapshotGet(key),
    put: (key, at, data) => log().snapshotPut(key, at, data),
  };
}

/** Options for a live read route: fresh for `fresh` ms, wait at most 1.5 s, persisted on the EventLog. */
export function liveSnapshot(env: Env, ctx: ExecutionContext | undefined, key: string, fresh: number): SnapshotOptions {
  return { key, fresh, wait: 1_500, store: logStore(env), ...(ctx ? { waitUntil: (p) => ctx.waitUntil(p) } : {}) };
}
