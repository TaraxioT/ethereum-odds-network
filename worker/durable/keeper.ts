// The keeper: one object that watches deadlines and touch lines and settles bets on Durable
// Object alarms (not Workflows). It runs only when DATA=live and KEEPER_ENABLED isn't "false", and signs
// with the relayer key through the relayer's single TxSender object (shared with names and the fleet, so
// their nonces never clash).
//
// It tracks chain state itself from OddsBook logs (cursor in SQLite, from the deploy block), so it works
// without the indexer. Its tables belong to one book: when deployments point at a new book they are reset.
// Jobs, each tried on its own schedule:
//   - settle deadline bets at deadline + 2 s with the first Hermes update at or after the needed seconds,
//     retrying until it works; an empty proof (refund) only after deadline + NO_DATA_DELAY and only when the
//     market was closed or Hermes has no update in the data window;
//   - watch touch / big-move bets every ~3 s (latest prices) and scan every second of their window from
//     Hermes history, settling Yes with the crossing update; No (empty proof) only after NO_DATA_DELAY and a
//     complete scan with no crossing;
//   - expire offers past expiresAt that still hold unmatched stake.
// Bets that share one proof (same source, params, start and deadline) settle in one `settleMany`.
// Sends don't wait for receipts: each tick checks the receipts of what is in flight. Before sending, the
// on-chain state is re-read; a bet someone else settled is logged as ok with `settledBy`.
// Every attempt is kept (last 200) and appended to the event log as `keeper.attempt`.

import { DurableObject } from 'cloudflare:workers';
import { encodeFunctionData, parseEventLogs, type Hex, type PublicClient } from 'viem';
import { oddsBookAbi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import type { KeeperAction, KeeperAttempt, TemplateId } from '../../core/types';
import { eventLogName } from './event-log';
import { errorReason, publicClientFor } from '../keeper/chain';
import { linkedName, readText } from '../keeper/ens';
import { HermesClient, HermesError, NotPublishedError } from '../keeper/hermes';
import { firstCrossing, RangeCache } from '../keeper/history';
import { crosses, planFor, type Plan } from '../keeper/plan';
import { deadlineProof, touchProof } from '../keeper/proof';
import {
  deadlineDecision,
  EXPIRE_DELAY_S,
  GRACE_S,
  LOG_POLL_MS,
  nextScan,
  retryDelayMs,
  SCAN_LAG_S,
  touchDecision,
  touchWatching,
  TOUCH_POLL_MS,
  TX_TIMEOUT_MS,
  type Decision,
} from '../keeper/schedule';
import { relayerAccount } from '../live/clients';
import { relayerBroadcast, type Call } from '../live/tx';

export const KEEPER_NAME = 'keeper';
const MAX_ATTEMPTS_KEPT = 200;
const LOG_CHUNK = 5_000;
/** At most this many bets in one settleMany. */
const MAX_GROUP = 10;
/** History requests per tick at most (Hermes allows about one a second). */
const SCANS_PER_TICK = 2;

export interface KeeperPending {
  betId: string;
  template: TemplateId | 'unknown';
  /** Unix ms. */
  deadline: number;
  secondsLeft: number;
  /** Touch-style: unix seconds of a crossing seen but not yet settled. */
  touchSeenAt?: number;
  /** Touch-style: last second of the window whose history was scanned. */
  scannedTo?: number;
  /** A settle transaction is in flight. */
  inflightTx?: Hex;
  failures: number;
  lastError?: string;
}

export interface KeeperAttemptRow extends KeeperAttempt {
  /** Same as `at` (unix ms). */
  ts: number;
  offerId?: string;
  gasUsed?: string;
  /** Another sender's transaction that settled the bet first. */
  settledBy?: Hex;
  note?: string;
}

export interface KeeperSettlement {
  betId: string;
  template: TemplateId | 'unknown';
  outcome: 'yes' | 'no' | 'refund';
  offerer: Hex;
  winner?: Hex;
  payout?: string;
  txHash: Hex;
  block: number;
  /** True if this keeper sent the settling transaction. */
  byKeeper: boolean;
  recordWritten: boolean | null;
  /** Offerer's ENS name (from the hook link) and its `odds-record` read back at the settlement block. */
  ensName: string | null;
  recordAfter: string | null;
}

export interface KeeperStatus {
  enabled: boolean;
  /** Why it is off, when it is. */
  disabledReason?: string;
  book: Hex;
  address: Hex | null;
  cursor: number | null;
  alarmAt: number | null;
  hermesBlockedUntil: number | null;
  lastError: string | null;
  inflight: Array<{ hash: Hex; action: string; betIds: string[]; offerId?: string; sentAt: number }>;
  attempts: KeeperAttemptRow[];
  pending: KeeperPending[];
  settlements: KeeperSettlement[];
}

export interface PartyActivity {
  address: Hex;
  openOffers: number;
  lastAction: { what: string; block: number } | null;
}

type BetRow = {
  id: number;
  offer_id: number;
  offerer: string;
  taker: string;
  source: string;
  params: string | null;
  start_at: number;
  deadline: number;
  status: string;
  outcome: number | null;
  winner: string | null;
  payout: string | null;
  settle_tx: string | null;
  settled_block: number | null;
  by_keeper: number;
  record_written: number | null;
  ens_name: string | null;
  record_after: string | null;
  record_read: number;
  failures: number;
  next_attempt_at: number;
  last_error: string | null;
  start_data: string | null;
  start_wad: string | null;
  touch_t: number | null;
  touch_data: string | null;
  scan_to: number | null;
  no_data: number;
  inflight_tx: string | null;
};

type OfferRow = {
  id: number;
  offerer: string;
  expires_at: number;
  offerer_remaining: string;
  taker_remaining: string;
  open: number;
  failures: number;
  next_attempt_at: number;
  inflight_tx: string | null;
};

type TxRow = { hash: string; action: string; bet_ids: string; offer_id: number | null; sent_at: number; empty_reason: string | null };

const OUTCOME = ['pending', 'yes', 'no', 'refund'] as const;
/** Bumped when the tables change shape: the keeper then starts its tables afresh (like a new book). */
const SCHEMA_VERSION = '2';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS offers (
    id INTEGER PRIMARY KEY, offerer TEXT NOT NULL, source TEXT NOT NULL, params TEXT NOT NULL,
    offerer_remaining TEXT NOT NULL, taker_remaining TEXT NOT NULL,
    expires_at INTEGER NOT NULL, deadline INTEGER NOT NULL, duration INTEGER NOT NULL,
    open INTEGER NOT NULL, closed TEXT, block INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0, inflight_tx TEXT
  );
  CREATE TABLE IF NOT EXISTS bets (
    id INTEGER PRIMARY KEY, offer_id INTEGER NOT NULL, offerer TEXT NOT NULL, taker TEXT NOT NULL,
    source TEXT NOT NULL, params TEXT, start_at INTEGER NOT NULL, deadline INTEGER NOT NULL,
    side_close_at INTEGER NOT NULL, block INTEGER NOT NULL,
    status TEXT NOT NULL, outcome INTEGER, winner TEXT, payout TEXT, settle_tx TEXT, settled_block INTEGER,
    by_keeper INTEGER NOT NULL DEFAULT 0, record_written INTEGER, ens_name TEXT, record_after TEXT,
    record_read INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0, last_error TEXT,
    start_data TEXT, start_wad TEXT, touch_t INTEGER, touch_data TEXT, scan_to INTEGER,
    no_data INTEGER NOT NULL DEFAULT 0, inflight_tx TEXT
  );
  CREATE TABLE IF NOT EXISTS side_bets (
    tx TEXT NOT NULL, log_index INTEGER NOT NULL, bet_id INTEGER NOT NULL, bettor TEXT NOT NULL,
    on_yes INTEGER NOT NULL, amount TEXT NOT NULL, block INTEGER NOT NULL, PRIMARY KEY (tx, log_index)
  );
  CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, bet_id TEXT, offer_id TEXT,
    action TEXT NOT NULL, ok INTEGER NOT NULL, tx_hash TEXT, error TEXT, gas_used TEXT, settled_by TEXT, note TEXT
  );
  CREATE TABLE IF NOT EXISTS txs (
    hash TEXT PRIMARY KEY, action TEXT NOT NULL, bet_ids TEXT NOT NULL, offer_id INTEGER,
    sent_at INTEGER NOT NULL, empty_reason TEXT
  );
`;

/** Is the keeper switched on for this environment? (DATA=live and KEEPER_ENABLED not "false".) */
export function keeperEnabled(env: Pick<Env, 'DATA'> & { KEEPER_ENABLED?: string }): { enabled: boolean; reason?: string } {
  if (env.DATA !== 'live') return { enabled: false, reason: 'DATA is not live' };
  if ((env.KEEPER_ENABLED ?? 'true').toLowerCase() === 'false') return { enabled: false, reason: 'KEEPER_ENABLED=false' };
  return { enabled: true };
}

/** The key that decides whether bets can share one proof (and one settleMany). */
const groupKey = (b: BetRow, kind: string): string => `${kind}|${b.source.toLowerCase()}|${(b.params ?? '').toLowerCase()}|${b.start_at}|${b.deadline}`;

export class Keeper extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private hermes: HermesClient;
  private pub: PublicClient | null = null;
  private lastError: string | null = null;
  private readonly ranges = new RangeCache();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.hermes = new HermesClient({ apiKey: env.PYTH_API_KEY });
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      const book = SEPOLIA.oddsBook.toLowerCase();
      if (this.meta('book') !== book || this.meta('schema') !== SCHEMA_VERSION) {
        // A new book (or table shape): its state starts from its own deploy block.
        for (const t of ['offers', 'bets', 'side_bets', 'attempts', 'txs']) this.sql.exec(`DROP TABLE IF EXISTS ${t}`);
        this.sql.exec("DELETE FROM meta WHERE key = 'cursor'");
        this.sql.exec(SCHEMA);
        this.setMeta('book', book);
        this.setMeta('schema', SCHEMA_VERSION);
      } else {
        this.sql.exec(SCHEMA);
      }
    });
  }

  private get live(): boolean {
    return keeperEnabled(this.env).enabled;
  }

  private client(): PublicClient {
    this.pub ??= publicClientFor(this.env);
    return this.pub;
  }

  private meta(key: string): string | null {
    return this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, value);
  }

  // ------------------------------------------------------------------ RPC

  /** Make sure the alarm is scheduled (cron and /admin/status call this). No-op unless enabled. */
  async poke(): Promise<{ enabled: boolean; alarmAt: number | null; reason?: string }> {
    const on = keeperEnabled(this.env);
    if (!on.enabled) return { enabled: false, alarmAt: null, ...(on.reason ? { reason: on.reason } : {}) };
    const at = await this.ctx.storage.getAlarm();
    if (at === null || at > Date.now() + LOG_POLL_MS * 2) {
      await this.ctx.storage.setAlarm(Date.now() + 100);
      return { enabled: true, alarmAt: Date.now() + 100 };
    }
    return { enabled: true, alarmAt: at };
  }

  async status(limit = 50): Promise<KeeperStatus> {
    const now = Date.now();
    const on = keeperEnabled(this.env);
    const attempts = this.sql
      .exec<{ ts: number; bet_id: string | null; offer_id: string | null; action: string; ok: number; tx_hash: string | null; error: string | null; gas_used: string | null; settled_by: string | null; note: string | null }>(
        'SELECT * FROM attempts ORDER BY id DESC LIMIT ?',
        Math.max(1, Math.min(MAX_ATTEMPTS_KEPT, limit)),
      )
      .toArray()
      .map((r) => ({
        betId: r.bet_id ?? '',
        ...(r.offer_id ? { offerId: r.offer_id } : {}),
        action: r.action as KeeperAction,
        at: r.ts,
        ts: r.ts,
        ok: r.ok === 1,
        ...(r.tx_hash ? { txHash: r.tx_hash as Hex } : {}),
        ...(r.error ? { error: r.error } : {}),
        ...(r.gas_used ? { gasUsed: r.gas_used } : {}),
        ...(r.settled_by ? { settledBy: r.settled_by as Hex } : {}),
        ...(r.note ? { note: r.note } : {}),
      }));
    const pending = this.sql
      .exec<BetRow>("SELECT * FROM bets WHERE status = 'live' ORDER BY deadline ASC")
      .toArray()
      .map((b) => ({
        betId: String(b.id),
        template: this.templateOf(b),
        deadline: b.deadline * 1000,
        secondsLeft: Math.round(b.deadline - now / 1000),
        ...(b.touch_t ? { touchSeenAt: b.touch_t } : {}),
        ...(b.scan_to ? { scannedTo: b.scan_to } : {}),
        ...(b.inflight_tx ? { inflightTx: b.inflight_tx as Hex } : {}),
        failures: b.failures,
        ...(b.last_error ? { lastError: b.last_error } : {}),
      }));
    const settlements = this.sql
      .exec<BetRow>("SELECT * FROM bets WHERE status != 'live' ORDER BY settled_block DESC, id DESC LIMIT 20")
      .toArray()
      .map((b) => ({
        betId: String(b.id),
        template: this.templateOf(b),
        outcome: OUTCOME[b.outcome ?? 3] as 'yes' | 'no' | 'refund',
        offerer: b.offerer as Hex,
        ...(b.winner ? { winner: b.winner as Hex } : {}),
        ...(b.payout ? { payout: b.payout } : {}),
        txHash: (b.settle_tx ?? '0x') as Hex,
        block: b.settled_block ?? 0,
        byKeeper: b.by_keeper === 1,
        recordWritten: b.record_written === null ? null : b.record_written === 1,
        ensName: b.ens_name,
        recordAfter: b.record_after,
      }));
    const inflight = this.sql
      .exec<TxRow>('SELECT * FROM txs ORDER BY sent_at')
      .toArray()
      .map((t) => ({ hash: t.hash as Hex, action: t.action, betIds: JSON.parse(t.bet_ids) as string[], ...(t.offer_id ? { offerId: String(t.offer_id) } : {}), sentAt: t.sent_at }));
    const cursor = this.meta('cursor');
    return {
      enabled: on.enabled,
      ...(on.reason ? { disabledReason: on.reason } : {}),
      book: SEPOLIA.oddsBook,
      address: this.env.RELAYER_PRIVATE_KEY ? relayerAccount(this.env).address : null,
      cursor: cursor === null ? null : Number(cursor),
      alarmAt: await this.ctx.storage.getAlarm(),
      hermesBlockedUntil: this.hermes.blockedUntil > now ? this.hermes.blockedUntil : null,
      lastError: this.lastError,
      inflight,
      attempts,
      pending,
      settlements,
    };
  }

  /** Open offers and the latest on-chain action for each address (from the logs this keeper read). */
  activity(addresses: Hex[]): PartyActivity[] {
    return addresses.map((address) => {
      const a = address.toLowerCase();
      const openOffers = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM offers WHERE open = 1 AND lower(offerer) = ?', a).one().n;
      const candidates: Array<{ what: string; block: number }> = [];
      const o = this.sql.exec<{ id: number; block: number }>('SELECT id, block FROM offers WHERE lower(offerer) = ? ORDER BY block DESC LIMIT 1', a).toArray()[0];
      if (o) candidates.push({ what: `posted offer ${o.id}`, block: o.block });
      const t = this.sql.exec<{ id: number; block: number }>('SELECT id, block FROM bets WHERE lower(taker) = ? ORDER BY block DESC LIMIT 1', a).toArray()[0];
      if (t) candidates.push({ what: `took bet ${t.id}`, block: t.block });
      const s = this.sql.exec<{ bet_id: number; block: number }>('SELECT bet_id, block FROM side_bets WHERE lower(bettor) = ? ORDER BY block DESC LIMIT 1', a).toArray()[0];
      if (s) candidates.push({ what: `side bet on ${s.bet_id}`, block: s.block });
      candidates.sort((x, y) => y.block - x.block);
      return { address, openOffers, lastAction: candidates[0] ?? null };
    });
  }

  // ---------------------------------------------------------------- alarm

  override async alarm(): Promise<void> {
    if (!this.live) return;
    let next = Date.now() + LOG_POLL_MS;
    try {
      next = await this.tick();
    } catch (err) {
      this.lastError = `tick: ${errorReason(err)}`;
      console.error(JSON.stringify({ msg: 'keeper tick failed', error: this.lastError }));
    } finally {
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 500, next));
    }
  }

  /** One pass over every job. Returns when the next alarm should fire (ms). */
  private async tick(): Promise<number> {
    try {
      await this.syncLogs();
    } catch (err) {
      this.lastError = `logs: ${errorReason(err)}`;
    }
    let next = Date.now() + LOG_POLL_MS;
    const soon = (t: number) => {
      next = Math.min(next, t);
    };

    // What is in flight: receipts.
    if (await this.checkReceipts()) soon(Date.now() + 2_000);
    if (this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM txs').one().n > 0) soon(Date.now() + 3_000);

    // Offers to expire.
    for (const o of this.sql.exec<OfferRow>('SELECT * FROM offers WHERE open = 1 AND inflight_tx IS NULL').toArray()) {
      const due = Math.max((o.expires_at + EXPIRE_DELAY_S) * 1000, o.next_attempt_at);
      if (Date.now() < due) {
        soon(due);
        continue;
      }
      if (BigInt(o.offerer_remaining) === 0n) continue;
      await this.expire(o);
      soon(Date.now() + 2_000);
    }

    // Touch bets: live watch (latest) and the history scan.
    const live = this.sql.exec<BetRow>("SELECT * FROM bets WHERE status = 'live' ORDER BY deadline ASC").toArray();
    const plans = new Map<number, Plan>();
    for (const bet of live) {
      try {
        plans.set(bet.id, planFor(bet.source as Hex, (bet.params ?? '0x') as Hex));
      } catch (err) {
        this.lastError = `bet ${bet.id}: ${errorReason(err)}`;
      }
    }
    const touches = live.filter((b) => plans.get(b.id)?.touch && !b.touch_t && !b.inflight_tx);
    const watching = touches.filter((b) => touchWatching({ startAt: b.start_at, deadline: b.deadline }, Date.now()));
    if (watching.length) {
      await this.watchTouches(watching.map((bet) => ({ bet, plan: plans.get(bet.id)! })));
      soon(Date.now() + TOUCH_POLL_MS);
    }
    if (touches.length) {
      const more = await this.scanHistory(touches.map((bet) => ({ bet: this.betRow(bet.id) ?? bet, plan: plans.get(bet.id)! })));
      if (more) soon(Date.now() + 1_500);
    }

    // Bets: decide, group by shared proof, send.
    const groups = new Map<string, { plan: Plan; decision: Exclude<Decision, { kind: 'wait' }>; bets: BetRow[] }>();
    for (const row of this.sql.exec<BetRow>("SELECT * FROM bets WHERE status = 'live' AND inflight_tx IS NULL ORDER BY deadline ASC, id ASC").toArray()) {
      const plan = plans.get(row.id);
      if (!plan) continue;
      const state = {
        startAt: row.start_at,
        deadline: row.deadline,
        nextAttemptAt: row.next_attempt_at,
        touchSeenAt: row.touch_t,
        noData: row.no_data === 1,
        scannedTo: row.scan_to,
      };
      const d: Decision = plan.touch ? touchDecision(state, Date.now()) : deadlineDecision(plan, state, Date.now());
      if (d.kind === 'wait') {
        soon(d.until);
        continue;
      }
      const key = groupKey(row, d.kind);
      const g = groups.get(key);
      if (g && g.bets.length < MAX_GROUP) g.bets.push(row);
      else if (!g) groups.set(key, { plan, decision: d, bets: [row] });
    }
    for (const g of groups.values()) {
      await this.settle(g.bets, g.plan, g.decision);
      soon(Date.now() + 2_000);
    }

    await this.readBackRecords();
    return next;
  }

  private betRow(id: number): BetRow | undefined {
    return this.sql.exec<BetRow>('SELECT * FROM bets WHERE id = ?', id).toArray()[0];
  }

  // ----------------------------------------------------------------- logs

  private async syncLogs(): Promise<void> {
    const pub = this.client();
    const latest = Number(await pub.getBlockNumber());
    let from = Number(this.meta('cursor') ?? SEPOLIA.deployBlock);
    let chunk = LOG_CHUNK;
    while (from <= latest) {
      const to = Math.min(latest, from + chunk - 1);
      let logs;
      try {
        logs = await pub.getContractEvents({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, fromBlock: BigInt(from), toBlock: BigInt(to) });
      } catch (err) {
        if (chunk > 100) {
          chunk = Math.floor(chunk / 4);
          continue;
        }
        throw err;
      }
      this.ctx.storage.transactionSync(() => {
        for (const log of logs) this.applyLog(log as unknown as DecodedLog);
        this.setMeta('cursor', String(to + 1));
      });
      from = to + 1;
    }
  }

  private applyLog(log: DecodedLog): void {
    const a = log.args;
    const block = Number(log.blockNumber);
    switch (log.eventName) {
      case 'OfferPosted':
        this.sql.exec(
          `INSERT OR IGNORE INTO offers (id, offerer, source, params, offerer_remaining, taker_remaining, expires_at, deadline, duration, open, block)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          Number(a.offerId), a.offerer, a.source, a.params, String(a.offererStake), String(a.takerStake),
          Number(a.expiresAt), Number(a.deadline), Number(a.duration), block,
        );
        break;
      case 'OfferTaken': {
        const exists = this.sql.exec('SELECT 1 FROM bets WHERE id = ?', Number(a.betId)).toArray().length > 0;
        if (exists) break;
        const offer = this.sql
          .exec<{ offerer: string; source: string; params: string; offerer_remaining: string; taker_remaining: string }>(
            'SELECT offerer, source, params, offerer_remaining, taker_remaining FROM offers WHERE id = ?',
            Number(a.offerId),
          )
          .toArray()[0];
        if (offer) {
          const oRem = BigInt(offer.offerer_remaining) - BigInt(a.offererStake);
          const tRem = BigInt(offer.taker_remaining) - BigInt(a.takerStake);
          this.sql.exec(
            'UPDATE offers SET offerer_remaining = ?, taker_remaining = ?, open = ?, closed = CASE WHEN ? = 0 THEN \'taken\' ELSE closed END WHERE id = ?',
            String(oRem < 0n ? 0n : oRem), String(tRem < 0n ? 0n : tRem), tRem > 0n ? 1 : 0, tRem > 0n ? 1 : 0, Number(a.offerId),
          );
        }
        this.sql.exec(
          `INSERT INTO bets (id, offer_id, offerer, taker, source, params, start_at, deadline, side_close_at, block, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live')`,
          Number(a.betId), Number(a.offerId), offer?.offerer ?? '0x', a.taker, offer?.source ?? '0x', offer?.params ?? null,
          Number(a.startAt), Number(a.deadline), Number(a.sideCloseAt), block,
        );
        break;
      }
      case 'OfferCancelled':
      case 'OfferExpired':
        this.sql.exec(
          "UPDATE offers SET open = 0, offerer_remaining = '0', closed = ? WHERE id = ?",
          log.eventName === 'OfferCancelled' ? 'cancelled' : 'expired',
          Number(a.offerId),
        );
        break;
      case 'SideBet':
        this.sql.exec(
          'INSERT OR IGNORE INTO side_bets (tx, log_index, bet_id, bettor, on_yes, amount, block) VALUES (?, ?, ?, ?, ?, ?, ?)',
          log.transactionHash, log.logIndex, Number(a.betId), a.bettor, a.onYes ? 1 : 0, String(a.amount), block,
        );
        break;
      case 'BetSettled':
        this.sql.exec(
          "UPDATE bets SET status = 'settled', outcome = ?, winner = ?, payout = ?, settle_tx = ?, settled_block = ?, by_keeper = ? WHERE id = ?",
          Number(a.outcome), a.winner, String(a.payout), log.transactionHash, block, this.sentByUs(log.transactionHash) ? 1 : 0, Number(a.betId),
        );
        break;
      case 'BetRefunded':
        this.sql.exec(
          "UPDATE bets SET status = 'refunded', outcome = 3, settle_tx = ?, settled_block = ?, by_keeper = ? WHERE id = ?",
          log.transactionHash, block, this.sentByUs(log.transactionHash) ? 1 : 0, Number(a.betId),
        );
        break;
      case 'RecordWritten':
      case 'RecordWriteFailed':
        this.sql.exec('UPDATE bets SET record_written = ? WHERE id = ?', log.eventName === 'RecordWritten' ? 1 : 0, Number(a.betId));
        break;
    }
  }

  private sentByUs(txHash: string): boolean {
    const h = txHash.toLowerCase();
    return (
      this.sql.exec('SELECT 1 FROM attempts WHERE lower(tx_hash) = ? AND ok = 1 AND settled_by IS NULL', h).toArray().length > 0 ||
      this.sql.exec('SELECT 1 FROM txs WHERE lower(hash) = ?', h).toArray().length > 0
    );
  }

  /** Read each new settlement's `odds-record` back through the Universal Resolver at its block. */
  private async readBackRecords(): Promise<void> {
    const rows = this.sql
      .exec<BetRow>("SELECT * FROM bets WHERE status != 'live' AND record_read = 0 ORDER BY id DESC LIMIT 3")
      .toArray();
    for (const b of rows) {
      try {
        const name = await linkedName(this.client(), b.offerer as Hex);
        const value = name ? await readText(this.client(), name, 'odds-record', b.settled_block ? BigInt(b.settled_block) : undefined) : null;
        this.sql.exec('UPDATE bets SET ens_name = ?, record_after = ?, record_read = 1 WHERE id = ?', name, value, b.id);
      } catch (err) {
        this.lastError = `record read ${b.id}: ${errorReason(err)}`;
      }
    }
  }

  private templateOf(b: Pick<BetRow, 'source' | 'params'>): TemplateId | 'unknown' {
    try {
      return planFor(b.source as Hex, (b.params ?? '0x') as Hex).template;
    } catch {
      return 'unknown';
    }
  }

  // ------------------------------------------------------- on-chain truth

  /** Bets' on-chain status (1 live, 2 settled, 3 refunded) read right now. */
  private async chainStatus(ids: number[]): Promise<Map<number, number>> {
    const res = await this.client().multicall({
      contracts: ids.map((id) => ({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [BigInt(id)] }) as const),
      allowFailure: false,
    });
    return new Map(ids.map((id, i) => [id, Number((res[i] as { status: number }).status)]));
  }

  /** The transaction that settled or refunded `betId` (someone else's, when we were second). */
  private async settledBy(betId: number): Promise<Hex | null> {
    const row = this.betRow(betId);
    if (row?.settle_tx) return row.settle_tx as Hex;
    try {
      const logs = await this.client().getContractEvents({
        address: SEPOLIA.oddsBook,
        abi: oddsBookAbi,
        eventName: 'BetSettled',
        args: { betId: BigInt(betId) },
        fromBlock: SEPOLIA.deployBlock,
      });
      if (logs[0]) return logs[0].transactionHash;
      const refunds = await this.client().getContractEvents({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, eventName: 'BetRefunded', args: { betId: BigInt(betId) }, fromBlock: SEPOLIA.deployBlock });
      return refunds[0]?.transactionHash ?? null;
    } catch {
      return null;
    }
  }

  /** Log "already settled" for bets someone else settled first; returns the ids still live. */
  private async dropSettled(bets: BetRow[], action: KeeperAction): Promise<BetRow[]> {
    let status: Map<number, number>;
    try {
      status = await this.chainStatus(bets.map((b) => b.id));
    } catch (err) {
      this.lastError = `getBet: ${errorReason(err)}`;
      return bets;
    }
    const live: BetRow[] = [];
    for (const b of bets) {
      if (status.get(b.id) === 1) {
        live.push(b);
        continue;
      }
      const by = await this.settledBy(b.id);
      this.sql.exec('UPDATE bets SET next_attempt_at = ?, last_error = NULL, inflight_tx = NULL WHERE id = ?', Date.now() + 30_000, b.id);
      await this.record({ betId: String(b.id), action, ok: true, ...(by ? { settledBy: by } : {}), note: 'already settled' });
    }
    if (live.length !== bets.length) await this.syncLogs().catch(() => undefined);
    return live;
  }

  // ----------------------------------------------------------------- jobs

  private async settle(group: BetRow[], plan: Plan, d: Exclude<Decision, { kind: 'wait' }>): Promise<void> {
    const empty = d.kind === 'empty';
    const action: KeeperAction = empty ? 'refund' : 'settle';
    const bets = await this.dropSettled(group, action);
    if (!bets.length) return;
    const lead = bets[0]!;
    let proof: Hex = '0x';
    try {
      if (!empty) {
        proof = plan.touch
          ? await touchProof(
              plan,
              {
                startAt: lead.start_at,
                deadline: lead.deadline,
                touchAt: lead.touch_t!,
                startData: lead.start_data ? (JSON.parse(lead.start_data) as Hex[]) : null,
                touchData: lead.touch_data ? (JSON.parse(lead.touch_data) as Hex[]) : null,
              },
              this.hermes,
            )
          : await deadlineProof(plan, { startAt: lead.start_at, deadline: lead.deadline }, this.hermes);
      }
      const ids = bets.map((b) => BigInt(b.id));
      const call: Call =
        bets.length === 1
          ? { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'settle', args: [ids[0]!, proof] }), label: `settle ${lead.id}` }
          : { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'settleMany', args: [ids, proof] }), label: `settleMany ${bets.map((b) => b.id).join(',')}` };
      const sent = await relayerBroadcast(this.env, call);
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('INSERT OR REPLACE INTO txs (hash, action, bet_ids, offer_id, sent_at, empty_reason) VALUES (?, ?, ?, NULL, ?, ?)', sent.hash, action, JSON.stringify(bets.map((b) => String(b.id))), Date.now(), empty ? d.reason : null);
        for (const b of bets) this.sql.exec('UPDATE bets SET inflight_tx = ? WHERE id = ?', sent.hash, b.id);
      });
    } catch (err) {
      const reason = errorReason(err);
      if (/BetNotLive/.test(reason)) {
        await this.dropSettled(bets, action);
        return;
      }
      const noData = err instanceof NotPublishedError && err.noData;
      const hint = err instanceof HermesError && err.retryAfterS ? { retryAfterS: err.retryAfterS } : {};
      for (const b of bets) {
        const failures = b.failures + 1;
        this.sql.exec(
          'UPDATE bets SET failures = ?, next_attempt_at = ?, last_error = ?, no_data = CASE WHEN ? THEN 1 ELSE no_data END WHERE id = ?',
          failures, Date.now() + retryDelayMs(failures, hint), reason, noData ? 1 : 0, b.id,
        );
      }
      await this.record({ betId: bets.map((b) => b.id).join(','), action, ok: false, error: reason });
    }
  }

  private async expire(o: OfferRow): Promise<void> {
    try {
      // Re-read first: a cancel, a full take or another keeper may have closed it.
      const onChain = await this.client().readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [BigInt(o.id)] });
      if (!onChain.open || onChain.offererRemaining === 0n) {
        this.sql.exec("UPDATE offers SET open = 0, closed = COALESCE(closed, 'closed') WHERE id = ?", o.id);
        return;
      }
      if (BigInt(Math.floor(Date.now() / 1000)) <= onChain.expiresAt) {
        this.sql.exec('UPDATE offers SET next_attempt_at = ? WHERE id = ?', Date.now() + 6_000, o.id);
        return;
      }
      const sent = await relayerBroadcast(this.env, { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'expireOffer', args: [BigInt(o.id)] }), label: `expire ${o.id}` });
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("INSERT OR REPLACE INTO txs (hash, action, bet_ids, offer_id, sent_at) VALUES (?, 'expire', '[]', ?, ?)", sent.hash, o.id, Date.now());
        this.sql.exec('UPDATE offers SET inflight_tx = ? WHERE id = ?', sent.hash, o.id);
      });
    } catch (err) {
      const reason = errorReason(err);
      if (/OfferClosed/.test(reason)) {
        // Closed by someone else between our read and the send: nothing to retry.
        this.sql.exec("UPDATE offers SET open = 0, closed = COALESCE(closed, 'closed') WHERE id = ?", o.id);
        await this.record({ betId: '', offerId: String(o.id), action: 'expire', ok: true, note: 'already closed' });
        return;
      }
      const failures = o.failures + 1;
      const delay = /OfferNotExpired/.test(reason) ? 6_000 : retryDelayMs(failures);
      this.sql.exec('UPDATE offers SET failures = ?, next_attempt_at = ? WHERE id = ?', failures, Date.now() + delay, o.id);
      await this.record({ betId: '', offerId: String(o.id), action: 'expire', ok: false, error: reason });
    }
  }

  /** Check receipts of transactions in flight. Returns true if any finished. */
  private async checkReceipts(): Promise<boolean> {
    const rows = this.sql.exec<TxRow>('SELECT * FROM txs ORDER BY sent_at').toArray();
    let any = false;
    for (const t of rows) {
      let receipt;
      try {
        receipt = await this.client().getTransactionReceipt({ hash: t.hash as Hex });
      } catch {
        receipt = null; // not mined yet
      }
      const betIds = (JSON.parse(t.bet_ids) as string[]).map(Number);
      if (!receipt) {
        if (Date.now() - t.sent_at < TX_TIMEOUT_MS) continue;
        // Given up on: free the bets / offer to be tried again.
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('DELETE FROM txs WHERE hash = ?', t.hash);
          for (const id of betIds) this.sql.exec('UPDATE bets SET inflight_tx = NULL WHERE id = ? AND inflight_tx = ?', id, t.hash);
          if (t.offer_id) this.sql.exec('UPDATE offers SET inflight_tx = NULL WHERE id = ?', t.offer_id);
        });
        await this.record({ betId: betIds.join(','), ...(t.offer_id ? { offerId: String(t.offer_id) } : {}), action: t.action as KeeperAction, ok: false, txHash: t.hash as Hex, error: `no receipt after ${TX_TIMEOUT_MS / 1000} s` });
        any = true;
        continue;
      }
      any = true;
      const ok = receipt.status === 'success';
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('DELETE FROM txs WHERE hash = ?', t.hash);
        for (const id of betIds) this.sql.exec('UPDATE bets SET inflight_tx = NULL, next_attempt_at = ?, last_error = NULL WHERE id = ?', Date.now() + 30_000, id);
        if (t.offer_id) this.sql.exec('UPDATE offers SET inflight_tx = NULL, next_attempt_at = ? WHERE id = ?', Date.now() + 30_000, t.offer_id);
      });
      if (t.action === 'expire') {
        if (ok) await this.record({ betId: '', offerId: String(t.offer_id), action: 'expire', ok: true, txHash: t.hash as Hex, gasUsed: String(receipt.gasUsed) });
        else {
          const o = await this.client().readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [BigInt(t.offer_id!)] }).catch(() => null);
          if (o && !o.open) {
            this.sql.exec("UPDATE offers SET open = 0, closed = COALESCE(closed, 'closed') WHERE id = ?", t.offer_id);
            await this.record({ betId: '', offerId: String(t.offer_id), action: 'expire', ok: true, note: 'already closed (our tx reverted)', txHash: t.hash as Hex });
          } else await this.record({ betId: '', offerId: String(t.offer_id), action: 'expire', ok: false, txHash: t.hash as Hex, error: 'expireOffer reverted' });
        }
        continue;
      }
      if (ok) {
        // Which of the bets did this transaction settle? (settleMany skips ones settled first by others.)
        const settledHere = new Set(
          parseEventLogs({ abi: oddsBookAbi, logs: receipt.logs.filter((l) => l.address.toLowerCase() === SEPOLIA.oddsBook.toLowerCase()) })
            .filter((l) => l.eventName === 'BetSettled' || l.eventName === 'BetRefunded')
            .map((l) => Number((l.args as { betId: bigint }).betId)),
        );
        const per = betIds.length > 1 ? ` (settleMany of ${betIds.length})` : '';
        for (const id of betIds) {
          if (settledHere.has(id)) {
            await this.record({ betId: String(id), action: t.action as KeeperAction, ok: true, txHash: t.hash as Hex, gasUsed: String(receipt.gasUsed), ...(t.empty_reason ? { error: t.empty_reason } : {}), ...(per ? { note: per.trim() } : {}) });
          } else {
            const by = await this.settledBy(id);
            await this.record({ betId: String(id), action: t.action as KeeperAction, ok: true, ...(by ? { settledBy: by } : {}), note: 'already settled' });
          }
        }
      } else {
        // Reverted: someone else may have settled first.
        const live = await this.dropSettled(betIds.map((id) => this.betRow(id)).filter((b): b is BetRow => !!b), t.action as KeeperAction);
        for (const b of live) {
          const failures = b.failures + 1;
          this.sql.exec('UPDATE bets SET failures = ?, next_attempt_at = ?, last_error = ? WHERE id = ?', failures, Date.now() + retryDelayMs(failures), `tx ${t.hash} reverted`, b.id);
          await this.record({ betId: String(b.id), action: t.action as KeeperAction, ok: false, txHash: t.hash as Hex, error: 'settle tx reverted' });
        }
      }
    }
    if (any) await this.syncLogs().catch(() => undefined);
    return any;
  }

  /** Big move needs the start price; then one `latest` request covers every watched line. */
  private async watchTouches(watch: Array<{ bet: BetRow; plan: Plan }>): Promise<void> {
    const ready = await this.withStartPrices(watch);
    if (!ready.length) return;
    const ids = [...new Set(ready.flatMap((w) => w.plan.feeds.map((f) => f.toLowerCase() as Hex)))];
    let latest;
    try {
      latest = await this.hermes.latest(ids);
    } catch (err) {
      this.lastError = `touch watch: ${errorReason(err)}`;
      return;
    }
    for (const { bet, plan } of ready) {
      const p = latest.points.find((x) => x.id.toLowerCase() === plan.feeds[0]!.toLowerCase());
      if (!p || p.publishTime < bet.start_at || p.publishTime > bet.deadline) continue;
      if (!crosses(plan, p.wad, bet.start_wad ? BigInt(bet.start_wad) : undefined)) continue;
      this.sql.exec('UPDATE bets SET touch_t = ?, next_attempt_at = 0 WHERE id = ?', p.publishTime, bet.id);
      await this.record({ betId: String(bet.id), action: 'touch-check', ok: true, note: `crossing seen live at ${p.publishTime} (price ${p.wad})` });
    }
  }

  /** Big move: fetch and keep the start price (the first update at or after startAt) before watching. */
  private async withStartPrices(watch: Array<{ bet: BetRow; plan: Plan }>): Promise<Array<{ bet: BetRow; plan: Plan }>> {
    const ready: Array<{ bet: BetRow; plan: Plan }> = [];
    for (const w of watch) {
      if (!w.plan.needsStart || w.bet.start_wad) {
        ready.push(w);
        continue;
      }
      if (Date.now() < (w.bet.start_at + 2) * 1000 || Date.now() < w.bet.next_attempt_at) continue;
      try {
        const u = await this.hermes.updateAt(w.plan.feeds, w.bet.start_at, GRACE_S);
        const wad = u.points[0]!.wad;
        this.sql.exec('UPDATE bets SET start_data = ?, start_wad = ? WHERE id = ?', JSON.stringify(u.data), String(wad), w.bet.id);
        w.bet.start_wad = String(wad);
        w.bet.start_data = JSON.stringify(u.data);
        ready.push(w);
      } catch (err) {
        const failures = w.bet.failures + 1;
        const hint = err instanceof HermesError && err.retryAfterS ? { retryAfterS: err.retryAfterS } : {};
        this.sql.exec('UPDATE bets SET failures = ?, next_attempt_at = ?, last_error = ? WHERE id = ?', failures, Date.now() + retryDelayMs(failures, hint), `start price: ${errorReason(err)}`, w.bet.id);
        await this.record({ betId: String(w.bet.id), action: 'touch-check', ok: false, error: `start price: ${errorReason(err)}` });
      }
    }
    return ready;
  }

  /**
   * The history scan: read the touch window second by second from Hermes (60 s per request, a couple of
   * requests per tick, shared between bets on one feed) and record the first crossing. Returns true if more
   * scanning is due right away.
   */
  private async scanHistory(touches: Array<{ bet: BetRow; plan: Plan }>): Promise<boolean> {
    const ready = await this.withStartPrices(touches);
    let requests = 0;
    let more = false;
    for (const { bet, plan } of ready) {
      let row = bet;
      for (;;) {
        if (row.touch_t) break;
        const scan = nextScan({ startAt: row.start_at, deadline: row.deadline, nextAttemptAt: 0, scannedTo: row.scan_to }, Date.now());
        if (!scan) break;
        const feed = plan.feeds[0]!;
        let updates = this.ranges.get(feed, scan.start, scan.n);
        if (!updates) {
          if (requests >= SCANS_PER_TICK || Date.now() < this.hermes.blockedUntil) {
            more = true;
            break;
          }
          requests++;
          try {
            updates = await this.hermes.range([feed], scan.start, scan.n);
          } catch (err) {
            this.lastError = `history scan: ${errorReason(err)}`;
            return false;
          }
          // Only cache chunks that are complete (well behind now).
          if (scan.start + scan.n < Math.floor(Date.now() / 1000) - SCAN_LAG_S) this.ranges.set(feed, scan.start, scan.n, updates);
        }
        const until = Math.min(row.deadline, scan.start + scan.n, Math.floor(Date.now() / 1000) - SCAN_LAG_S);
        const from = Math.max(row.start_at, (row.scan_to ?? 0) + 1);
        const c = firstCrossing(plan, updates, { startAt: from, deadline: until }, row.start_wad ? BigInt(row.start_wad) : undefined);
        if (c) {
          this.sql.exec('UPDATE bets SET touch_t = ?, touch_data = ?, scan_to = ?, next_attempt_at = 0 WHERE id = ?', c.t, JSON.stringify(c.data), c.t, row.id);
          await this.record({ betId: String(row.id), action: 'touch-check', ok: true, note: `crossing found in history at ${c.t} (price ${c.wad})` });
          break;
        }
        this.sql.exec('UPDATE bets SET scan_to = ? WHERE id = ?', until, row.id);
        if (until >= row.deadline) {
          await this.record({ betId: String(row.id), action: 'touch-check', ok: true, note: `history scanned ${row.start_at}..${row.deadline}: no crossing` });
          break;
        }
        row = this.betRow(row.id) ?? row;
        if (row.scan_to === null || row.scan_to < until) break;
      }
    }
    return more;
  }

  /** Keep the attempt (last 200) and append it to the event log. */
  private async record(a: { betId: string; offerId?: string; action: KeeperAction; ok: boolean; txHash?: Hex; error?: string; gasUsed?: string; settledBy?: Hex; note?: string }): Promise<void> {
    const ts = Date.now();
    this.sql.exec(
      'INSERT INTO attempts (ts, bet_id, offer_id, action, ok, tx_hash, error, gas_used, settled_by, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ts, a.betId, a.offerId ?? null, a.action, a.ok ? 1 : 0, a.txHash ?? null, a.error ?? null, a.gasUsed ?? null, a.settledBy ?? null, a.note ?? null,
    );
    this.sql.exec('DELETE FROM attempts WHERE id <= (SELECT MAX(id) FROM attempts) - ?', MAX_ATTEMPTS_KEPT);
    console.log(JSON.stringify({ msg: 'keeper attempt', ts, ...a }));
    try {
      await this.env.EVENT_LOG.getByName(eventLogName(this.env)).append('keeper.attempt', {
        betId: a.betId,
        action: a.action,
        ok: a.ok,
        ...(a.txHash ? { txHash: a.txHash } : {}),
        ...(a.error ? { error: a.error } : {}),
        ...(a.offerId ? { offerId: a.offerId } : {}),
        ...(a.gasUsed ? { gasUsed: a.gasUsed } : {}),
        ...(a.settledBy ? { settledBy: a.settledBy } : {}),
        ...(a.note ? { note: a.note } : {}),
      }, ts);
    } catch (err) {
      this.lastError = `event log: ${errorReason(err)}`;
    }
  }
}

type DecodedLog = {
  eventName: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: Record<string, any>;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
};
