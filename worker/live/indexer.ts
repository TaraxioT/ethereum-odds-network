// The chain indexer (DATA=live). Reads OddsBook and EnsRecordHook logs from
// the last indexed block + 1 to the head, keeps the read-model tables current
// and appends one domain event per happening. Each log is applied exactly once:
// its `txHash:logIndex` is recorded in `live_seen` in the same SQLite
// transaction as its table writes and its events. Sepolia is treated as
// reorg-free.

import { parseOddsRecord } from '../../core/odds-record';
import type { EventEnvelope, NewEvent } from '../../core/events';
import { toBigUnits, toUnitsString } from '../../core/money';
import { Outcome, SEPOLIA } from '../../core/chain';
import { keccak256, toBytes, type Hex } from 'viem';
import type { ChainReader } from './chain';
import { decodeLog, decodeParams, dnsDecode, type DecodedLog } from './decode';
import { betKey, Directory, offerKey, offerStatus, toBet, toOffer } from './model';
import { getMeta, setMeta, type BetRow, type OfferRow } from './schema';
import { cupTitle, RULES } from '../cups/model';

export interface EventSink {
  /** Insert an event row (inside the caller's transaction) and return its envelope. Must not broadcast. */
  insert(e: NewEvent & { ts: number }): EventEnvelope;
  broadcast(e: EventEnvelope): void;
}

export interface IndexOptions {
  deployBlock: bigint;
  /** Blocks per eth_getLogs call. */
  chunk?: number;
  /** eth_getLogs calls per step at most (bounds one alarm's work). */
  maxChunks?: number;
  now?: number;
}

export interface IndexResult {
  from: bigint;
  to: bigint;
  logs: number;
  events: EventEnvelope[];
}

const CURSOR = 'cursor';
/** How often a name's `class` record is re-read (it rarely changes). */
const NAME_TTL = 6 * 60 * 60_000;
/** How often a name's `odds-record` is re-read in the background (writes are indexed as they happen). */
export const RECORD_TTL = 5 * 60_000;

export function cursorOf(sql: SqlStorage, deployBlock: bigint): bigint {
  const v = getMeta(sql, CURSOR);
  return v === null ? deployBlock - 1n : BigInt(v);
}

/** Everything a log needs from the network, fetched before the synchronous apply. */
interface Prepared {
  ts: number;
  name?: { name: string; kind: 'agent' | 'person' | null; description: string | null };
  record?: string | null;
  /** The odds-record just before this write (read at the block before), when it could be read. */
  previous?: string | null;
}

export class Indexer {
  private chunk: number;

  constructor(
    private sql: SqlStorage,
    private storage: DurableObjectStorage,
    private chain: ChainReader,
    private sink: EventSink,
    /** The Cups contract to index (D79; tests pass one, the deployment's is the default). */
    private cups: Hex | null = SEPOLIA.cups,
  ) {
    this.chunk = 2_000;
  }

  /** Index from the cursor towards the head. Returns what was done. */
  async step(opts: IndexOptions): Promise<IndexResult> {
    const maxChunks = opts.maxChunks ?? 5;
    if (opts.chunk) this.chunk = opts.chunk;
    const head = await this.chain.blockNumber();
    this.backfillV2();
    const start = cursorOf(this.sql, opts.deployBlock) + 1n;
    let from = start;
    let logs = 0;
    const events: EventEnvelope[] = [];
    for (let i = 0; i < maxChunks && from <= head; i++) {
      const to = from + BigInt(this.chunk) - 1n < head ? from + BigInt(this.chunk) - 1n : head;
      let raw;
      try {
        raw = await this.chain.logs(from, to);
      } catch (err) {
        // Providers cap the range; shrink and retry on the next step.
        if (this.chunk > 10 && /range|limit|too many|exceed/i.test(String(err))) this.chunk = Math.max(10, Math.floor(this.chunk / 4));
        throw err;
      }
      const decoded = raw.map((l) => decodeLog(l, undefined, undefined, undefined, this.cups)).filter((d): d is DecodedLog => d !== null);
      logs += decoded.length;
      events.push(...(await this.apply(decoded)));
      setMeta(this.sql, CURSOR, to.toString());
      from = to + 1n;
    }
    events.push(...this.expireDue(opts.now ?? Date.now()));
    return { from: start, to: from - 1n, logs, events };
  }

  /** Apply decoded logs in chain order; skips any already seen. */
  async apply(decoded: DecodedLog[]): Promise<EventEnvelope[]> {
    // Facts shared by logs of one transaction (the hook's text, the bet a payout belongs to).
    const byTx = new Map<string, DecodedLog[]>();
    for (const d of decoded) {
      const k = d.txHash.toLowerCase();
      byTx.set(k, [...(byTx.get(k) ?? []), d]);
    }
    const out: EventEnvelope[] = [];
    for (const d of decoded) {
      if (this.seen(d.key)) continue;
      const prep = await this.prepare(d);
      const stored: EventEnvelope[] = [];
      this.storage.transactionSync(() => {
        if (this.seen(d.key)) return;
        for (const e of this.applyOne(d, prep, byTx.get(d.txHash.toLowerCase()) ?? [])) {
          const ref = { txHash: d.txHash, block: Number(d.block) };
          stored.push(this.sink.insert({ ...e, data: e.type === 'challenge.sent' ? e.data : { ...e.data, ...ref } } as NewEvent & { ts: number }));
        }
        this.sql.exec('INSERT INTO live_seen (key) VALUES (?)', d.key);
      });
      for (const e of stored) this.sink.broadcast(e);
      out.push(...stored);
    }
    return out;
  }

  /**
   * Once per v2 deployment: rewind the cursor to the v2 contracts' block so OddsBook v2, the v2 hook and Titles
   * are indexed from their start. Logs already applied (the legacy book's) are skipped by `live_seen`.
   */
  private backfillV2(): void {
    this.backfillFrom('v2_block', SEPOLIA.contractsBlock);
    // D79: Cups is deployed after the indexer has passed its block; read it from its start once.
    if (this.cups && this.cups === SEPOLIA.cups) this.backfillFrom('cups_block', SEPOLIA.cupsBlock);
    // D84: the hook that writes both sides and the new Titles start working before this Worker indexes them.
    this.backfillFrom('taker_records_block', SEPOLIA.takerRecordsBlock);
  }

  /** Once per `key` and block: rewind the cursor to `at` if it is already past it. */
  private backfillFrom(key: string, at: bigint): void {
    if (at === 0n || getMeta(this.sql, key) === at.toString()) return;
    const v = getMeta(this.sql, CURSOR);
    if (v !== null && BigInt(v) >= at) setMeta(this.sql, CURSOR, (at - 1n).toString());
    setMeta(this.sql, key, at.toString());
  }

  /** "eth-touch.title.oddsdesk.eth" for a title id (labelhash). */
  private titleName(id: Hex): string {
    const row = this.sql.exec<{ label: string }>('SELECT label FROM titles WHERE id = ?', id.toLowerCase()).toArray()[0];
    const label = row?.label ?? KNOWN_TITLES.get(id.toLowerCase()) ?? id;
    return `${label}.${SEPOLIA.titleParent}`;
  }

  private seen(key: string): boolean {
    return this.sql.exec('SELECT 1 FROM live_seen WHERE key = ?', key).toArray().length > 0;
  }

  private async prepare(d: DecodedLog): Promise<Prepared> {
    const ts = (await this.chain.blockTime(d.block)) * 1000;
    if (d.name === 'Linked') {
      const name = dnsDecode(d.args.dnsName);
      const [cls, description] = await Promise.all([this.chain.text(name, 'class'), this.chain.text(name, 'description')]);
      return { ts, name: { name, kind: kindOf(cls), description } };
    }
    if (d.name === 'RecordUpdated' && d.args.written) {
      // Read the record back from ENS (what everyone else sees); the hook's text is the fallback.
      const row = new Directory(this.sql).nameRow(d.args.account);
      let back: string | null = null;
      let previous: string | null | undefined;
      if (row) {
        const [now, before] = await Promise.allSettled([this.chain.text(row.name, 'odds-record'), this.chain.text(row.name, 'odds-record', d.block - 1n)]);
        back = now.status === 'fulfilled' ? now.value : null;
        if (before.status === 'fulfilled') previous = before.value;
      }
      return { ts, record: back, ...(previous !== undefined ? { previous } : {}) };
    }
    return { ts };
  }

  /** The synchronous part: table writes and the events they produce. */
  private applyOne(d: DecodedLog, prep: Prepared, sameTx: DecodedLog[]): Array<NewEvent & { ts: number }> {
    const { sql } = this;
    const ts = prep.ts;
    const dir = new Directory(sql);
    const tx = d.txHash;
    switch (d.name) {
      case 'OfferPosted': {
        const a = d.args;
        const params = decodeParams(a.source, a.params);
        const zero = /^0x0{40}$/i.test(a.challengeTo);
        sql.exec(
          `INSERT OR REPLACE INTO offers (id, offerer, source, params_raw, params, offerer_stake, taker_stake, offerer_remaining, taker_remaining,
             expires_at_s, deadline_s, duration_s, challenge_to, status, created_at, tx) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
          Number(a.offerId),
          a.offerer.toLowerCase(),
          a.source.toLowerCase(),
          a.params,
          params ? JSON.stringify(params) : null,
          a.offererStake.toString(),
          a.takerStake.toString(),
          a.offererStake.toString(),
          a.takerStake.toString(),
          Number(a.expiresAt),
          Number(a.deadline),
          Number(a.duration),
          zero ? null : a.challengeTo.toLowerCase(),
          ts,
          tx,
        );
        const offer = toOffer(this.offerRow(Number(a.offerId))!, dir, ts);
        if (!offer) {
          console.warn(JSON.stringify({ msg: 'offer with unknown source or feed', offerId: a.offerId.toString(), source: a.source }));
          return [];
        }
        const events: Array<NewEvent & { ts: number }> = [{ ts, type: 'offer.posted', data: { offer } }];
        if (offer.challengeTo) events.push({ ts, type: 'challenge.sent', data: { offerId: offer.id, from: offer.offerer.ensName, to: offer.challengeTo } });
        return events;
      }
      case 'OfferCancelled':
      case 'OfferExpired': {
        const id = Number(d.args.offerId);
        const row = this.offerRow(id);
        if (!row) return [];
        const wasOpen = offerStatus(row, ts) === 'open' && row.status === 'open';
        const status = d.name === 'OfferCancelled' ? 'cancelled' : 'expired';
        sql.exec("UPDATE offers SET status = ?, offerer_remaining = '0' WHERE id = ?", status, id);
        // A time-expired offer already had its offer.expired event; closing it on chain adds nothing.
        if (!wasOpen && this.seen(`expire:${id}`)) return [];
        if (!row.params) return [];
        return d.name === 'OfferCancelled'
          ? [{ ts, type: 'offer.cancelled', data: { offerId: offerKey(id), by: dir.displayName(row.offerer) } }]
          : [{ ts, type: 'offer.expired', data: { offerId: offerKey(id) } }];
      }
      case 'OfferTaken': {
        const a = d.args;
        const offerId = Number(a.offerId);
        const row = this.offerRow(offerId);
        if (row) {
          const takerLeft = toBigUnits(row.taker_remaining) - a.takerStake;
          const offererLeft = toBigUnits(row.offerer_remaining) - a.offererStake;
          sql.exec(
            'UPDATE offers SET taker_remaining = ?, offerer_remaining = ?, status = ? WHERE id = ?',
            toUnitsString(takerLeft > 0n ? takerLeft : 0n),
            toUnitsString(offererLeft > 0n ? offererLeft : 0n),
            takerLeft <= 0n ? 'taken' : row.status,
            offerId,
          );
        }
        sql.exec(
          `INSERT OR REPLACE INTO bets (id, offer_id, taker, offerer_stake, taker_stake, start_at_s, deadline_s, side_close_at_s, status, created_at, tx)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'live', ?, ?)`,
          Number(a.betId),
          offerId,
          a.taker.toLowerCase(),
          a.offererStake.toString(),
          a.takerStake.toString(),
          Number(a.startAt),
          Number(a.deadline),
          Number(a.sideCloseAt),
          ts,
          tx,
        );
        const offer = this.offerRow(offerId);
        const bet = offer ? toBet(this.betRow(Number(a.betId))!, offer, dir) : null;
        return bet ? [{ ts, type: 'offer.taken', data: { bet } }] : [];
      }
      case 'SideBet': {
        const a = d.args;
        const side = a.onYes ? 'yes' : 'no';
        sql.exec(
          'INSERT OR IGNORE INTO side_entries (key, bet_id, bettor, side, amount, at) VALUES (?, ?, ?, ?, ?, ?)',
          d.key,
          Number(a.betId),
          a.bettor.toLowerCase(),
          side,
          a.amount.toString(),
          ts,
        );
        return [{ ts, type: 'sidebet.placed', data: { betId: betKey(a.betId), party: dir.party(a.bettor), side, amount: a.amount.toString() } }];
      }
      case 'BetSettled': {
        const a = d.args;
        const outcome = a.outcome === Outcome.Yes ? 'offerer' : 'taker';
        sql.exec("UPDATE bets SET status = 'settled', outcome = ?, payout = ?, settle_tx = ? WHERE id = ?", outcome, a.payout.toString(), tx, Number(a.betId));
        // Who beat whom, for the Wire ("pairs beat touch: paid $5.45").
        const betRow = this.betRow(Number(a.betId));
        const offerRow = betRow ? this.offerRow(betRow.offer_id) : null;
        const names =
          betRow && offerRow
            ? outcome === 'offerer'
              ? { winner: dir.displayName(offerRow.offerer), loser: dir.displayName(betRow.taker) }
              : { winner: dir.displayName(betRow.taker), loser: dir.displayName(offerRow.offerer) }
            : {};
        return [{ ts, type: 'bet.settled', data: { betId: betKey(a.betId), outcome, payout: a.payout.toString(), ...names, txHash: tx } }];
      }
      case 'BetRefunded': {
        sql.exec("UPDATE bets SET status = 'refunded', settle_tx = ? WHERE id = ?", tx, Number(d.args.betId));
        return [{ ts, type: 'bet.refunded', data: { betId: betKey(d.args.betId), reason: 'no valid price at the deadline, or a tie', txHash: tx } }];
      }
      case 'PayoutClaimable': {
        const bet = sameTx.find((x) => x.name === 'BetSettled' || x.name === 'BetRefunded') as Extract<DecodedLog, { name: 'BetSettled' | 'BetRefunded' }> | undefined;
        return [{ ts, type: 'payout.claimable', data: { betId: bet ? betKey(bet.args.betId) : '', to: dir.displayName(d.args.account), amount: d.args.amount.toString() } }];
      }
      case 'RecordUpdated': {
        if (!d.args.written) return [];
        const account = d.args.account.toLowerCase();
        const value = d.args.text;
        // The value before this write: read at the block before, else the last one we stored for the name.
        const name = dir.nameRow(account)?.name ?? null;
        const stored = name ? sql.exec<{ text: string | null }>('SELECT text FROM name_records WHERE name = ?', name).toArray()[0]?.text : undefined;
        const previous = prep.previous !== undefined ? prep.previous : (stored ?? dir.recordText(account));
        sql.exec('INSERT OR REPLACE INTO records (address, text, updated_at, tx) VALUES (?, ?, ?, ?)', account, prep.record ?? value, ts, tx);
        if (name) sql.exec('INSERT OR REPLACE INTO name_records (name, text, read_at) VALUES (?, ?, ?)', name, prep.record ?? value, ts);
        // The settlement this write belongs to (RecordWritten follows in the same transaction).
        const written = sameTx.find((x) => x.name === 'RecordWritten' && x.args.account.toLowerCase() === account) as Extract<DecodedLog, { name: 'RecordWritten' }> | undefined;
        if (written) sql.exec('UPDATE bets SET record_after = ? WHERE id = ?', value, Number(written.args.betId));
        // Show a before → after only when it is one step forward (bets up by one); a wallet move or a
        // fresh index can make the stored line belong to another address, which would read as going backwards.
        const before = parseOddsRecord(previous ?? null);
        const after = parseOddsRecord(value);
        const oneStep = !!before && !!after && after.bets === before.bets + 1;
        return [{ ts, type: 'record.written', data: { name: dir.displayName(account), key: 'odds-record', value, ...(oneStep && previous !== value ? { previous: previous! } : {}), txHash: tx } }];
      }
      case 'RecordWritten':
      case 'RecordWriteFailed':
        if (d.name === 'RecordWriteFailed') console.warn(JSON.stringify({ msg: 'odds-record write failed', betId: d.args.betId.toString(), account: d.args.account }));
        return [];
      case 'Linked': {
        const n = prep.name!;
        sql.exec(
          'INSERT OR REPLACE INTO names (address, name, resolver, kind, description, checked_at) VALUES (?, ?, ?, ?, ?, ?)',
          d.args.account.toLowerCase(),
          n.name,
          d.args.resolver.toLowerCase(),
          n.kind,
          n.description,
          Date.now(),
        );
        return [];
      }
      case 'Unlinked':
        sql.exec('DELETE FROM names WHERE address = ?', d.args.account.toLowerCase());
        return [];
      case 'OfferTerms': {
        const a = d.args;
        const title = /^0x0{64}$/i.test(a.title) ? null : a.title.toLowerCase();
        sql.exec('INSERT OR REPLACE INTO offer_terms (offer_id, exclusive_until_s, title) VALUES (?, ?, ?)', Number(a.offerId), Number(a.exclusiveUntil), title);
        return [];
      }
      case 'MarkWritten': {
        const a = d.args;
        sql.exec(
          'INSERT OR REPLACE INTO marks (bet_id, loser, winner, by_name, written, at, tx) VALUES (?, ?, ?, ?, ?, ?, ?)',
          Number(a.betId), a.loser.toLowerCase(), a.winner.toLowerCase(), a.by, a.written ? 1 : 0, ts, tx,
        );
        if (!a.written) return [];
        return [{ ts, type: 'mark.written', data: { mark: { on: dir.displayName(a.loser), by: a.by, betId: betKey(a.betId), at: ts, txHash: tx } } }];
      }
      case 'TitleCreated':
        sql.exec('INSERT OR REPLACE INTO titles (id, label, topic) VALUES (?, ?, ?)', d.args.id.toLowerCase(), d.args.label, d.args.topic);
        return [];
      case 'TitleWon': {
        const a = d.args;
        const from = /^0x0{40}$/i.test(a.from) ? null : dir.displayName(a.from);
        return [{ ts, type: 'title.won', data: { title: this.titleName(a.id), holder: dir.displayName(a.holder), from, betId: betKey(a.betId), expiresAt: Number(a.expiry) * 1000 } }];
      }
      case 'TitleDefended': {
        const a = d.args;
        return [{ ts, type: 'title.defended', data: { title: this.titleName(a.id), holder: dir.displayName(a.holder), defences: Number(a.defences), betId: betKey(a.betId), expiresAt: Number(a.expiry) * 1000 } }];
      }
      case 'TitleLapsed': {
        const a = d.args;
        return [{ ts, type: 'title.lapsed', data: { title: this.titleName(a.id), holder: dir.displayName(a.holder), defences: Number(a.defences) } }];
      }
      case 'ChampionCrowned': {
        const a = d.args;
        sql.exec(
          'INSERT OR REPLACE INTO champions (hall_label, title_id, holder, defences, citation, at, tx) VALUES (?, ?, ?, ?, ?, ?, ?)',
          a.hallLabel, a.id.toLowerCase(), a.holder.toLowerCase(), Number(a.defences), a.citation, ts, tx,
        );
        const champion = { name: `${a.hallLabel}.${SEPOLIA.hallParent}`, holder: dir.displayName(a.holder), citation: a.citation, at: ts, txHash: tx };
        return [{ ts, type: 'champion.crowned', data: { champion } }];
      }
      // D79: a cup is announced once it has its ENS name (the name is how everyone refers to it).
      case 'CupLaunched': {
        const a = d.args;
        sql.exec(
          'INSERT OR REPLACE INTO cups (id, launcher, bounty, rule, wins_needed, starts_at_s, ends_at_s, name) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
          Number(a.cupId), a.launcher.toLowerCase(), a.bounty.toString(), Number(a.rule), Number(a.winsNeeded), Number(a.startsAt), Number(a.endsAt),
        );
        return [];
      }
      case 'CupNamed': {
        const name = dnsDecode(d.args.dnsName);
        sql.exec('UPDATE cups SET name = ? WHERE id = ?', name, Number(d.args.cupId));
        const row = this.cupRow(Number(d.args.cupId));
        if (!row) return [];
        return [
          {
            ts,
            type: 'cup.launched',
            data: {
              cup: name,
              title: cupTitle(name),
              launcher: dir.displayName(row.launcher),
              bounty: row.bounty,
              winsNeeded: row.wins_needed,
              rule: RULES[row.rule] ?? 'house-offers',
              startsAt: row.starts_at_s * 1000,
              endsAt: row.ends_at_s * 1000,
            },
          },
        ];
      }
      case 'CupWon': {
        const a = d.args;
        const name = this.cupRow(Number(a.cupId))?.name ?? `cup ${a.cupId}`;
        const betIds = [...a.betIds].map((id) => betKey(id));
        return [{ ts, type: 'cup.won', data: { cup: name, title: cupTitle(name), winner: dir.displayName(a.winner), bounty: a.bounty.toString(), betIds } }];
      }
      case 'CupRefunded': {
        const a = d.args;
        const name = this.cupRow(Number(a.cupId))?.name ?? `cup ${a.cupId}`;
        return [{ ts, type: 'cup.refunded', data: { cup: name, title: cupTitle(name), launcher: dir.displayName(a.launcher), bounty: a.bounty.toString() } }];
      }
    }
  }

  private cupRow(id: number): { launcher: string; bounty: string; rule: number; wins_needed: number; starts_at_s: number; ends_at_s: number; name: string | null } | null {
    return this.sql.exec<{ launcher: string; bounty: string; rule: number; wins_needed: number; starts_at_s: number; ends_at_s: number; name: string | null }>('SELECT * FROM cups WHERE id = ?', id).toArray()[0] ?? null;
  }

  /** Offers whose take window passed without an on-chain close: mark expired, once. */
  expireDue(now: number): EventEnvelope[] {
    const due = this.sql.exec<OfferRow>("SELECT * FROM offers WHERE status = 'open' AND params IS NOT NULL").toArray().filter((r) => offerStatus(r, now) === 'expired');
    const out: EventEnvelope[] = [];
    for (const r of due) {
      const key = `expire:${r.id}`;
      if (this.seen(key)) continue;
      this.storage.transactionSync(() => {
        out.push(this.sink.insert({ ts: Math.min(now, r.expires_at_s * 1000 + 1000), type: 'offer.expired', data: { offerId: offerKey(r.id) } }));
        this.sql.exec('INSERT INTO live_seen (key) VALUES (?)', key);
      });
    }
    for (const e of out) this.sink.broadcast(e);
    return out;
  }

  /** Re-read `class`/`description` of names checked long ago (or never). */
  async refreshNames(now: number, max = 3): Promise<void> {
    const stale = this.sql
      .exec<{ address: string; name: string }>('SELECT address, name FROM names WHERE checked_at IS NULL OR checked_at < ? LIMIT ?', now - NAME_TTL, max)
      .toArray();
    for (const r of stale) {
      const [cls, description] = await Promise.all([this.chain.text(r.name, 'class'), this.chain.text(r.name, 'description')]);
      this.sql.exec('UPDATE names SET kind = ?, description = ?, checked_at = ? WHERE address = ?', kindOf(cls), description, now, r.address);
    }
    await this.refreshRecords(now, max);
  }

  /**
   * Re-read names' ENS odds-record (never read first, then the oldest). Writes are indexed as they
   * happen; this catches what the hook's logs can't show (a record written for a wallet the name
   * no longer uses, a name linked before the indexer saw it).
   */
  async refreshRecords(now: number, max = 3): Promise<void> {
    const due = this.sql
      .exec<{ name: string }>(
        `SELECT n.name AS name FROM (SELECT DISTINCT name FROM names) n LEFT JOIN name_records r ON r.name = n.name
         WHERE r.read_at IS NULL OR r.read_at < ? ORDER BY COALESCE(r.read_at, 0) LIMIT ?`,
        now - RECORD_TTL,
        max,
      )
      .toArray();
    for (const r of due) {
      const text = await this.chain.text(r.name, 'odds-record');
      // A name that stopped resolving reads null: keep the last text it had (only the read time moves),
      // so the board and the fleet keep showing the same record.
      if (text === null) this.sql.exec('UPDATE name_records SET read_at = ? WHERE name = ?', now, r.name);
      else this.sql.exec('INSERT OR REPLACE INTO name_records (name, text, read_at) VALUES (?, ?, ?)', r.name, text, now);
    }
  }

  private offerRow(id: number): OfferRow | null {
    return this.sql.exec<OfferRow>('SELECT * FROM offers WHERE id = ?', id).toArray()[0] ?? null;
  }

  private betRow(id: number): BetRow | null {
    return this.sql.exec<BetRow>('SELECT * FROM bets WHERE id = ?', id).toArray()[0] ?? null;
  }
}

function kindOf(cls: string | null): 'agent' | 'person' {
  return cls?.trim().toLowerCase() === 'agent' ? 'agent' : 'person';
}

/** Labelhash -> label for the titles created at deploy (TitleCreated fills the table for any later ones). */
const KNOWN_TITLES = new Map<string, string>(
  ['eth-touch', 'eth-close', 'btc-close', 'eth-btc', 'sol-sprint'].map((l) => [keccak256(toBytes(l)).toLowerCase(), l]),
);
