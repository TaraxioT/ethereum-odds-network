// The persisted, append-only event log. One instance ("main") holds every
// event with a global, strictly increasing sequence number, and pushes each
// appended event to connected WebSocket clients (Hibernation API).
// Clients that reconnect reload current state from REST; there is no
// catch-up protocol over the socket. MCP get_events(after) reads list().

import { DurableObject } from 'cloudflare:workers';
import type { EventEnvelope, EventPayloads, EventType, NewEvent } from '../../core/events';

export const EVENT_LOG_NAME = 'main';
const MAX_LIST = 500;

type Row = { seq: number; ts: number; type: string; data: string };

function toEnvelope(row: Row): EventEnvelope {
  return { seq: row.seq, ts: row.ts, type: row.type, data: JSON.parse(row.data) } as EventEnvelope;
}

export class EventLog extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL,
          type TEXT NOT NULL,
          data TEXT NOT NULL
        )
      `);
      this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    });
    // Answer keep-alive pings without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** Append one event, persist it, then broadcast it. Returns the stored envelope. */
  append<T extends EventType>(type: T, data: EventPayloads[T], ts: number = Date.now()): EventEnvelope<T> {
    const row = this.ctx.storage.sql
      .exec<{ seq: number }>('INSERT INTO events (ts, type, data) VALUES (?, ?, ?) RETURNING seq', ts, type, JSON.stringify(data))
      .one();
    const envelope = { seq: row.seq, ts, type, data } as EventEnvelope<T>;
    this.broadcast(envelope);
    return envelope;
  }

  /** Events with seq > after, oldest first. */
  list(after = 0, limit = 100): EventEnvelope[] {
    const n = Math.max(1, Math.min(MAX_LIST, Math.floor(limit)));
    return this.ctx.storage.sql
      .exec<Row>('SELECT seq, ts, type, data FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?', Math.max(0, Math.floor(after)), n)
      .toArray()
      .map(toEnvelope);
  }

  latestSeq(): number {
    return this.ctx.storage.sql.exec<{ seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').one().seq;
  }

  /**
   * Fill an empty log with fixture events (DATA=fixtures). Keeps their order
   * and timestamps; seq numbers are assigned here. No-op if the log has events.
   */
  seed(events: Array<NewEvent & { ts?: number }>): number {
    if (this.latestSeq() > 0) return 0;
    const now = Date.now();
    for (const e of events) {
      this.ctx.storage.sql.exec('INSERT INTO events (ts, type, data) VALUES (?, ?, ?)', e.ts ?? now, e.type, JSON.stringify(e.data));
    }
    return events.length;
  }

  /** When the fixtures in this log were seeded (ms), or null if never. */
  anchor(): number | null {
    const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'anchor'").toArray()[0];
    return row ? Number(row.value) : null;
  }

  /**
   * Replace the whole log with fresh fixture events (DATA=fixtures only).
   * Seq numbers keep increasing across a reseed (AUTOINCREMENT never reuses),
   * so clients never see a seq go backwards. Skipped if another caller already
   * reseeded since `expectedAnchor` was read. Returns the anchor in force.
   */
  reseed(events: Array<NewEvent & { ts?: number }>, anchor: number, expectedAnchor: number | null): number {
    const current = this.anchor();
    if (current !== expectedAnchor) return current ?? anchor;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec('DELETE FROM events');
      for (const e of events) {
        this.ctx.storage.sql.exec('INSERT INTO events (ts, type, data) VALUES (?, ?, ?)', e.ts ?? anchor, e.type, JSON.stringify(e.data));
      }
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('anchor', ?)", String(anchor));
    });
    this.broadcastRaw(JSON.stringify({ reset: { latestSeq: this.latestSeq() } }));
    return anchor;
  }

  /** Every event, oldest first (no limit; the fixtures log stays small). */
  all(): EventEnvelope[] {
    return this.ctx.storage.sql
      .exec<Row>('SELECT seq, ts, type, data FROM events ORDER BY seq ASC')
      .toArray()
      .map(toEnvelope);
  }

  /**
   * Append several events atomically, but only if the log's latest seq is still
   * `expectedLatest` (compare-and-append). Returns the stored envelopes, or null
   * on a conflict so the caller can re-read and retry.
   */
  appendIfLatest(expectedLatest: number, events: Array<NewEvent & { ts?: number }>): EventEnvelope[] | null {
    if (this.latestSeq() !== expectedLatest) return null;
    const stored: EventEnvelope[] = [];
    this.ctx.storage.transactionSync(() => {
      for (const e of events) {
        const ts = e.ts ?? Date.now();
        const row = this.ctx.storage.sql
          .exec<{ seq: number }>('INSERT INTO events (ts, type, data) VALUES (?, ?, ?) RETURNING seq', ts, e.type, JSON.stringify(e.data))
          .one();
        stored.push({ seq: row.seq, ts, type: e.type, data: e.data } as EventEnvelope);
      }
    });
    for (const env of stored) this.broadcast(env);
    return stored;
  }

  /** WebSocket upgrade (forwarded from the Worker's /ws route). */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('expected a WebSocket upgrade', { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ hello: { latestSeq: this.latestSeq() } }));
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): Promise<void> {
    // The feed is one-way. "ping" is answered by the auto-response above.
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  private broadcast(envelope: { seq: number; ts: number; type: EventType; data: unknown }): void {
    this.broadcastRaw(JSON.stringify(envelope));
  }

  private broadcastRaw(message: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        // A dead socket is cleaned up by the runtime; keep sending to the rest.
      }
    }
  }
}
