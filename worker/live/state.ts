// The live read model (DATA=live), owned by the EventLog Durable Object: the
// alarm-driven indexer and price service, and the reads behind the REST API.
// Every response has the same shape as its fixtures twin in worker/api.ts.

import type { BetResponse, BoardResponse, ChampionsResponse, TitleMoment, FeedInfo, FeedResponse, MarksResponse, OfferResponse, PeopleResponse, PersonSummary, PricesResponse } from '../../core/api';
import { SEPOLIA } from '../../core/chain';
import { assetLabel } from '../../core/describe';
import type { EventEnvelope } from '../../core/events';
import { FEEDS } from '../../core/feeds';
import { toBigUnits } from '../../core/money';
import { BASE_PRICES, marketOpenAt, nextMarketOpen } from '../../core/prices';
import { feedsOf } from '../../core/settle';
import { PITCH_MAX, type Bet, type Hex, type Offer, type Profile, type ProfileRecord } from '../../core/types';
import { takeOptions } from '../book';
import { viemChain, type ChainReader } from './chain';
import { Indexer, type EventSink } from './indexer';
import { betKey, chainId, Directory, START_DELAY_S, toBet, toOffer, toSidePool } from './model';
import { PriceService, type Fetcher } from './prices';
import { isFixedLine } from './params';
import { currentName } from '../agents/roster';
import type { SettledBet } from '../cups/model';
import { createLiveTables, type BetRow, type ChampionRow, type MarkRow, type OfferRow, type SideRow } from './schema';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Alarm period while someone is watching or a bet is live, and while idle. */
export const ACTIVE_EVERY = 4_000;
export const IDLE_EVERY = 30_000;
/** Poll prices only while someone has read or listened this recently. */
const WATCHED_FOR = 2 * MINUTE;

export interface ProfileResponse {
  now: number;
  profile: Profile;
  offers: Offer[];
  bets: Bet[];
}

export class NotFound extends Error {}

export interface LiveDeps {
  chain?: ChainReader;
  fetcher?: Fetcher;
  deployBlock?: bigint;
  /** The Cups contract to index (default: the deployment's). */
  cups?: Hex | null;
}

export class LiveState {
  readonly indexer: Indexer;
  readonly prices: PriceService;
  private lastRead = 0;
  private lastWasPoll = false;
  private deployBlock: bigint;

  constructor(
    private ctx: DurableObjectState,
    env: Env,
    private sink: EventSink & { sockets(): number },
    deps: LiveDeps = {},
  ) {
    createLiveTables(ctx.storage.sql);
    this.indexer = new Indexer(ctx.storage.sql, ctx.storage, deps.chain ?? viemChain(env), sink, deps.cups === undefined ? SEPOLIA.cups : deps.cups);
    this.prices = new PriceService(ctx.storage.sql, env.PYTH_API_KEY, deps.fetcher);
    this.deployBlock = deps.deployBlock ?? SEPOLIA.deployBlock;
  }

  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  /** Mark a read (keeps prices polling) and make sure the alarm is armed. */
  async touch(now = Date.now()): Promise<void> {
    this.lastRead = now;
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + 50);
  }

  private watched(now: number): boolean {
    return this.sink.sockets() > 0 || now - this.lastRead < WATCHED_FOR;
  }

  /** One alarm's work. Returns the delay until the next one. Never throws. */
  async tick(now = Date.now()): Promise<number> {
    const errors: string[] = [];
    const liveBets = () => this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM bets WHERE status = 'live'").one().n;
    try {
      await this.indexer.step({ deployBlock: this.deployBlock, now });
    } catch (err) {
      errors.push(`index: ${String(err)}`);
    }
    try {
      // Keep the trail of a live bet whole even when nobody is watching it.
      const polling = this.watched(now) || liveBets() > 0;
      const pending = this.pendingBetPrices(now);
      if (pending && (this.lastWasPoll || !polling)) {
        if (this.prices.canRequest(now)) await this.fillBetPrice(pending, now);
        this.lastWasPoll = false;
      } else if (polling) {
        await this.prices.poll(now);
        this.lastWasPoll = true;
      }
    } catch (err) {
      errors.push(`prices: ${String(err)}`);
    }
    try {
      await this.indexer.refreshNames(now);
    } catch (err) {
      errors.push(`names: ${String(err)}`);
    }
    if (errors.length > 0) console.error(JSON.stringify({ msg: 'live tick', errors }));
    return this.watched(now) || liveBets() > 0 || this.pendingBetPrices(now) ? ACTIVE_EVERY : IDLE_EVERY;
  }

  // ---- oracle prices at a bet's start and deadline -------------------------

  private pendingBetPrices(now: number): { bet: BetRow; at: 'start' | 'end'; t: number; symbols: string[] } | null {
    const rows = this.sql
      .exec<BetRow & { params: string | null }>(
        `SELECT b.*, o.params AS params FROM bets b JOIN offers o ON o.id = b.offer_id
         WHERE o.params IS NOT NULL AND b.created_at > ? AND (
           (b.start_at_s * 1000 <= ? AND NOT EXISTS (SELECT 1 FROM bet_prices p WHERE p.bet_id = b.id AND p.at = 'start')) OR
           (b.deadline_s * 1000 <= ? AND NOT EXISTS (SELECT 1 FROM bet_prices p WHERE p.bet_id = b.id AND p.at = 'end')))
         ORDER BY b.id DESC LIMIT 1`,
        now - 8 * 24 * HOUR,
        now - 3_000,
        now - 3_000,
      )
      .toArray();
    const r = rows[0];
    if (!r) return null;
    const symbols = feedsOf(JSON.parse(r.params!));
    const hasStart = this.sql.exec("SELECT 1 FROM bet_prices WHERE bet_id = ? AND at = 'start'", r.id).toArray().length > 0;
    return hasStart ? { bet: r, at: 'end', t: r.deadline_s, symbols } : { bet: r, at: 'start', t: r.start_at_s, symbols };
  }

  private async fillBetPrice(p: { bet: BetRow; at: 'start' | 'end'; t: number; symbols: string[] }, now: number): Promise<void> {
    const got = await this.prices.at(p.symbols, p.t, now);
    for (const s of p.symbols) {
      const v = got[s];
      this.sql.exec('INSERT OR REPLACE INTO bet_prices (bet_id, symbol, at, t, price) VALUES (?, ?, ?, ?, ?)', p.bet.id, s, p.at, v?.t ?? p.t * 1000, v?.price ?? null);
    }
  }

  private startPrices(betId: number): Record<string, number> {
    const rows = this.sql.exec<{ symbol: string; price: number | null }>("SELECT symbol, price FROM bet_prices WHERE bet_id = ? AND at = 'start'", betId).toArray();
    return Object.fromEntries(rows.filter((r) => r.price !== null).map((r) => [r.symbol, r.price!]));
  }

  // ---- reads ----------------------------------------------------------------

  private latestSeq(): number {
    return this.sql.exec<{ seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').one().seq;
  }

  private offerRow(id: number): OfferRow | null {
    return this.sql.exec<OfferRow>('SELECT * FROM offers WHERE id = ?', id).toArray()[0] ?? null;
  }

  private bet(row: BetRow, dir: Directory): Bet | null {
    const offer = this.offerRow(row.offer_id);
    return offer ? toBet(row, offer, dir, this.startPrices(row.id)) : null;
  }

  private sidePool(betId: number, dir: Directory) {
    const entries = this.sql.exec<SideRow>('SELECT * FROM side_entries WHERE bet_id = ? ORDER BY at ASC, key ASC', betId).toArray();
    return toSidePool(betId, entries, dir);
  }

  private peopleOf(dir: Directory, addresses: Iterable<string>): Record<string, PersonSummary> {
    const out: Record<string, PersonSummary> = {};
    for (const a of addresses) {
      const s = dir.summary(a);
      out[s.name] = s;
    }
    return out;
  }

  /** Make sure there is a fresh-enough price to show (a request after an idle spell). */
  private async freshPrices(now: number): Promise<void> {
    const eth = this.prices.latest('ETH/USD');
    if (eth && now - eth.t < 30_000) return;
    if (!this.prices.canRequest(now)) return;
    try {
      await this.prices.poll(now);
    } catch (err) {
      console.error(JSON.stringify({ msg: 'price poll failed', error: String(err) }));
    }
  }

  private feeds(now: number): FeedInfo[] {
    return FEEDS.map((f) => {
      const open = marketOpenAt(f.symbol, now);
      const next = open ? null : nextMarketOpen(f.symbol, now);
      const price = this.prices.latest(f.symbol)?.price ?? BASE_PRICES[f.symbol] ?? 0;
      return {
        symbol: f.symbol,
        label: f.label,
        assetClass: f.assetClass,
        price,
        marketOpen: open,
        ...(next !== null ? { nextOpen: next } : {}),
        relativeOnly: price < 1,
      };
    });
  }

  private openOffers(dir: Directory, now: number, offerer?: string): Offer[] {
    const rows = offerer
      ? this.sql.exec<OfferRow>("SELECT * FROM offers WHERE status = 'open' AND offerer = ?", offerer).toArray()
      : this.sql.exec<OfferRow>("SELECT * FROM offers WHERE status = 'open'").toArray();
    return rows
      .map((r) => toOffer(r, dir, now))
      .filter((o): o is Offer => o !== null && o.status === 'open' && now < o.deadline)
      .sort((a, b) => a.deadline - b.deadline);
  }

  /** GET /api/feed */
  async feed(after: number, limit: number): Promise<FeedResponse> {
    await this.touch();
    const rows = this.sql
      .exec<{ seq: number; ts: number; type: string; data: string }>('SELECT seq, ts, type, data FROM events WHERE seq > ? ORDER BY seq DESC LIMIT ?', after, limit)
      .toArray();
    const events = rows.map((r) => ({ seq: r.seq, ts: r.ts, type: r.type, data: JSON.parse(r.data) }) as EventEnvelope);
    return { now: Date.now(), latestSeq: this.latestSeq(), events };
  }

  /** GET /api/offers */
  async board(): Promise<BoardResponse> {
    const now = Date.now();
    await this.touch(now);
    await this.freshPrices(now);
    const dir = new Directory(this.sql);
    const offers = this.openOffers(dir, now);
    // Live bets and the last 6 hours; on a quiet board, the latest finished bets of the week too.
    let betRows = this.sql.exec<BetRow>("SELECT * FROM bets WHERE status = 'live' OR deadline_s * 1000 > ? ORDER BY deadline_s ASC", now - 6 * HOUR).toArray();
    if (betRows.length < 10) {
      const have = new Set(betRows.map((b) => b.id));
      const more = this.sql
        .exec<BetRow>('SELECT * FROM bets WHERE deadline_s * 1000 > ? ORDER BY deadline_s DESC LIMIT ?', now - 7 * 24 * HOUR, 10)
        .toArray()
        .filter((b) => !have.has(b.id));
      betRows = [...betRows, ...more.slice(0, 10 - betRows.length)].sort((a, b) => a.deadline_s - b.deadline_s);
    }
    const bets = betRows.map((r) => this.bet(r, dir)).filter((b): b is Bet => b !== null);
    const addrs = new Set<string>();
    for (const o of offers) addrs.add(o.offerer.address);
    for (const b of bets) {
      addrs.add(b.offer.offerer.address);
      addrs.add(b.taker.address);
    }
    const sidePools = betRows.map((r) => this.sidePool(r.id, dir));
    for (const p of sidePools) for (const e of p.entries) addrs.add(e.party.address);
    return { now, latestSeq: this.latestSeq(), offers, bets, sidePools, people: this.peopleOf(dir, addrs), feeds: this.feeds(now) };
  }

  private blockedReason(o: Offer, now: number): string | undefined {
    if (o.status === 'taken') return 'This offer has been taken in full.';
    if (o.status === 'cancelled') return 'The offerer cancelled this offer.';
    if (o.status === 'expired' || now >= o.expiresAt) return 'This offer has expired.';
    if (now >= o.deadline) return 'The deadline has passed.';
    // D76: a fixed-line question may be taken while its market is closed if the deadline falls in open hours.
    const closed = isFixedLine(o.params) ? feedsOf(o.params).find((f) => !marketOpenAt(f, o.deadline)) : feedsOf(o.params).find((f) => !marketOpenAt(f, now + START_DELAY_S * 1000));
    if (closed) return isFixedLine(o.params) ? `The ${assetLabel(closed)} market is closed at the deadline.` : `The ${assetLabel(closed)} market is closed.`;
    return undefined;
  }

  /** GET /api/offers/:id */
  async offer(id: string): Promise<OfferResponse> {
    const now = Date.now();
    await this.touch(now);
    const n = chainId(id, 'o');
    const row = n === null ? null : this.offerRow(n);
    const dir = new Directory(this.sql);
    const offer = row ? toOffer(row, dir, now) : null;
    if (!row || !offer) throw new NotFound(`no offer ${id}`);
    await this.freshPrices(now);
    const blocked = this.blockedReason(offer, now);
    const bets = this.sql
      .exec<BetRow>('SELECT * FROM bets WHERE offer_id = ? ORDER BY id ASC', row.id)
      .toArray()
      .map((r) => this.bet(r, dir))
      .filter((b): b is Bet => b !== null);
    const addrs = [row.offerer, ...bets.map((b) => b.taker.address)];
    return {
      now,
      offer,
      takeOptions: blocked ? [] : takeOptions(toBigUnits(row.taker_remaining)),
      people: this.peopleOf(dir, addrs),
      ethUsd: this.prices.latest('ETH/USD')?.price ?? BASE_PRICES['ETH/USD']!,
      bets,
      ...(blocked ? { blocked } : {}),
    };
  }

  /** GET /api/bets/:id */
  async betById(id: string): Promise<BetResponse> {
    const now = Date.now();
    await this.touch(now);
    const n = chainId(id, 'b');
    const row = n === null ? null : (this.sql.exec<BetRow>('SELECT * FROM bets WHERE id = ?', n).toArray()[0] ?? null);
    const dir = new Directory(this.sql);
    const bet = row ? this.bet(row, dir) : null;
    if (!row || !bet) throw new NotFound(`no bet ${id}`);
    const sidePool = this.sidePool(row.id, dir);
    const addrs = [bet.offer.offerer.address, bet.taker.address, ...sidePool.entries.map((e) => e.party.address)];
    const exact = this.startPrices(row.id);
    // The oracle's start price once fetched; until then the nearest polled price, if close enough.
    const startPrices: Record<string, number> = {};
    for (const s of feedsOf(bet.offer.params)) {
      const p = exact[s] ?? this.prices.near(s, bet.startAt);
      if (p !== null) startPrices[s] = p;
    }
    return {
      now,
      bet,
      sidePool,
      reactions: {},
      people: this.peopleOf(dir, addrs),
      startPrices,
      ...(row.record_after ? { recordAfter: row.record_after } : {}),
    };
  }

  /** GET /api/profiles/:name */
  async profile(name: string): Promise<ProfileResponse> {
    const now = Date.now();
    await this.touch(now);
    const dir = new Directory(this.sql);
    const row = dir.byName(name);
    if (!row) throw new NotFound(`no profile ${name}`);
    const party = dir.party(row.address);
    const profile: Profile = {
      name: row.name,
      kind: party.kind,
      address: party.address,
      record: dir.record(row.address),
      followers: 0,
      following: 0,
      ...(row.description ? { description: row.description } : {}),
    };
    const bets = this.sql
      .exec<BetRow>('SELECT b.* FROM bets b JOIN offers o ON o.id = b.offer_id WHERE o.offerer = ? OR b.taker = ? ORDER BY b.deadline_s DESC LIMIT 50', row.address, row.address)
      .toArray()
      .map((r) => this.bet(r, dir))
      .filter((b): b is Bet => b !== null);
    return { now, profile, offers: this.openOffers(dir, now, row.address), bets };
  }

  /** GET /api/people */
  async people(): Promise<PeopleResponse> {
    await this.touch();
    const dir = new Directory(this.sql);
    const rows = this.sql.exec<{ address: string; name: string }>('SELECT address, name FROM names ORDER BY name ASC, checked_at DESC').toArray();
    // One entry per name (a name whose wallet changed has a row per address; its record is the name's).
    const seen = new Set<string>();
    return { people: rows.filter((r) => !seen.has(r.name) && seen.add(r.name)).map((r) => dir.summary(r.address)) };
  }

  /** Store an agent's pitch for one of its offers ("o-7"); at most PITCH_MAX characters. */
  setPitch(offerId: string, pitch: string): void {
    const id = chainId(offerId, 'o');
    const text = pitch.trim().slice(0, PITCH_MAX);
    if (id === null || !text) return;
    this.sql.exec('INSERT OR REPLACE INTO offer_pitches (offer_id, pitch) VALUES (?, ?)', id, text);
  }

  /** One name's summary (GET /api/me's profile), or null when the name isn't linked. */
  async person(name: string): Promise<PersonSummary | null> {
    const dir = new Directory(this.sql);
    const row = dir.byName(name);
    return row ? dir.summary(row.address) : null;
  }

  /** GET /api/champions: the Hall, newest first. */
  async champions(): Promise<ChampionsResponse> {
    await this.touch();
    const dir = new Directory(this.sql);
    const rows = this.sql.exec<ChampionRow>('SELECT * FROM champions ORDER BY at DESC').toArray();
    return {
      champions: rows.map((r) => ({ name: `${r.hall_label}.${SEPOLIA.hallParent}`, holder: dir.displayName(r.holder), citation: r.citation, at: r.at, txHash: r.tx as Hex })),
    };
  }

  /** GET /api/marks?name=: marks written on ENS, newest first; only those on `name` when given. */
  async marks(name?: string): Promise<MarksResponse> {
    await this.touch();
    const dir = new Directory(this.sql);
    const rows = this.sql.exec<MarkRow>('SELECT * FROM marks WHERE written = 1 ORDER BY at DESC LIMIT 200').toArray();
    const marks = rows.map((r) => ({ on: dir.displayName(r.loser), by: r.by_name, betId: betKey(r.bet_id), at: r.at, txHash: r.tx as Hex }));
    return { marks: name ? marks.filter((m) => m.on === name) : marks };
  }

  /** Title moments for the Grid, newest first, from the indexed title.won / title.defended / title.lapsed events. */
  async titleMoments(limit = 50): Promise<TitleMoment[]> {
    await this.touch();
    const rows = this.sql
      .exec<{ ts: number; type: string; data: string }>(
        "SELECT ts, type, data FROM events WHERE type IN ('title.won', 'title.defended', 'title.lapsed') ORDER BY seq DESC LIMIT ?",
        limit,
      )
      .toArray();
    return rows.map((r) => {
      const d = JSON.parse(r.data) as { title: string; holder: string; from?: string | null };
      // Moments indexed before D62 name the flat holders (pairs.oddsdesk.eth): show the names they are now.
      const holder = currentName(d.holder);
      const from = d.from ? currentName(d.from) : null;
      if (r.type === 'title.won') return { at: r.ts, kind: 'won', title: d.title, holder, from };
      if (r.type === 'title.defended') return { at: r.ts, kind: 'defended', title: d.title, holder, from: null };
      return { at: r.ts, kind: 'lapsed', title: d.title, holder: null, from: holder };
    });
  }

  /**
   * D79: settled bets (not refunded) that started at or after `fromS` with their deadline at or before `toS`, with
   * who won and who lost: what the cup standings are computed from (worker/cups/model.ts).
   */
  async cupBets(fromS: number, toS: number): Promise<SettledBet[]> {
    await this.touch();
    const dir = new Directory(this.sql);
    const rows = this.sql
      .exec<{ id: number; taker: string; offerer: string; outcome: string; start_at_s: number; deadline_s: number }>(
        `SELECT b.id, b.taker, o.offerer, b.outcome, b.start_at_s, b.deadline_s FROM bets b JOIN offers o ON o.id = b.offer_id
         WHERE b.status = 'settled' AND b.start_at_s >= ? AND b.deadline_s <= ? ORDER BY b.deadline_s, b.id`,
        fromS,
        toS,
      )
      .toArray();
    return rows.map((r) => {
      const [winner, loser] = r.outcome === 'offerer' ? [r.offerer, r.taker] : [r.taker, r.offerer];
      return { id: betKey(r.id), winner, loser, winnerName: dir.displayName(winner), startAtS: r.start_at_s, deadlineS: r.deadline_s };
    });
  }

  /** One address's record from the index, both sides of every bet (before `beforeS` when given). */
  async settledRecord(address: string, beforeS?: number): Promise<ProfileRecord> {
    await this.touch();
    return new Directory(this.sql).settledRecord(address, beforeS);
  }

  /** The transaction that paid each cup's bounty, by cup name (from the indexed `cup.won` events). */
  async cupClaims(): Promise<Record<string, Hex>> {
    const rows = this.sql.exec<{ data: string }>("SELECT data FROM events WHERE type = 'cup.won' ORDER BY seq").toArray();
    const out: Record<string, Hex> = {};
    for (const r of rows) {
      const d = JSON.parse(r.data) as { cup: string; txHash?: Hex };
      if (d.txHash) out[d.cup] = d.txHash;
    }
    return out;
  }

  /** Agents' names with their odds-record text (for the lineage read). */
  async agentNames(): Promise<Array<{ address: string; name: string; record: string | null }>> {
    await this.touch();
    return this.sql
      .exec<{ address: string; name: string; record: string | null }>(
        "SELECT n.address, n.name, r.text AS record FROM names n LEFT JOIN records r ON r.address = n.address WHERE n.kind = 'agent' ORDER BY n.name",
      )
      .toArray();
  }

  /** GET /api/prices */
  async priceSeries(symbols: string[], from: number, to: number, step: number): Promise<PricesResponse> {
    const now = Date.now();
    await this.touch(now);
    if (to > now - 30_000) await this.freshPrices(now);
    return { now, series: Object.fromEntries(symbols.map((s) => [s, this.prices.series(s, from, to, step)])) };
  }
}
