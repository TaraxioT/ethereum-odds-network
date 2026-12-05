// The keeper: one object that watches deadlines and touch lines and settles bets on Durable
// Object alarms (not Workflows). It runs only when DATA=live and signs with RELAYER_PRIVATE_KEY.
//
// It tracks chain state itself from OddsBook logs (cursor in SQLite, from the deploy block), so it
// works without the indexer. Jobs, each tried on its own schedule:
//   - settle deadline bets at deadline + 2 s with the Hermes updates at exactly the needed seconds;
//   - watch touch / big-move bets every ~3 s and settle Yes as soon as a crossing is proven;
//   - settle with an empty proof (refund, or No for touch) after deadline + GRACE + 30 s;
//   - expire offers past expiresAt that still hold unmatched stake.
// Every attempt is kept (last 200) and appended to the event log as `keeper.attempt`.

import { DurableObject } from 'cloudflare:workers';
import type { Hex, PublicClient } from 'viem';
import { oddsBookAbi } from '../../core/abi';
import { BOOKS, SEPOLIA, stateName } from '../../core/chain';
import { vacateLapsed } from '../names/titles';
import type { KeeperAction, KeeperAttempt, TemplateId } from '../../core/types';
import { eventLogName } from './event-log';
import { errorReason, Relayer, publicClientFor } from '../keeper/chain';
import { linkedName, readText } from '../keeper/ens';
import { HermesClient, HermesError } from '../keeper/hermes';
import { crosses, planFor, type Plan } from '../keeper/plan';
import { deadlineProof, touchProof } from '../keeper/proof';
import {
  deadlineDecision,
  EXPIRE_DELAY_S,
  LOG_POLL_MS,
  retryDelayMs,
  touchDecision,
  touchWatching,
  TOUCH_POLL_MS,
  type Decision,
} from '../keeper/schedule';

export const KEEPER_NAME = stateName('keeper');
const MAX_ATTEMPTS_KEPT = 200;
const POKED_AT = 'pokedAt';
/** An instance not poked for this long stops its alarm loop. */
export const RETIRE_AFTER_MS = 5 * 60_000;
const LOG_CHUNK = 5_000;

export interface KeeperPending {
  betId: string;
  template: TemplateId | 'unknown';
  /** Unix ms. */
  deadline: number;
  secondsLeft: number;
  /** Touch-style: unix seconds of a crossing seen but not yet settled. */
  touchSeenAt?: number;
  failures: number;
  lastError?: string;
}

export interface KeeperAttemptRow extends KeeperAttempt {
  offerId?: string;
  gasUsed?: string;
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
  address: Hex | null;
  cursor: number | null;
  alarmAt: number | null;
  hermesBlockedUntil: number | null;
  lastError: string | null;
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
};

const OUTCOME = ['pending', 'yes', 'no', 'refund'] as const;

export class Keeper extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private hermes: HermesClient;
  private relayer: Relayer | null = null;
  private pub: PublicClient | null = null;
  private lastError: string | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.hermes = new HermesClient({ apiKey: env.PYTH_API_KEY });
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS offers (
          id INTEGER PRIMARY KEY, offerer TEXT NOT NULL, source TEXT NOT NULL, params TEXT NOT NULL,
          offerer_remaining TEXT NOT NULL, taker_remaining TEXT NOT NULL,
          expires_at INTEGER NOT NULL, deadline INTEGER NOT NULL, duration INTEGER NOT NULL,
          open INTEGER NOT NULL, closed TEXT, block INTEGER NOT NULL,
          failures INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS bets (
          id INTEGER PRIMARY KEY, offer_id INTEGER NOT NULL, offerer TEXT NOT NULL, taker TEXT NOT NULL,
          source TEXT NOT NULL, params TEXT, start_at INTEGER NOT NULL, deadline INTEGER NOT NULL,
          side_close_at INTEGER NOT NULL, block INTEGER NOT NULL,
          status TEXT NOT NULL, outcome INTEGER, winner TEXT, payout TEXT, settle_tx TEXT, settled_block INTEGER,
          by_keeper INTEGER NOT NULL DEFAULT 0, record_written INTEGER, ens_name TEXT, record_after TEXT,
          record_read INTEGER NOT NULL DEFAULT 0,
          failures INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0, last_error TEXT,
          start_data TEXT, start_wad TEXT, touch_t INTEGER
        );
        CREATE TABLE IF NOT EXISTS side_bets (
          tx TEXT NOT NULL, log_index INTEGER NOT NULL, bet_id INTEGER NOT NULL, bettor TEXT NOT NULL,
          on_yes INTEGER NOT NULL, amount TEXT NOT NULL, block INTEGER NOT NULL, PRIMARY KEY (tx, log_index)
        );
        CREATE TABLE IF NOT EXISTS attempts (
          id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, bet_id TEXT, offer_id TEXT,
          action TEXT NOT NULL, ok INTEGER NOT NULL, tx_hash TEXT, error TEXT, gas_used TEXT
        );
      `);
    });
  }

  private get live(): boolean {
    // KEEPER_ENABLED=false (a local Worker against Sepolia) leaves settlement to the deployed keeper.
    return this.env.DATA === 'live' && (this.env as unknown as { KEEPER_ENABLED?: string }).KEEPER_ENABLED !== 'false';
  }

  private client(): PublicClient {
    this.pub ??= publicClientFor(this.env);
    return this.pub;
  }

  private signer(): Relayer {
    this.relayer ??= new Relayer(this.env);
    return this.relayer;
  }

  private meta(key: string): string | null {
    return this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, value);
  }

  // ------------------------------------------------------------------ RPC

  /** Make sure the alarm is scheduled (cron and /admin/status call this). No-op unless DATA=live. */
  async poke(): Promise<{ enabled: boolean; alarmAt: number | null }> {
    if (!this.live) return { enabled: false, alarmAt: null };
    await this.ctx.storage.put(POKED_AT, Date.now());
    const at = await this.ctx.storage.getAlarm();
    if (at === null || at > Date.now() + LOG_POLL_MS * 2) {
      await this.ctx.storage.setAlarm(Date.now() + 100);
      return { enabled: true, alarmAt: Date.now() + 100 };
    }
    return { enabled: true, alarmAt: at };
  }

  async status(limit = 50): Promise<KeeperStatus> {
    const now = Date.now();
    const attempts = this.sql
      .exec<{ ts: number; bet_id: string | null; offer_id: string | null; action: string; ok: number; tx_hash: string | null; error: string | null; gas_used: string | null }>(
        'SELECT * FROM attempts ORDER BY id DESC LIMIT ?',
        Math.max(1, Math.min(MAX_ATTEMPTS_KEPT, limit)),
      )
      .toArray()
      .map((r) => ({
        betId: r.bet_id ?? '',
        ...(r.offer_id ? { offerId: r.offer_id } : {}),
        action: r.action as KeeperAction,
        at: r.ts,
        ok: r.ok === 1,
        ...(r.tx_hash ? { txHash: r.tx_hash as Hex } : {}),
        ...(r.error ? { error: r.error } : {}),
        ...(r.gas_used ? { gasUsed: r.gas_used } : {}),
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
    const cursor = this.meta('cursor');
    return {
      enabled: this.live,
      address: this.live && this.env.RELAYER_PRIVATE_KEY ? this.signer().account.address : null,
      cursor: cursor === null ? null : Number(cursor),
      alarmAt: await this.ctx.storage.getAlarm(),
      hermesBlockedUntil: this.hermes.blockedUntil > now ? this.hermes.blockedUntil : null,
      lastError: this.lastError,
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
    // The cron pokes the current keeper every minute. An instance nobody pokes (an earlier parent's keeper,
    // D60) stops here instead of racing the current one for the same bets and the relayer's nonce.
    const pokedAt = await this.ctx.storage.get<number>(POKED_AT);
    if (pokedAt === undefined || Date.now() - pokedAt > RETIRE_AFTER_MS) return;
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

    // Offers to expire.
    for (const o of this.sql.exec<OfferRow>('SELECT * FROM offers WHERE open = 1').toArray()) {
      const due = Math.max((o.expires_at + EXPIRE_DELAY_S) * 1000, o.next_attempt_at);
      if (Date.now() < due) {
        soon(due);
        continue;
      }
      if (BigInt(o.offerer_remaining) === 0n) continue;
      await this.expire(o);
      soon(Date.now() + 2_000);
    }

    // Bets.
    const bets = this.sql.exec<BetRow>("SELECT * FROM bets WHERE status = 'live' ORDER BY deadline ASC").toArray();
    const watch: Array<{ bet: BetRow; plan: Plan }> = [];
    for (const bet of bets) {
      let plan: Plan;
      try {
        plan = planFor(bet.source as Hex, (bet.params ?? '0x') as Hex);
      } catch (err) {
        this.lastError = `bet ${bet.id}: ${errorReason(err)}`;
        continue;
      }
      const state = { startAt: bet.start_at, deadline: bet.deadline, nextAttemptAt: bet.next_attempt_at, touchSeenAt: bet.touch_t };
      const d: Decision = plan.touch ? touchDecision(state, Date.now()) : deadlineDecision(plan, state, Date.now());
      if (plan.touch && d.kind === 'wait' && touchWatching(state, Date.now())) watch.push({ bet, plan });
      if (d.kind === 'wait') {
        soon(d.until);
        continue;
      }
      await this.settle(bet, plan, d);
      soon(Date.now() + 2_000);
    }

    // Touch watching: one Hermes request for every live touch line.
    if (watch.length) {
      await this.watchTouches(watch);
      soon(Date.now() + TOUCH_POLL_MS);
    }

    await this.readBackRecords();
    await this.titleLapses();
    return next;
  }

  // ----------------------------------------------------------------- logs

  private async syncLogs(): Promise<void> {
    const pub = this.client();
    const latest = Number(await pub.getBlockNumber());
    // Once per v2 deployment, rewind to the v2 block so OddsBook v2 is read from its start (INSERT OR IGNORE
    // keeps the legacy rows already seen).
    if (SEPOLIA.contractsBlock > 0n && this.meta('v2_block') !== String(SEPOLIA.contractsBlock)) {
      const cur = this.meta('cursor');
      if (cur !== null && BigInt(cur) > SEPOLIA.contractsBlock) this.setMeta('cursor', String(SEPOLIA.contractsBlock));
      this.setMeta('v2_block', String(SEPOLIA.contractsBlock));
    }
    let from = Number(this.meta('cursor') ?? SEPOLIA.deployBlock);
    let chunk = LOG_CHUNK;
    while (from <= latest) {
      const to = Math.min(latest, from + chunk - 1);
      let logs;
      try {
        logs = await pub.getContractEvents({ address: [...BOOKS], abi: oddsBookAbi, fromBlock: BigInt(from), toBlock: BigInt(to) });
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
    return this.sql.exec('SELECT 1 FROM attempts WHERE tx_hash = ? AND ok = 1', txHash).toArray().length > 0;
  }

  /** Read each new settlement's `odds-record` back through the Universal Resolver at its block. */
  /** Titles whose lease ended undefended: record the lapse on chain (Titles.vacate), at most once a minute. */
  private async titleLapses(): Promise<void> {
    const last = Number(this.meta('titles_checked_at') ?? 0);
    if (Date.now() - last < 60_000) return;
    this.setMeta('titles_checked_at', String(Date.now()));
    try {
      for (const v of await vacateLapsed(this.env)) {
        await this.record({ betId: '', action: 'vacate', ok: true, txHash: v.txHash, offerId: v.title });
      }
    } catch (err) {
      this.lastError = `titles: ${errorReason(err)}`;
    }
  }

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

  // ----------------------------------------------------------------- jobs

  private async settle(bet: BetRow, plan: Plan, d: Exclude<Decision, { kind: 'wait' }>): Promise<void> {
    const empty = d.kind === 'empty';
    const action: KeeperAction = empty ? 'refund' : 'settle';
    let proof: Hex = '0x';
    try {
      if (!empty) {
        proof = plan.touch
          ? await touchProof(
              plan,
              { startAt: bet.start_at, deadline: bet.deadline, touchAt: bet.touch_t!, startData: bet.start_data ? (JSON.parse(bet.start_data) as Hex[]) : null },
              this.hermes,
            )
          : await deadlineProof(plan, { startAt: bet.start_at, deadline: bet.deadline }, this.hermes);
      }
      const res = await this.signer().send({ functionName: 'settle', args: [BigInt(bet.id), proof] });
      if (!res.ok) throw new Error(`settle tx ${res.txHash} reverted`);
      this.sql.exec('UPDATE bets SET next_attempt_at = ?, last_error = NULL WHERE id = ?', Date.now() + 30_000, bet.id);
      await this.record({ betId: String(bet.id), action, ok: true, txHash: res.txHash, gasUsed: String(res.gasUsed), ...(empty ? { error: d.reason } : {}) });
      await this.syncLogs().catch(() => undefined);
    } catch (err) {
      const reason = errorReason(err);
      const failures = bet.failures + 1;
      // Settled by someone else: the next log sync marks it; don't hammer.
      const delay = /BetNotLive/.test(reason)
        ? 30_000
        : retryDelayMs(failures, err instanceof HermesError && err.retryAfterS ? { retryAfterS: err.retryAfterS } : {});
      this.sql.exec('UPDATE bets SET failures = ?, next_attempt_at = ?, last_error = ? WHERE id = ?', failures, Date.now() + delay, reason, bet.id);
      await this.record({ betId: String(bet.id), action, ok: false, error: reason });
    }
  }

  private async expire(o: OfferRow): Promise<void> {
    try {
      const res = await this.signer().send({ functionName: 'expireOffer', args: [BigInt(o.id)] });
      if (!res.ok) throw new Error(`expireOffer tx ${res.txHash} reverted`);
      this.sql.exec('UPDATE offers SET next_attempt_at = ? WHERE id = ?', Date.now() + 30_000, o.id);
      await this.record({ betId: '', offerId: String(o.id), action: 'expire', ok: true, txHash: res.txHash, gasUsed: String(res.gasUsed) });
      await this.syncLogs().catch(() => undefined);
    } catch (err) {
      const reason = errorReason(err);
      const failures = o.failures + 1;
      if (/OfferClosed/.test(reason)) {
        this.sql.exec("UPDATE offers SET open = 0, closed = COALESCE(closed, 'closed') WHERE id = ?", o.id);
      } else {
        const delay = /OfferNotExpired/.test(reason) ? 6_000 : retryDelayMs(failures);
        this.sql.exec('UPDATE offers SET failures = ?, next_attempt_at = ? WHERE id = ?', failures, Date.now() + delay, o.id);
      }
      await this.record({ betId: '', offerId: String(o.id), action: 'expire', ok: false, error: reason });
    }
  }

  /** Big move needs the start price; then one `latest` request covers every watched line. */
  private async watchTouches(watch: Array<{ bet: BetRow; plan: Plan }>): Promise<void> {
    const ready: Array<{ bet: BetRow; plan: Plan }> = [];
    for (const w of watch) {
      if (!w.plan.needsStart || w.bet.start_wad) {
        ready.push(w);
        continue;
      }
      if (Date.now() < (w.bet.start_at + 2) * 1000 || Date.now() < w.bet.next_attempt_at) continue;
      try {
        const u = await this.hermes.updateAt(w.plan.feeds, w.bet.start_at);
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
      await this.record({ betId: String(bet.id), action: 'touch-check', ok: true, error: `crossing seen at ${p.publishTime} (price ${p.wad})` });
      // Settle right away, while the update is fresh.
      await this.settle({ ...bet, touch_t: p.publishTime }, plan, { kind: 'proof' });
    }
  }

  /** Keep the attempt (last 200) and append it to the event log. */
  private async record(a: { betId: string; offerId?: string; action: KeeperAction; ok: boolean; txHash?: Hex; error?: string; gasUsed?: string }): Promise<void> {
    const ts = Date.now();
    this.sql.exec(
      'INSERT INTO attempts (ts, bet_id, offer_id, action, ok, tx_hash, error, gas_used) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ts, a.betId, a.offerId ?? null, a.action, a.ok ? 1 : 0, a.txHash ?? null, a.error ?? null, a.gasUsed ?? null,
    );
    this.sql.exec('DELETE FROM attempts WHERE id <= (SELECT MAX(id) FROM attempts) - ?', MAX_ATTEMPTS_KEPT);
    console.log(JSON.stringify({ msg: 'keeper attempt', ...a }));
    try {
      await this.env.EVENT_LOG.getByName(eventLogName(this.env)).append('keeper.attempt', {
        betId: a.betId,
        action: a.action,
        ok: a.ok,
        ...(a.txHash ? { txHash: a.txHash } : {}),
        ...(a.error ? { error: a.error } : {}),
        ...(a.offerId ? { offerId: a.offerId } : {}),
        ...(a.gasUsed ? { gasUsed: a.gasUsed } : {}),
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
