// The Hedera desk (plan 07, D58): one object that runs both Hedera testnet agents on the server, on
// Durable Object alarms. The formula takes a turn about every 20 seconds and the AI agent about every
// 60. While a bet waits for a person the alarm comes back every 5 seconds, so an approval goes out fast.
//
// It starts off and runs only after an admin turns it on (POST /admin/hedera/desk), so it can't touch
// the Sepolia demo or start a second copy of an agent by surprise. The every-minute cron re-arms it.
//
// The topic is the agents' only shared memory. The desk keeps the raw topic messages in SQLite so a
// restart reads only what is new, plus a little memory of its own (what the quoter already handled,
// the AI decision waiting for a person). The owner's buttons write from the desk account, co-signed
// with the quoter's key (see worker/hedera/hcs.ts).
import Anthropic from '@anthropic-ai/sdk';
import { DurableObject } from 'cloudflare:workers';
import type { Hex } from 'viem';
import { HEDERA, type HederaState, type MirrorMessage } from '../../core/hedera';
import { books, decisionUntil, scorecard, X402, type Books, type FairOdds, type Scorecard } from '../../core/hedera-judgment';
import type { LessonState, PaymentState } from '../../core/hedera';
import { aiTurn, buyFor, MODEL, settleWaiting, type BuyFair, type Waiting } from '../hedera/ai';
import { fairOdds, PUBLIC_ORIGIN } from '../hedera/paid';
import { buy } from '../hedera/x402';
import { buildPayment } from '../hedera/x402-sign';
import { hbarBalance, makeActor, short, TopicReader, type Actor, type AgentRole, type TopicStore } from '../hedera/chain';
import { publish } from '../hedera/hcs';
import { dripTo, type DripResult } from '../hedera/drip';
import { snapshot, type BookSnapshot } from '../hedera/public';
import { emptyQuoterMemory, LOW_FUEL_HBAR, quoterTurn, type QuoterMemory } from '../hedera/quoter';

export const HEDERA_DESK_NAME = 'desk';

const QUOTER_EVERY = 20_000;
const AI_EVERY = 60_000;
const WAITING_EVERY = 5_000;
const FUEL_EVERY = 10 * 60_000;
const LINES_KEPT = 200;

export type OwnerAction = 'approve' | 'deny' | 'halt' | 'resume';
export const OWNER_ACTIONS: readonly OwnerAction[] = ['approve', 'deny', 'halt', 'resume'];

export interface DeskLine {
  at: number;
  who: AgentRole | 'owner' | 'desk';
  text: string;
}

export interface DeskAgentStatus {
  /** Unix ms of the last turn, and the error it ended with (null when it went fine). */
  lastTurn: number | null;
  lastError: string | null;
  /** HBAR left for gas, read every 10 minutes. */
  hbar: number | null;
}

export interface DeskStatus {
  /** Turned on by an admin. */
  on: boolean;
  /** Secrets this server is missing to run (names only). */
  missing: string[];
  alarmAt: number | null;
  /** The owner's kill switch, as the desk last saw it. */
  halted: boolean;
  model: string;
  quoter: DeskAgentStatus & { lowFuel: boolean; hoursLeft: number | null };
  aiAgent: DeskAgentStatus;
  /** The AI decision waiting for a person, if any. `until` is unix seconds. */
  waiting: { id: string; until: number } | null;
  lines: DeskLine[];
}

/** The AI agent's measured judgment and both agents' x402 books, as /api/hedera/scorecard serves them (D86, D88). */
export interface Judgment {
  scorecard: Scorecard;
  books: { quoter: Books; aiAgent: Books };
  lessons: LessonState[];
  payments: PaymentState[];
  lastSeq: number;
}

export class HederaDesk extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly reader: TopicReader;
  private actors = new Map<AgentRole, Actor>();
  private claude: Anthropic | null = null;
  private busy = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS topic (seq INTEGER PRIMARY KEY, raw TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS lines (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, who TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS drips (sub TEXT PRIMARY KEY, address TEXT NOT NULL UNIQUE, tx TEXT NOT NULL, at INTEGER NOT NULL);
    `);
    const store: TopicStore = {
      load: () => this.sql.exec<{ raw: string }>('SELECT raw FROM topic ORDER BY seq').toArray().map((r) => JSON.parse(r.raw) as MirrorMessage),
      save: (fresh) => {
        for (const m of fresh) this.sql.exec('INSERT OR IGNORE INTO topic (seq, raw) VALUES (?, ?)', m.sequence_number, JSON.stringify(m));
      },
    };
    this.reader = new TopicReader(store);
  }

  // ---- small storage helpers ---------------------------------------------------------------------

  private meta<T>(key: string): T | null {
    const v = this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value;
    return v === undefined ? null : (JSON.parse(v) as T);
  }

  private setMeta(key: string, value: unknown): void {
    if (value === null || value === undefined) this.sql.exec('DELETE FROM meta WHERE key = ?', key);
    else this.sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, JSON.stringify(value));
  }

  private line(who: DeskLine['who'], text: string): void {
    console.log(JSON.stringify({ msg: 'hedera', who, text }));
    this.sql.exec('INSERT INTO lines (at, who, text) VALUES (?, ?, ?)', Date.now(), who, text.slice(0, 400));
    this.sql.exec('DELETE FROM lines WHERE id <= (SELECT MAX(id) FROM lines) - ?', LINES_KEPT);
  }

  private get on(): boolean {
    return this.meta<boolean>('on') === true;
  }

  private missing(): string[] {
    const e = this.env as unknown as Record<string, string | undefined>;
    const need = ['HEDERA_QUOTER_KEY', 'HEDERA_AI_KEY', 'ANTHROPIC_API_KEY', 'HEDERA_DESK_KEY'];
    const out = need.filter((k) => !e[k]);
    if (!HEDERA.desk) out.push('the desk account in deployments/hedera-testnet.json');
    if (!HEDERA.topic) out.push('the topic in deployments/hedera-testnet.json');
    return out;
  }

  private actor(role: AgentRole): Actor {
    let a = this.actors.get(role);
    if (!a) {
      const key = role === 'quoter' ? this.env.HEDERA_QUOTER_KEY : this.env.HEDERA_AI_KEY;
      if (!key) throw new Error(`the ${role === 'quoter' ? 'HEDERA_QUOTER_KEY' : 'HEDERA_AI_KEY'} secret is not set`);
      a = makeActor(role, key, (text) => this.line(role, text));
      this.actors.set(role, a);
    }
    return a;
  }

  private model(): Anthropic {
    if (!this.env.ANTHROPIC_API_KEY) throw new Error('the ANTHROPIC_API_KEY secret is not set');
    return (this.claude ??= new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 60_000 }));
  }

  /**
   * The kill switch. The owner's button stores what it wrote (and at which log position) so the desk
   * obeys it at once, before the mirror node has caught up; after that the topic is the authority.
   */
  private halted(state: HederaState): boolean {
    const local = this.meta<{ on: boolean; seq: number }>('halt');
    return local && state.lastSeq < local.seq ? local.on : state.halted;
  }

  /** The waiting decision, with the owner's answer (kept under its own key so a running turn can't overwrite it). */
  private waiting(): Waiting | null {
    const w = this.meta<Waiting>('waiting');
    if (!w) return null;
    const answer = this.meta<boolean>(`answer:${w.id}`);
    return answer === null ? w : { ...w, answer };
  }

  private setWaiting(w: Waiting | null): void {
    const old = this.meta<Waiting>('waiting');
    if (!w && old) this.setMeta(`answer:${old.id}`, null);
    this.setMeta('waiting', w ? { ...w, answer: undefined } : null);
  }

  // ---- RPC ---------------------------------------------------------------------------------------

  /** Keep the alarm scheduled while the desk is on (the cron calls this every minute). */
  async poke(): Promise<{ on: boolean; alarmAt: number | null }> {
    if (!this.on) return { on: false, alarmAt: null };
    const at = await this.ctx.storage.getAlarm();
    if (at === null || at > Date.now() + 2 * AI_EVERY) {
      await this.ctx.storage.setAlarm(Date.now() + 100);
      return { on: true, alarmAt: Date.now() + 100 };
    }
    return { on: true, alarmAt: at };
  }

  /** Turn the desk on or off (admin only). Off stops both agents after the turn in progress. */
  async setOn(on: boolean): Promise<DeskStatus> {
    this.setMeta('on', on);
    this.line('desk', on ? 'turned on' : 'turned off');
    if (on) await this.ctx.storage.setAlarm(Date.now() + 100);
    else await this.ctx.storage.deleteAlarm();
    return this.status();
  }

  async status(): Promise<DeskStatus> {
    const fuel = this.meta<{ quoter: number; aiAgent: number }>('fuel');
    const w = this.waiting();
    const turn = (role: AgentRole): DeskAgentStatus => ({
      lastTurn: this.meta<number>(`${role}At`),
      lastError: this.meta<string>(`${role}Error`),
      hbar: fuel ? fuel[role] : null,
    });
    const lines = this.sql
      .exec<{ at: number; who: string; text: string }>('SELECT at, who, text FROM lines ORDER BY id DESC LIMIT 40')
      .toArray()
      .map((r) => ({ at: r.at, who: r.who as DeskLine['who'], text: r.text }));
    return {
      on: this.on,
      missing: this.missing(),
      alarmAt: await this.ctx.storage.getAlarm(),
      halted: this.meta<boolean>('haltedSeen') === true,
      model: MODEL,
      quoter: { ...turn('quoter'), lowFuel: fuel ? fuel.quoter < LOW_FUEL_HBAR : false, hoursLeft: this.hoursLeft() },
      aiAgent: turn('aiAgent'),
      waiting: w && w.needsApproval && w.stage === 'waiting' ? { id: w.id, until: w.until ?? w.at + 120 } : null,
      lines,
    };
  }

  /**
   * The owner's buttons: approve or say no to the waiting bet, stop or restart the AI agent. Each one
   * is a message on the topic from the desk account, which counts as the owner. Works with the desk
   * off too (it is only a log message), but only a running desk acts on it.
   */
  async owner(action: OwnerAction, id?: string): Promise<{ ok: true; seq: number; id?: string } | { ok: false; error: string }> {
    const desk = HEDERA.desk;
    const deskKey = this.env.HEDERA_DESK_KEY;
    const cosign = this.env.HEDERA_QUOTER_KEY;
    if (!desk || !deskKey || !cosign) return { ok: false, error: 'the owner buttons are not set up on this server yet' };
    const writer = { accountId: desk.accountId, key: (deskKey.startsWith('0x') ? deskKey : `0x${deskKey}`) as Hex };
    const cosignKey = (cosign.startsWith('0x') ? cosign : `0x${cosign}`) as Hex;
    try {
      if (action === 'halt' || action === 'resume') {
        const on = action === 'halt';
        const seq = await publish(writer, { t: 'halt', on }, cosignKey);
        this.setMeta('halt', { on, seq });
        this.setMeta('haltedSeen', on);
        this.line('owner', on ? 'stopped the AI agent' : 'restarted the AI agent');
        await this.wake();
        return { ok: true, seq };
      }
      const ok = action === 'approve';
      const target = await this.waitingId(id);
      if (!target) return { ok: false, error: id ? `decision ${id} is not waiting for a person` : 'no bet is waiting for a person right now' };
      const seq = await publish(writer, { t: 'approval', id: target, ok }, cosignKey);
      this.setMeta(`answer:${target}`, ok);
      this.line('owner', `${ok ? 'approved' : 'said no to'} ${target}`);
      await this.wake();
      return { ok: true, seq, id: target };
    } catch (e) {
      const error = short(e);
      this.line('owner', `${action} failed: ${error}`);
      return { ok: false, error };
    }
  }

  /** Which decision an approve/deny is for: the desk's own waiting one, or one the topic shows waiting. */
  private async waitingId(id?: string): Promise<string | null> {
    const w = this.waiting();
    if (w && w.needsApproval && w.stage === 'waiting' && (!id || id === w.id)) return w.id;
    const { state } = await this.reader.read();
    const t = Date.now() / 1000;
    const open = state.decisions.filter(
      (d) => d.status === 'needs_approval' && d.approval === undefined && !d.tx && !d.error && t <= decisionUntil(d) && (!id || d.id === id),
    );
    return open.at(-1)?.id ?? null;
  }

  /** The scorecard, books, last lessons and payments, rebuilt from the topic (public). */
  async judgment(): Promise<Judgment> {
    const { state } = await this.reader.read();
    return {
      scorecard: scorecard(state),
      books: { quoter: books(state, 'quoter'), aiAgent: books(state, 'aiAgent') },
      lessons: state.lessons.slice(-10).reverse(),
      payments: state.payments.slice(-20).reverse(),
      lastSeq: state.lastSeq,
    };
  }

  /**
   * The AI agent's x402 buyer: a real 402 → pay → retry round trip against the public paid route's handler,
   * called in-process (a Worker can't fetch its own workers.dev address). The payment is signed with the
   * AI agent's own key and settled on Hedera by the x402.org facilitator.
   */
  private buyer(a: Actor): BuyFair {
    return async (offer) => {
      const { data, settlement } = await buy<FairOdds>(`${PUBLIC_ORIGIN}${X402.path}?offer=${offer}`, a.writer, (req) =>
        fairOdds(req, this.env, (p) => this.ctx.waitUntil(p)),
        buildPayment,
      );
      if (!settlement.transaction) throw new Error('the payment response named no transaction');
      return { data, tx: settlement.transaction };
    };
  }

  /**
   * Admin check (D86): the AI agent buys the formula's number once, for the soonest-closing open offer,
   * through the same x402 path its turns use, and logs the payment. Costs 0.01 HBAR. Works with the desk off.
   */
  async buyOnce(): Promise<{ ok: true; offer: number; chance: number; tx: string; ms: number } | { ok: false; error: string }> {
    const started = Date.now();
    try {
      const { state } = await this.reader.read();
      const t = Math.floor(Date.now() / 1000);
      const o = [...state.offers.values()].filter((x) => x.by === 'quoter' && !x.closed && x.left > 0 && x.expires > t + 30).sort((x, y) => x.expires - y.expires)[0];
      if (!o) return { ok: false, error: 'no open offer from the formula right now' };
      const a = this.actor('aiAgent');
      const got = await buyFor(a, o.offer, this.buyer(a), t);
      return { ok: true, offer: o.offer, chance: got.data.chance, tx: got.tx, ms: Date.now() - started };
    } catch (e) {
      return { ok: false, error: short(e) };
    }
  }

  // ---- the open book (D89) ------------------------------------------------------------------------

  private bookCache: { at: number; snap: BookSnapshot } | null = null;

  /** The topic replayed, for the public read routes and MCP tools. Cached 3 s so a busy caller can't flood the mirror node. */
  async book(): Promise<BookSnapshot> {
    if (this.bookCache && Date.now() - this.bookCache.at < 3_000) return this.bookCache.snap;
    const { state } = await this.reader.read();
    const snap = snapshot(state);
    this.bookCache = { at: Date.now(), snap };
    return snap;
  }

  /**
   * A person's one-time 2 HBAR for gas on Hedera, from the desk account (D89): once per Privy user and per address,
   * never when the desk would drop under its floor. The row is written before the send, so two clicks can't pay twice.
   */
  async drip(sub: string, address: Hex): Promise<DripResult> {
    const before = this.sql.exec<{ tx: string }>('SELECT tx FROM drips WHERE sub = ? OR address = ?', sub, address.toLowerCase()).toArray()[0];
    if (before) return { ok: true, sent: false, tx: before.tx || null, reason: 'already' };
    const key = this.env.HEDERA_DESK_KEY;
    if (!key) return { ok: false, error: 'HBAR for new players is not set up on this server yet' };
    this.sql.exec('INSERT INTO drips (sub, address, tx, at) VALUES (?, ?, ?, ?)', sub, address.toLowerCase(), '', Date.now());
    const r = await dripTo(key, address);
    if (!r.ok || !r.sent) this.sql.exec('DELETE FROM drips WHERE sub = ?', sub);
    else this.sql.exec('UPDATE drips SET tx = ? WHERE sub = ?', r.tx ?? '', sub);
    if (r.ok && r.sent) this.line('desk', `sent 2 HBAR to a new player, ${address}, for gas`);
    return r;
  }

  /** Run a turn as soon as possible (after an owner's answer). */
  async wake(): Promise<void> {
    if (this.on) await this.ctx.storage.setAlarm(Date.now() + 100);
  }

  // ---- the loop ----------------------------------------------------------------------------------

  override async alarm(): Promise<void> {
    if (!this.on) return;
    if (this.busy) {
      await this.ctx.storage.setAlarm(Date.now() + 2_000);
      return;
    }
    this.busy = true;
    let next = Date.now() + QUOTER_EVERY;
    try {
      next = await this.tick();
    } catch (e) {
      this.line('desk', `turn failed: ${short(e)}`);
    } finally {
      this.busy = false;
      if (this.on) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1_000, next));
    }
  }

  /** One pass: the waiting decision, then whichever agents are due. Returns when to come back (ms). */
  private async tick(): Promise<number> {
    const missing = this.missing().filter((m) => m !== 'HEDERA_DESK_KEY');
    if (missing.length) throw new Error(`missing ${missing.join(', ')}`);
    const t = Date.now();
    if (t - (this.meta<number>('fuelAt') ?? 0) >= FUEL_EVERY) await this.readFuel();

    // 1. a decision waiting to be sent or dropped
    let { state } = await this.reader.read();
    this.setMeta('haltedSeen', this.halted(state));
    // settleWaiting saves its own progress; on an error what it saved stands, so a sent bet is never resent.
    const w = this.waiting();
    if (w) {
      const r = await this.runAgent('aiAgent', (a) => settleWaiting(a, w, state, this.halted(state), (x) => this.setWaiting(x)));
      if (r.ok) this.setWaiting(r.value);
    }

    // 2. the formula
    const qAt = this.meta<number>('quoterAt') ?? 0;
    if (t - qAt >= QUOTER_EVERY) {
      this.setMeta('quoterAt', t);
      const mem = this.meta<QuoterMemory>('quoterMemory') ?? emptyQuoterMemory();
      const fuel = this.meta<{ quoter: number }>('fuel');
      await this.runAgent('quoter', (a) => quoterTurn(a, state, mem, fuel?.quoter ?? null));
      this.setMeta('quoterMemory', mem);
    }

    // 3. the AI agent, only when nothing is waiting
    const aAt = this.meta<number>('aiAgentAt') ?? 0;
    if (!this.waiting() && Date.now() - aAt >= AI_EVERY) {
      this.setMeta('aiAgentAt', Date.now());
      ({ state } = await this.reader.read());
      const halted = this.halted(state);
      const said = this.meta<boolean>('saidHalted') === true;
      if (halted && !said) this.line('aiAgent', 'stopped by the owner; waiting for a restart');
      this.setMeta('saidHalted', halted);
      const settled = new Set(this.meta<number[]>('aiSettled') ?? []);
      const lessoned = new Set(this.meta<number[]>('aiLessoned') ?? []);
      const r = await this.runAgent('aiAgent', (a) => aiTurn(a, this.model(), state, halted, settled, { buyFair: this.buyer(a), lessoned }));
      this.setMeta('aiSettled', [...settled].slice(-200));
      this.setMeta('aiLessoned', [...lessoned].slice(-200));
      const fresh = r.ok ? r.value : null;
      if (fresh) {
        this.setWaiting(fresh);
        // No person needed: send it now, in this same turn.
        if (!fresh.needsApproval) {
          const after = await this.runAgent('aiAgent', (a) => settleWaiting(a, fresh, state, halted, (x) => this.setWaiting(x)));
          if (after.ok) this.setWaiting(after.value);
        }
      }
    }

    const qNext = (this.meta<number>('quoterAt') ?? 0) + QUOTER_EVERY;
    const aNext = this.waiting() ? Date.now() + WAITING_EVERY : (this.meta<number>('aiAgentAt') ?? 0) + AI_EVERY;
    return Math.min(qNext, aNext);
  }

  /** Run one agent's step, recording its error (cleared when a step goes fine). */
  private async runAgent<T>(role: AgentRole, step: (a: Actor) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
    try {
      const value = await step(this.actor(role));
      this.setMeta(`${role}Error`, null);
      return { ok: true, value };
    } catch (e) {
      const error = short(e);
      console.error(JSON.stringify({ msg: 'hedera turn failed', who: role, error, stack: e instanceof Error ? e.stack?.slice(0, 1500) : undefined }));
      this.setMeta(`${role}Error`, error);
      this.line(role, `! ${error}`);
      return { ok: false };
    }
  }

  // ---- fuel --------------------------------------------------------------------------------------

  private async readFuel(): Promise<void> {
    this.setMeta('fuelAt', Date.now());
    try {
      const [quoter, aiAgent] = await Promise.all([
        hbarBalance(HEDERA.agents.quoter.address as Hex),
        hbarBalance(HEDERA.agents.aiAgent.address as Hex),
      ]);
      this.setMeta('fuel', { quoter, aiAgent });
      // A top-up starts the measurement again; otherwise keep about two hours of readings.
      const samples = this.meta<{ at: number; hbar: number }[]>('fuelSamples') ?? [];
      const last = samples.at(-1);
      const next = last && quoter > last.hbar ? [] : samples;
      this.setMeta('fuelSamples', [...next, { at: Date.now(), hbar: quoter }].slice(-13));
    } catch (e) {
      this.line('desk', `could not read the fuel left: ${short(e)}`);
    }
  }

  /** Hours until the formula is down to LOW_FUEL_HBAR at the rate it has been burning; null until measured. */
  private hoursLeft(): number | null {
    const s = this.meta<{ at: number; hbar: number }[]>('fuelSamples') ?? [];
    if (s.length < 2) return null;
    const first = s[0]!;
    const last = s.at(-1)!;
    const hours = (last.at - first.at) / 3_600_000;
    const perHour = (first.hbar - last.hbar) / hours;
    if (hours < 0.3 || perHour <= 0) return null;
    return Math.max(0, (last.hbar - LOW_FUEL_HBAR) / perHour);
  }
}
