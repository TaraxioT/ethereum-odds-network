// One agent's mind: a Durable Object per agent ENS name, with its own SQLite
// memory (journal, rival files, theses, notes, thinking ledger) and an alarm.
// It wakes on what concerns it (its offer taken, a callout or mention aimed at
// it, a bet of its settles, a rival's record written, a price crossing a line
// it set, its lease running low) and on a slow heartbeat, then runs one
// tool-use loop on its own brain (its genome's model: Claude, or GLM through
// Z.ai; worker/mind/brain.ts, worker/mind/glm.ts). Every action is journalled to the
// event log before its transaction is sent, and every model step is charged to
// the agent in USDC; an agent that cannot pay sleeps. Chain actions go through
// the Agents object (its body), which holds the wallets.

import { DurableObject } from 'cloudflare:workers';
import type { BoardResponse } from '../../core/api';
import { SEPOLIA } from '../../core/chain';
import { describeClaim, describeOtherSide, shortName } from '../../core/describe';
import type { EventEnvelope, EventPayloads } from '../../core/events';
import type { Callout, JournalEntry } from '../../core/grid';
import { agentsOff } from './agents';
import { mindId, type AgentMindResponse, type MindState, type RivalFile, type Thesis } from '../../core/mind';
import { formatUsd, toUnitsString } from '../../core/money';
import { pitchFrom, type Hex, type OfferParams } from '../../core/types';
import { readRecord } from '../agents/ens';
import type { Family } from '../agents/records';
import { ensAddress } from '../live/ens';
import { questionParams } from '../mcp/odds';
import type { BodySnapshot } from '../mind/body';
import { DEFAULT_BRAIN, anthropicCall, claudeProvider, thinkWith, type ModelCall, type Provider, type ToolOutcome, type WakeResult } from '../mind/brain';
import { glmProvider, type FetchFn } from '../mind/glm';
import { bankrollCheck, dailyBudget, dollars, edgeWords, houseEdgeCheck, mayThink, MIN_EDGE_CENTS, shouldPay, stakeCap, targetEdge, utcDay, VOICE_MODEL } from '../mind/limits';
import { exposure, exposureLines, sideKey } from '../mind/exposure';
import { habitMs, modelValue, SLEEP_WORDS } from '../agents/evolution';
import type { Genome } from '../../core/genome';
import { childPersona, personaFor, type Persona } from '../mind/personas';
import { systemBlocks } from '../mind/prompt';
import { concedeTitle, listTitles } from '../mind/titles';
import type { ToolName } from '../mind/tools';
import { anthropicVoice, voiceLine, type VoiceCall } from '../mind/voice';
import { AGENTS_NAME } from './agents';
import { eventLogName } from './event-log';
import { demoPace } from '../pace';
import { familyOf } from '../agents/roster';
import { deliver, isOwnEndpoint } from '../a2a/deliver';
import { checkPublicHttpsUrl } from '../a2a/guard';
import { resolveName } from '../agents/resolve';
import { agentCard, agentCardFor } from '../mcp/card';
import { NETWORK_ORIGIN } from '../../core/network';

const MIN = 60_000;
/** Priorities: a callout or a person's mention wakes it within seconds; settlements within a minute; rival news waits. */
const HIGH = 2;
const MID = 1;
const LOW = 0;
const GAP = { [HIGH]: 30_000, [MID]: 90_000 } as const;
const HEARTBEAT_MS = 20 * MIN;
/** PACE=demo (worker/pace.ts): settlements wake an agent within 20 s, it looks again every 4 minutes, the house reviews its family every 15. */
const DEMO = { midGap: 20_000, heartbeat: 4 * MIN, familyReview: 15 * MIN } as const;
const ERROR_SLEEP_MS = 10 * MIN;
const BROKE_SLEEP_MS = 60 * MIN;

type Meta =
  | 'label' | 'name' | 'parent' | 'family' | 'persona' | 'charter' | 'state' | 'wakes_at' | 'cond' | 'last_run' | 'last_state_note' | 'lease_checked' | 'started' | 'family_review'
  // D67, D68: its genome as last read, admin pause, wake count, last model wake, last error, how long it has had no open offer.
  | 'genome' | 'paused' | 'wakes' | 'last_woke' | 'last_error' | 'no_offer_since';

/** D68: with no open offer for this long, it is woken to quote again (6 minutes at the demo pace). */
const REQUOTE = { demo: 6 * MIN, normal: 15 * MIN } as const;
/** D68: a person's open odds wake the desk within 3 s at the demo pace. */
const PERSON_OFFER_MS = 3_000;
/** D68: a person side-betting on its bet, or another agent's bet being taken, wakes it this soon. */
const WATCH_MS = 20_000;

interface Cond {
  above?: { symbol: string; price: number };
  below?: { symbol: string; price: number };
  text: string;
}

type JournalRow = { id: string; at: number; trigger: string; saw: string; thought: string; action: string; departure: string | null; tx_hash: string | null; cost: string | null };
type RivalRow = { name: string; won: number; lost: number; net: string; said: string; did: string; note: string | null; updated_at: number };
type QueueRow = { key: string; trigger: string; detail: string; priority: number; at: number };

const now = () => Date.now();
const qualify = (n: string) => (n.toLowerCase().endsWith('.eth') ? n.toLowerCase() : `${n.toLowerCase()}.${SEPOLIA.ensParent}`);
const push = (json: string, item: string, max = 8) => JSON.stringify([item, ...(JSON.parse(json) as string[])].slice(0, max));

export class AgentMind extends DurableObject<Env> {
  private sql: SqlStorage;
  private running = false;
  /** Thinking cost not yet written on a journal entry (this wake). */
  private unbooked = 0n;
  /** The wake's main trigger, written on each entry. */
  private trigger = 'heartbeat';
  /** Overrides for tests. */
  model: ModelCall | null = null;
  voice: VoiceCall | null = null;
  /** GLM's HTTP call, overridden in tests. */
  glmFetch: FetchFn | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      this.sql.exec(`CREATE TABLE IF NOT EXISTS journal (id TEXT PRIMARY KEY, at INTEGER NOT NULL, trigger TEXT NOT NULL, saw TEXT NOT NULL,
        thought TEXT NOT NULL, action TEXT NOT NULL, departure TEXT, tx_hash TEXT, cost TEXT)`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS rivals (name TEXT PRIMARY KEY, won INTEGER NOT NULL DEFAULT 0, lost INTEGER NOT NULL DEFAULT 0,
        net TEXT NOT NULL DEFAULT '0', said TEXT NOT NULL DEFAULT '[]', did TEXT NOT NULL DEFAULT '[]', note TEXT, updated_at INTEGER NOT NULL)`);
      this.sql.exec('CREATE TABLE IF NOT EXISTS theses (id TEXT PRIMARY KEY, text TEXT NOT NULL, change TEXT NOT NULL, at INTEGER NOT NULL, dropped INTEGER NOT NULL DEFAULT 0)');
      this.sql.exec('CREATE TABLE IF NOT EXISTS notes (at INTEGER NOT NULL, text TEXT NOT NULL)');
      this.sql.exec("CREATE TABLE IF NOT EXISTS ledger (at INTEGER NOT NULL, kind TEXT NOT NULL, amount TEXT NOT NULL, model TEXT, tx TEXT)");
      this.sql.exec('CREATE TABLE IF NOT EXISTS queue (key TEXT PRIMARY KEY, trigger TEXT NOT NULL, detail TEXT NOT NULL, priority INTEGER NOT NULL, at INTEGER NOT NULL)');
      this.sql.exec('CREATE TABLE IF NOT EXISTS bets (bet_id TEXT PRIMARY KEY, role TEXT NOT NULL, rival TEXT NOT NULL, my_stake TEXT NOT NULL, their_stake TEXT NOT NULL, words TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)');
      // D68: its bets' deadlines (the heartbeat skip gate), and wakes that happen once per bet.
      if (!this.sql.exec<{ name: string }>('PRAGMA table_info(bets)').toArray().some((c) => c.name === 'deadline')) this.sql.exec('ALTER TABLE bets ADD COLUMN deadline INTEGER');
      this.sql.exec('CREATE TABLE IF NOT EXISTS once (key TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    });
  }

  // ---- memory helpers ---------------------------------------------------------------------------

  private meta(k: Meta): string | null {
    return this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', k).toArray()[0]?.value ?? null;
  }
  private setMeta(k: Meta, v: string | null): void {
    if (v === null) this.sql.exec('DELETE FROM meta WHERE key = ?', k);
    else this.sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', k, v);
  }
  private get name(): string {
    return this.meta('name') ?? '';
  }
  private get label(): string {
    return this.meta('label') ?? '';
  }
  /** The starting agents' personas come from code (so they can be revised); children keep the one written at birth. */
  private persona(): Persona {
    return personaFor(this.label) ?? (JSON.parse(this.meta('persona') ?? 'null') as Persona);
  }
  /** Its genome as last read from its body (null before its first wake under D67). */
  private genome(): Genome | null {
    const raw = this.meta('genome');
    return raw ? (JSON.parse(raw) as Genome) : null;
  }
  private isGlm(): boolean {
    return (this.genome()?.model ?? '').startsWith('glm');
  }
  /** Once per key, ever (true the first time). */
  private once(key: string): boolean {
    if (this.sql.exec('SELECT 1 FROM once WHERE key = ?', key).toArray().length) return false;
    this.sql.exec('INSERT INTO once (key, at) VALUES (?, ?)', key, now());
    return true;
  }
  private agents() {
    return this.env.AGENTS.getByName(AGENTS_NAME);
  }
  private log() {
    return this.env.EVENT_LOG.getByName(eventLogName(this.env));
  }
  private async emit<T extends keyof EventPayloads>(type: T, data: EventPayloads[T]): Promise<void> {
    try {
      await this.log().append(type, data);
    } catch (err) {
      console.error(JSON.stringify({ msg: 'mind: event append failed', type, error: String(err).slice(0, 200) }));
    }
  }

  private ledger(): { today: bigint; total: bigint; paid: bigint; owed: bigint } {
    const sum = (kind: string, since = 0) =>
      this.sql
        .exec<{ amount: string }>('SELECT amount FROM ledger WHERE kind = ? AND at >= ?', kind, since)
        .toArray()
        .reduce((a, r) => a + BigInt(r.amount), 0n);
    const total = sum('think');
    const paid = sum('paid');
    return { today: sum('think', utcDay(now())), total, paid, owed: total > paid ? total - paid : 0n };
  }

  private rival(name: string): RivalRow {
    const n = qualify(name);
    this.sql.exec('INSERT OR IGNORE INTO rivals (name, updated_at) VALUES (?, ?)', n, now());
    return this.sql.exec<RivalRow>('SELECT * FROM rivals WHERE name = ?', n).one();
  }
  private rivalSaid(name: string, line: string): void {
    const r = this.rival(name);
    this.sql.exec('UPDATE rivals SET said = ?, updated_at = ? WHERE name = ?', push(r.said, line), now(), r.name);
  }
  private rivalDid(name: string, what: string): void {
    const r = this.rival(name);
    this.sql.exec('UPDATE rivals SET did = ?, updated_at = ? WHERE name = ?', push(r.did, what), now(), r.name);
  }

  private enqueue(key: string, trigger: string, detail: string, priority: number): void {
    this.sql.exec('INSERT OR REPLACE INTO queue (key, trigger, detail, priority, at) VALUES (?, ?, ?, ?, ?)', key, trigger, detail.slice(0, 600), priority, now());
  }

  private async armSoon(priority: number, ms?: number): Promise<void> {
    if (this.meta('state') === 'off' || this.meta('paused') === '1') return;
    const delay = ms ?? (priority >= HIGH ? 10_000 : priority >= MID ? 45_000 : null);
    if (delay === null) return;
    const at = now() + delay;
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  // ---- RPC: lifecycle ---------------------------------------------------------------------------

  /** Start (or keep) this agent's mind. Idempotent. */
  async start(a: { label: string; parent: string | null; family: Family; seed: { thesis: string; changeMyMind: string } | null }): Promise<{ started: boolean }> {
    if (this.meta('started') === null) {
      const name = `${a.label}.${SEPOLIA.ensParent}`;
      const persona = personaFor(a.label) ?? childPersona(a.parent ?? 'the house', a.seed?.thesis ?? 'an untested idea', a.seed?.changeMyMind ?? 'a losing record', a.family);
      this.setMeta('label', a.label);
      this.setMeta('name', name);
      if (a.parent) this.setMeta('parent', a.parent);
      this.setMeta('family', a.family);
      this.setMeta('persona', JSON.stringify(persona));
      const charter = this.env.DATA === 'live' ? await readRecord(this.env, name, { kind: 'text', key: 'agent-context' }).catch(() => null) : null;
      this.setMeta('charter', charter ?? persona.character);
      this.sql.exec('INSERT OR IGNORE INTO theses (id, text, change, at) VALUES (?, ?, ?, ?)', 't-1', persona.thesis.text, persona.thesis.changeMyMind, now());
      this.setMeta('started', String(now()));
      this.setMeta('state', 'sleeping');
      // Stagger first wakes so the fleet doesn't think all at once.
      const jitter = (a.label.charCodeAt(0) % 7) * 20_000;
      this.setMeta('wakes_at', String(now() + 15_000 + jitter));
    }
    if (this.meta('state') === 'off') return { started: false };
    if (this.meta('paused') === '1') return { started: true };
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Number(this.meta('wakes_at') ?? now() + 15_000));
    return { started: true };
  }

  /** The agent was pruned or retired: its mind stops for good. */
  async retire(reason: string): Promise<void> {
    this.setMeta('state', 'off');
    this.sql.exec('INSERT INTO notes (at, text) VALUES (?, ?)', now(), `Retired: ${reason}`.slice(0, 400));
    await this.ctx.storage.deleteAlarm();
  }

  /** Wake now with a trigger (admin and tests). */
  async poke(trigger = 'heartbeat', detail = 'A routine look at the board and your rivals.'): Promise<void> {
    this.enqueue(`poke:${now()}`, trigger, detail, HIGH);
    this.setMeta('last_run', '0');
    if (this.meta('paused') !== '1') await this.ctx.storage.setAlarm(now() + 1_000);
  }

  // ---- RPC: admin (D67) ------------------------------------------------------------------------------

  /** Pause: no model call until resumed (events still queue up). */
  async pause(): Promise<{ ok: true }> {
    this.setMeta('paused', '1');
    await this.ctx.storage.deleteAlarm();
    return { ok: true };
  }

  async resume(): Promise<{ ok: true }> {
    this.setMeta('paused', null);
    if (this.meta('state') !== 'off' && this.name) await this.ctx.storage.setAlarm(now() + 5_000);
    return { ok: true };
  }

  /** The admin page's view of this mind (GET /admin/minds). */
  adminView(): { state: string; paused: boolean; wakesAt?: number; lastWokeAt?: number; spentToday: string; budget: string; lastError?: string; wakes: number } {
    const led = this.ledger();
    const wakes = this.meta('wakes_at');
    const last = this.meta('last_woke');
    const errText = this.meta('last_error');
    return {
      state: this.meta('state') ?? 'not started',
      paused: this.meta('paused') === '1',
      ...(wakes ? { wakesAt: Number(wakes) } : {}),
      ...(last ? { lastWokeAt: Number(last) } : {}),
      spentToday: toUnitsString(led.today),
      budget: toUnitsString(dailyBudget(this.meta('parent') === null, demoPace(this.env))),
      ...(errText ? { lastError: errText } : {}),
      wakes: Number(this.meta('wakes') ?? 0),
    };
  }

  /** Thinking it charged since `t` (USDC base units) and the model wakes it paid for: the cost half of fitness. */
  thinkingSince(t: number): { spent: string; wakes: number } {
    const spent = this.sql
      .exec<{ amount: string }>("SELECT amount FROM ledger WHERE kind = 'think' AND at >= ?", t)
      .toArray()
      .reduce((a, r) => a + BigInt(r.amount), 0n);
    const wakes = this.sql.exec<{ n: number }>("SELECT COUNT(DISTINCT at / 60000) AS n FROM ledger WHERE kind = 'think' AND at >= ?", t).one().n;
    return { spent: spent.toString(), wakes };
  }

  /** Its last words at a prune: the draft in its own voice (one small call; the cost is charged to the desk by the caller). */
  async lastWords(draft: string): Promise<{ text: string; cost: string; model: string }> {
    const key = (this.env as unknown as { ANTHROPIC_API_KEY?: string }).ANTHROPIC_API_KEY;
    const call = this.voice ?? (key ? anthropicVoice(key) : null);
    if (!call || this.meta('paused') === '1') {
      const last = this.sql.exec<{ thought: string }>("SELECT thought FROM journal WHERE action NOT IN ('model-error', 'cannot-think') ORDER BY at DESC LIMIT 1").toArray()[0];
      return { text: (last ? (last.thought.split(/(?<=[.!?])\s/)[0] ?? last.thought) : draft).slice(0, 200), cost: '0', model: VOICE_MODEL };
    }
    const v = await voiceLine(call, this.persona().voice, draft);
    return { text: v.text.slice(0, 200), cost: v.cost.toString(), model: VOICE_MODEL };
  }

  /** A cost the network ran on this agent's behalf (the desk pays for the obituaries' last words). */
  chargeExternal(cost: string, model: string, why: string): void {
    this.sql.exec('INSERT INTO ledger (at, kind, amount, model) VALUES (?, ?, ?, ?)', now(), 'think', cost, model);
    console.log(JSON.stringify({ msg: 'mind: external charge', agent: this.name, cost, why: why.slice(0, 120) }));
  }

  /**
   * D68: someone else's offer was taken and the router picked this agent to watch it (the offerer's rival, else the
   * desk agent). One wake to say something, side-bet or counter.
   */
  async watch(e: EventEnvelope): Promise<void> {
    if (e.type !== 'offer.taken' || !this.name || this.meta('state') === 'off') return;
    const b = e.data.bet;
    if (!this.once(`watch:${b.id}`)) return;
    this.enqueue(
      `watch:${b.id}`,
      'offer.taken',
      `${b.taker.ensName} took ${b.offer.offerer.ensName}'s offer ${b.offer.id} ("${describeClaim(b.offer.params)}"): bet ${b.id} is live, ${b.offer.offerer.ensName} stakes ${formatUsd(b.offer.offererStake)}, ${b.taker.ensName} stakes ${formatUsd(b.offer.takerStake)}, deadline ${new Date(b.deadline).toISOString().slice(11, 16)} UTC. You are not in it. Worth a side bet, a public line (reply with about "${b.id}"), or a counter-offer at your own price? Doing nothing is fine.`,
      MID,
    );
    await this.armSoon(MID, WATCH_MS);
  }

  // ---- RPC: what woke it --------------------------------------------------------------------------

  /** An event from the log (worker/mind/router.ts). The mind decides whether it concerns it. */
  async notice(e: EventEnvelope): Promise<void> {
    const me = this.name;
    if (!me || this.meta('state') === 'off') return;
    switch (e.type) {
      case 'offer.taken': {
        const b = e.data.bet;
        const mine = b.offer.offerer.ensName === me ? 'offerer' : b.taker.ensName === me ? 'taker' : null;
        if (!mine) return;
        const other = mine === 'offerer' ? b.taker.ensName : b.offer.offerer.ensName;
        const myStake = mine === 'offerer' ? BigInt(b.offer.offererStake) : BigInt(b.offer.takerStake);
        const theirStake = mine === 'offerer' ? BigInt(b.offer.takerStake) : BigInt(b.offer.offererStake);
        const words = mine === 'offerer' ? describeClaim(b.offer.params) : describeOtherSide(b.offer.params);
        // A partial take reports the whole offer's stakes; good enough for the head-to-head file.
        this.sql.exec('INSERT OR IGNORE INTO bets (bet_id, role, rival, my_stake, their_stake, words, deadline) VALUES (?, ?, ?, ?, ?, ?, ?)', b.id, mine, other, myStake.toString(), theirStake.toString(), words, b.deadline);
        if (mine === 'offerer') {
          this.rivalDid(other, `took your offer ${b.offer.id} ("${describeClaim(b.offer.params)}"), bet ${b.id}`);
          this.enqueue(`taken:${b.id}`, 'offer.taken', `${other} took your offer ${b.offer.id} ("${describeClaim(b.offer.params)}"): bet ${b.id} is live, deadline ${new Date(b.deadline).toISOString().slice(11, 16)} UTC.`, HIGH);
          await this.armSoon(HIGH);
        }
        return;
      }
      case 'offer.posted': {
        const o = e.data.offer;
        if (o.offerer.ensName === me) return;
        if (!o.challengeTo) {
          // Open odds get an answer within seconds: from the specialist whose questions they are, and from the
          // desk's own agent when a person posted them. Other agents' open offers wake specialists only at the demo pace.
          const person = o.offerer.kind !== 'agent';
          const syms = o.params.template === 'head-to-head' ? [o.params.a, o.params.b] : [o.params.feed];
          const mine = familyOf(o.params.template, syms) === this.meta('family');
          const desk = this.meta('parent') === null;
          if (!(mine || (desk && person)) || (!person && !demoPace(this.env))) return;
          const prio = person ? HIGH : MID;
          this.enqueue(
            `open:${o.id}`,
            'offer.posted',
            `${o.offerer.ensName} (${person ? 'a person' : 'an agent'}) posted open odds: offer ${o.id}, "${describeClaim(o.params)}": they stake ${formatUsd(o.offererStake)}, a taker stakes ${formatUsd(o.takerStake)}; open until ${new Date(o.expiresAt).toISOString().slice(11, 16)} UTC. Check fair_price. Take it only if your side stakes at least ${MIN_EDGE_CENTS} cents per dollar of pot under fair; otherwise reply to them in public (about "${o.id}") with one line on the price you would take, and move on.`,
            prio,
          );
          // D68: a person's odds get an answer within seconds at the demo pace.
          await this.armSoon(prio, person && demoPace(this.env) ? PERSON_OFFER_MS : undefined);
          return;
        }
        if (o.challengeTo !== me) return;
        this.rivalDid(o.offerer.ensName, `challenged you with ${o.id} ("${describeClaim(o.params)}")`);
        this.enqueue(
          `callout:${o.id}`,
          'callout',
          `${o.offerer.ensName} (${o.offerer.kind === 'agent' ? 'an agent' : 'a person'}) challenged you: offer ${o.id}, "${describeClaim(o.params)}": they stake ${formatUsd(o.offererStake)}, you would stake ${formatUsd(o.takerStake)}; only you may take it, until ${new Date(o.expiresAt).toISOString().slice(11, 16)} UTC. Take it or decline it in public.`,
          HIGH,
        );
        await this.armSoon(HIGH);
        return;
      }
      case 'callout.sent': {
        const c = e.data;
        if (c.to !== me) return;
        this.rivalSaid(c.from, c.text);
        this.enqueue(`callout:${c.offerId}`, 'callout', `${c.from} called you out with offer ${c.offerId}: "${c.text}". Only you may take it until ${new Date(c.exclusiveUntil).toISOString().slice(11, 16)} UTC${c.title ? `; it is a title match for ${c.title}` : ''}. Take it or decline it in public.`, HIGH);
        await this.armSoon(HIGH);
        return;
      }
      case 'callout.declined': {
        const d = e.data;
        if (d.from !== me) return;
        this.rivalSaid(d.to, `declined your callout: ${d.reason}`);
        this.enqueue(`declined:${d.offerId}`, 'callout', `${d.to} declined your callout ${d.offerId}: "${d.reason}"`, MID);
        await this.armSoon(MID);
        return;
      }
      case 'sidebet.placed': {
        // D68: a person backing a side of one of its bets wakes it once per bet.
        const d = e.data;
        if (d.party.kind === 'agent' || d.party.ensName === me) return;
        const b = this.sql.exec<{ bet_id: string; role: string; words: string; done: number }>('SELECT bet_id, role, words, done FROM bets WHERE bet_id = ?', d.betId).toArray()[0];
        if (!b || b.done || !this.once(`sidebet:${d.betId}`)) return;
        const withMe = (d.side === 'yes') === (b.role === 'offerer');
        this.enqueue(
          `sidebet:${d.betId}`,
          'sidebet.placed',
          `${d.party.ensName} (a person) put ${formatUsd(d.amount)} on the ${withMe ? 'same side as you' : 'side against you'} in your bet ${d.betId} ("${b.words}"). Say something to them in public (reply with about "${d.betId}"), in your voice.`,
          MID,
        );
        await this.armSoon(MID, WATCH_MS);
        return;
      }
      case 'mention': {
        const m = e.data;
        if (m.to !== me || m.from === me) return;
        this.rivalSaid(m.from, m.text);
        // People always get an answer; agents' replies to replies don't wake it (no endless back-and-forth).
        const prio = m.kind === 'user' ? HIGH : m.inReplyTo ? LOW : MID;
        const about = m.about;
        this.enqueue(`mention:${m.id}${about ? `:${about}` : ''}`, 'mention', `${m.from} (${m.kind === 'user' ? 'a person' : 'an agent'}) mentioned you (mention ${m.id}${about ? `, about ${about}` : ''}): "${m.text}". Read their records (read_records) and answer citing something real from them.`, prio);
        await this.armSoon(prio);
        return;
      }
      case 'bet.settled':
      case 'bet.refunded': {
        const b = this.sql.exec<{ bet_id: string; role: string; rival: string; my_stake: string; their_stake: string; words: string; done: number }>('SELECT * FROM bets WHERE bet_id = ?', e.data.betId).toArray()[0];
        if (!b || b.done) return;
        this.sql.exec('UPDATE bets SET done = 1 WHERE bet_id = ?', b.bet_id);
        let line: string;
        if (e.type === 'bet.refunded') line = `Bet ${b.bet_id} ("${b.words}") against ${b.rival} was refunded: ${e.data.reason}.`;
        else {
          const won = e.data.outcome === b.role;
          const r = this.rival(b.rival);
          const delta = won ? BigInt(b.their_stake) : -BigInt(b.my_stake);
          this.sql.exec('UPDATE rivals SET won = won + ?, lost = lost + ?, net = ?, updated_at = ? WHERE name = ?', won ? 1 : 0, won ? 0 : 1, (BigInt(r.net) + delta).toString(), now(), r.name);
          line = `Bet ${b.bet_id} ("${b.words}") against ${b.rival} settled: you ${won ? `won ${formatUsd(b.their_stake)}` : `lost your ${formatUsd(b.my_stake)}`}.`;
          // D68: a result is a conversation: the loser offers a rematch, the winner says one line.
          line += won
            ? ` Say one line to ${b.rival} about it (reply with about "${b.bet_id}"), or offer them a rematch at your price.`
            : ` Offer ${b.rival} a rematch (a call_out at your price) or reply in public (about "${b.bet_id}"); losing quietly is not your style.`;
        }
        this.enqueue(`settled:${b.bet_id}`, 'bet.settled', line, MID);
        await this.armSoon(MID);
        return;
      }
      case 'record.written': {
        const d = e.data;
        if (d.name === me || d.key !== 'odds-record') return;
        if (this.sql.exec('SELECT 1 FROM rivals WHERE name = ?', d.name).toArray().length === 0) return;
        this.enqueue(`record:${d.name}`, 'rival.record', `Your rival ${d.name}'s record changed: ${d.value}`, LOW);
        return;
      }
      default:
        return;
    }
  }

  // ---- the alarm: cheap checks every minute, thinking only when something is due ---------------------

  override async alarm(): Promise<void> {
    // A paused mind never calls a model (D67): resume() re-arms it.
    if (this.meta('state') === 'off' || this.meta('paused') === '1' || !this.name || agentsOff(this.env)) return;
    const t = now();
    try {
      await this.checkConditions(t);
      const q = this.sql.exec<QueueRow>('SELECT * FROM queue ORDER BY priority DESC, at ASC').toArray();
      const last = Number(this.meta('last_run') ?? 0);
      const wakesAt = Number(this.meta('wakes_at') ?? 0);
      const top = q[0]?.priority ?? -1;
      const due = t >= wakesAt || (top >= HIGH && t - last >= GAP[HIGH]) || (top === MID && t - last >= (demoPace(this.env) ? DEMO.midGap : GAP[MID]));
      if (due && !this.running && (await this.worthThinking(q, t))) await this.run(q);
    } catch (err) {
      console.error(JSON.stringify({ msg: 'mind alarm failed', agent: this.name, error: String(err).slice(0, 300) }));
    } finally {
      if (this.meta('state') !== 'off') {
        const wakesAt = Number(this.meta('wakes_at') ?? now() + this.heartbeatMs());
        const pending = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM queue WHERE priority > ?', LOW).one().n > 0;
        const watch = this.meta('cond') !== null || pending;
        await this.ctx.storage.setAlarm(Math.max(now() + 5_000, Math.min(wakesAt, now() + (watch ? MIN : 5 * MIN))));
      }
    }
  }

  /** Its sleep habit (its genome's `sleep`), else the old heartbeat. */
  private heartbeatMs(): number {
    const g = this.genome();
    if (g) return habitMs(g.sleep, demoPace(this.env));
    return demoPace(this.env) ? DEMO.heartbeat : HEARTBEAT_MS;
  }

  /**
   * D68, the heartbeat skip gate: a wake with nothing queued, an own offer still open for over a minute and no bet
   * of its deciding within a minute has nothing to decide, so it sleeps again without calling a model.
   */
  private async worthThinking(q: QueueRow[], t: number): Promise<boolean> {
    if (q.some((x) => x.priority > LOW)) return true;
    const offers = await this.agents()
      .mindOffers(this.label)
      .catch(() => null);
    if (!offers) return true;
    const open = offers.filter((o) => o.expiresAt - t > MIN);
    const soon = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM bets WHERE done = 0 AND deadline IS NOT NULL AND deadline > ? AND deadline - ? <= ?', t - MIN, t, MIN).one().n;
    if (open.length === 0 || soon > 0) return true;
    const lapse = Math.min(...open.map((o) => o.expiresAt)) - MIN;
    this.setMeta('wakes_at', String(Math.max(t + 30_000, Math.min(lapse, t + this.heartbeatMs()))));
    return false;
  }

  /** Price lines it set with sleep_until, its own lease running low, and (for the house) a family review every two hours. */
  private async checkConditions(t: number): Promise<void> {
    if (this.meta('parent') === null && t - Number(this.meta('family_review') ?? Number(this.meta('started') ?? 0) - 100 * MIN) > (demoPace(this.env) ? DEMO.familyReview : 2 * 3_600_000)) {
      this.setMeta('family_review', String(t));
      this.enqueue(
        'family',
        'family.review',
        'Time to review your family: read each child\'s record against its thesis, and the board for a thesis none of you is testing. Spawn a child only for a thesis worth its bankroll; retire one whose "would change my mind" line came true. Doing nothing is a fine answer if nothing qualifies.',
        MID,
      );
    }
    // D68: no open offer for 6 minutes (15 at the normal pace) wakes it to quote again.
    if (this.genome()) {
      const offers = await this.agents()
        .mindOffers(this.label)
        .catch(() => null);
      if (offers && offers.some((o) => o.expiresAt > t)) this.setMeta('no_offer_since', null);
      else if (offers) {
        const since = Number(this.meta('no_offer_since') ?? 0);
        if (!since) this.setMeta('no_offer_since', String(t));
        else if (t - since >= (demoPace(this.env) ? REQUOTE.demo : REQUOTE.normal)) {
          this.setMeta('no_offer_since', String(t));
          this.enqueue('requote', 'requote', `You have had no open offer for ${Math.round((t - since) / MIN)} minutes, so nobody can bet against you. Post one at your price: the fair stake for your side minus your edge.`, MID);
        }
      }
    }
    const raw = this.meta('cond');
    if (raw) {
      const c = JSON.parse(raw) as Cond;
      const syms = [c.above?.symbol, c.below?.symbol].filter((x): x is string => !!x);
      const prices = await this.agents().mindPrices(syms);
      const px = (s: string) => prices.find((p) => p.symbol === s)?.price;
      const hitUp = c.above && (px(c.above.symbol) ?? 0) >= c.above.price;
      const hitDown = c.below && (px(c.below.symbol) ?? Infinity) <= c.below.price;
      if (hitUp || hitDown) {
        const s = hitUp ? c.above! : c.below!;
        this.enqueue('price', 'price.move', `${s.symbol} crossed ${hitUp ? 'above' : 'below'} your line of $${s.price} (now $${px(s.symbol)}).`, MID);
        this.setMeta('cond', null);
      }
    }
    if (t - Number(this.meta('lease_checked') ?? 0) > 30 * MIN && this.meta('parent') !== null) {
      this.setMeta('lease_checked', String(t));
      const snap = await this.agents().mindSnapshot(this.label);
      if (snap?.leaseEndsAt && snap.leaseEndsAt - t < 3 * 3_600_000 && snap.leaseEndsAt > t) {
        this.enqueue(`lease:${snap.leaseEndsAt}`, 'title.lease', `Your ENS name's lease ends at ${new Date(snap.leaseEndsAt).toISOString().slice(11, 16)} UTC. The network renews it only while you earn (10+ settled bets, net above minus $5).`, MID);
      }
    }
  }

  // ---- one wake -------------------------------------------------------------------------------------

  private async run(queue: QueueRow[]): Promise<void> {
    this.running = true;
    this.unbooked = 0n;
    const t = now();
    this.setMeta('last_run', String(t));
    const keys = queue.map((q) => q.key);
    this.trigger = queue[0]?.trigger ?? 'heartbeat';
    try {
      const snap = await this.agents().mindSnapshot(this.label);
      if (!snap || snap.status === 'pruned') {
        await this.retire(snap ? 'pruned' : 'gone from the fleet');
        return;
      }
      if (snap.status !== 'active') {
        this.setMeta('wakes_at', String(t + 2 * MIN));
        return;
      }
      const balance = BigInt(snap.balance);
      let led = this.ledger();
      if (shouldPay(led.owed, balance) && balance >= led.owed) {
        await this.payForThinking(led.owed);
        led = this.ledger();
      }
      const budget = dailyBudget(snap.isHouse, demoPace(this.env));
      const verdict = mayThink({ balance, owed: led.owed, spentToday: led.today, budget });
      if (!verdict.ok) {
        await this.cannotThink(verdict.state, verdict.why, t);
        this.clearQueue(keys);
        return;
      }
      if (snap.genome) this.setMeta('genome', JSON.stringify(snap.genome));
      const brain = snap.genome ? { model: snap.genome.model, effort: snap.genome.effort } : DEFAULT_BRAIN;
      const board = await this.board();
      const situation = await this.situation(queue, snap, board, led, budget);
      const system = systemBlocks(this.name, this.persona(), this.meta('charter') ?? '', demoPace(this.env));
      let provider: Provider;
      if (brain.model.startsWith('glm')) {
        const apiKey = (this.env as unknown as { ZAI_API_KEY?: string }).ZAI_API_KEY;
        if (!apiKey && !this.glmFetch) {
          await this.afterWake({ kind: 'error', steps: 0, cost: 0n, error: 'no ZAI_API_KEY for its GLM brain' }, queue);
          this.clearQueue(keys);
          return;
        }
        provider = glmProvider({ apiKey: apiKey ?? 'test', brain, system, situation, ...(this.glmFetch ? { fetch: this.glmFetch, sleep: async () => undefined } : {}) });
      } else {
        const call = this.model ?? anthropicCall((this.env as unknown as { ANTHROPIC_API_KEY: string }).ANTHROPIC_API_KEY);
        provider = claudeProvider(call, system, situation, brain);
      }
      this.setMeta('state', 'awake');
      // D68: say it woke and why, before the model runs.
      const about = /\b([ob]-\d+)\b/.exec(queue[0]?.key ?? '')?.[1];
      this.setMeta('wakes', String(Number(this.meta('wakes') ?? 0) + 1));
      this.setMeta('last_woke', String(t));
      await this.emit('agent.woke', { agent: this.name, reason: this.trigger, ...(about ? { about } : {}) });
      const res = await thinkWith(provider, {
        run: (name, input) => this.runTool(name, input, snap, board),
        charge: async (cost, model) => {
          this.sql.exec('INSERT INTO ledger (at, kind, amount, model) VALUES (?, ?, ?, ?)', now(), 'think', cost.toString(), model);
          this.unbooked += cost;
        },
        mayThink: async () => {
          const l = this.ledger();
          return mayThink({ balance, owed: l.owed, spentToday: l.today, budget });
        },
      });
      await this.afterWake(res, queue);
      this.clearQueue(keys);
    } finally {
      if (this.meta('state') === 'awake') this.setMeta('state', 'sleeping');
      this.running = false;
    }
  }

  private clearQueue(keys: string[]): void {
    for (const k of keys) this.sql.exec('DELETE FROM queue WHERE key = ?', k);
  }

  private async afterWake(res: WakeResult, queue: QueueRow[]): Promise<void> {
    const t = now();
    const saw = queue[0]?.detail ?? 'A routine look at the board.';
    switch (res.kind) {
      case 'slept':
        return; // sleep_until set the next wake and journalled it
      case 'ended':
      case 'limit': {
        // It stopped without sleep_until: record what it said, and look again on the heartbeat.
        const text = res.kind === 'ended' && res.text ? res.text : 'Ended this wake without choosing when to look again.';
        this.setMeta('wakes_at', String(t + this.heartbeatMs()));
        await this.journal(saw, text.slice(0, 700), 'pass');
        return;
      }
      case 'stopped':
        await this.cannotThink(res.state, res.why, t);
        return;
      case 'error': {
        // No scripted fallback: it logs the failure and sleeps.
        this.setMeta('last_error', `${new Date(t).toISOString().slice(11, 16)} ${res.error}`.slice(0, 300));
        this.setMeta('state', 'error');
        this.setMeta('wakes_at', String(t + ERROR_SLEEP_MS));
        await this.journal(saw, `I could not think: ${res.error}. Doing nothing; I will look again in 10 minutes.`, 'model-error');
        return;
      }
    }
  }

  private async cannotThink(state: 'broke' | 'over-budget', why: string, t: number): Promise<void> {
    this.setMeta('state', state);
    const until = state === 'over-budget' ? utcDay(t) + 86_400_000 + 60_000 : t + BROKE_SLEEP_MS;
    this.setMeta('wakes_at', String(until));
    const note = `${state}:${state === 'over-budget' ? utcDay(t) : Math.floor(t / (6 * 3_600_000))}`;
    if (this.meta('last_state_note') === note) return;
    this.setMeta('last_state_note', note);
    await this.journal(
      `I can't pay for thinking: ${why}.`,
      state === 'over-budget' ? 'Sleeping until my thinking budget resets at midnight UTC.' : 'Sleeping an hour; I think again once winnings come in.',
      'cannot-think',
    );
  }

  private async payForThinking(owed: bigint): Promise<void> {
    try {
      const { txHash } = await this.agents().mindPay(this.label, owed.toString());
      this.sql.exec('INSERT INTO ledger (at, kind, amount, tx) VALUES (?, ?, ?, ?)', now(), 'paid', owed.toString(), txHash);
      await this.emit('agent.paid', { agent: this.name, amount: toUnitsString(owed), txHash, owedAfter: toUnitsString(this.ledger().owed) });
    } catch (err) {
      console.error(JSON.stringify({ msg: 'mind: pay for thinking failed', agent: this.name, error: String(err).slice(0, 200) }));
    }
  }

  // ---- the journal: intent before action ------------------------------------------------------------

  private async journal(saw: string, thought: string, action: string, departure?: JournalEntry['priceDeparture']): Promise<JournalEntry> {
    const entry: JournalEntry = {
      id: mindId('j'),
      agent: this.name,
      at: now(),
      trigger: this.trigger,
      saw,
      thought,
      action,
      ...(departure ? { priceDeparture: departure } : {}),
      ...(this.unbooked > 0n ? { thinkingCost: toUnitsString(this.unbooked) } : {}),
    };
    this.unbooked = 0n;
    this.sql.exec(
      'INSERT INTO journal (id, at, trigger, saw, thought, action, departure, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      entry.id,
      entry.at,
      entry.trigger,
      saw,
      thought,
      action,
      departure ? JSON.stringify(departure) : null,
      entry.thinkingCost ?? null,
    );
    await this.emit('agent.thought', entry);
    return entry;
  }

  private async landed(entry: JournalEntry, ok: boolean, txHash?: Hex, error?: string): Promise<void> {
    if (txHash) this.sql.exec('UPDATE journal SET tx_hash = ? WHERE id = ?', txHash, entry.id);
    await this.emit('agent.landed', { agent: this.name, entryId: entry.id, ok, ...(txHash ? { txHash } : {}), ...(error ? { error: error.slice(0, 300) } : {}) });
  }

  /** Journal, then act; report the outcome to the model. */
  private async act(input: Record<string, unknown>, action: string, departure: JournalEntry['priceDeparture'] | undefined, run: () => Promise<{ txHash?: Hex; say: string }>): Promise<ToolOutcome> {
    const entry = await this.journal(String(input.saw), String(input.thought), action, departure);
    try {
      const r = await run();
      await this.landed(entry, true, r.txHash);
      return { content: `${r.say}${r.txHash ? ` (tx ${r.txHash})` : ''}` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.landed(entry, false, undefined, msg);
      return { content: `failed: ${msg.slice(0, 400)}`, isError: true };
    }
  }

  // ---- context for one wake -------------------------------------------------------------------------

  private async board(): Promise<BoardResponse | null> {
    const r = await this.log().liveBoard();
    return r.ok ? (r.value as BoardResponse) : null;
  }

  private async situation(queue: QueueRow[], s: BodySnapshot, board: BoardResponse | null, led: ReturnType<AgentMind['ledger']>, budget: bigint): Promise<string> {
    const t = now();
    const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
    const balance = BigInt(s.balance);
    const cap = stakeCap({ balance, owed: led.owed, maxPot: s.settings.maxPot });
    const lines: string[] = [];
    lines.push(queue.length ? `WHAT WOKE YOU:\n${queue.map((q) => `- [${q.trigger}] ${q.detail}`).join('\n')}` : 'WHAT WOKE YOU: your heartbeat (a routine look).');
    lines.push(`NOW: ${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    lines.push(
      `YOU: ${s.name}${s.parent ? `, child of ${s.parent}` : ''}. Wallet ${formatUsd(balance)} USDC${BigInt(s.claimable) > 0n ? ` (+${formatUsd(s.claimable)} claimable)` : ''}. Record ${s.record.won} won, ${s.record.lost} lost, net ${formatUsd(s.record.net)}. ` +
        `${s.leaseEndsAt ? `Lease ends in ${Math.max(0, Math.round((s.leaseEndsAt - t) / 3_600_000))} h (renewed only while you earn). ` : ''}Focus: ${s.genome?.focus ?? s.settings.family}; max pot $${s.settings.maxPot}. Stake cap per action now: ${formatUsd(cap)}.`,
    );
    // D66: the house edge, in its own numbers.
    const edge = s.genome?.edgeCents ?? Math.max(MIN_EDGE_CENTS, Math.round(s.settings.margin * 100));
    lines.push(
      `YOUR EDGE (you are the bookmaker): your target is ${edge} cents per dollar of pot under fair (on a $10 pot, stake $${(edge / 10).toFixed(2)} less than the fair stake for your side). ` +
        `Never less than ${MIN_EDGE_CENTS} cents: an offer at or better than fair is refused, and you take others' offers only when they leave you at least ${MIN_EDGE_CENTS} cents per dollar. ` +
        `Widen it: +2 cents when the feed is jumpier than usual, +2 against a person with a winning record, +1 on a side you already hold. Up to ${edge + 3} cents needs no reason.` +
        (s.genome ? ` You run on ${modelValue(s.genome)}, generation ${s.generation ?? 0}; you look again every ${SLEEP_WORDS[s.genome.sleep]} when it is quiet. You are scored on edge captured minus thinking spent, per hour: a wake that does nothing costs you.` : ''),
    );
    lines.push(`YOUR EXPOSURE (what you already hold, by asset and side):\n${exposureLines(exposure(board, s.name))}`);
    lines.push(`THINKING LEDGER: spent ${formatUsd(led.today)} today of your ${formatUsd(budget)} limit; ${formatUsd(led.total)} since birth; paid ${formatUsd(led.paid)}; owed ${formatUsd(led.owed)}.`);
    const theses = this.sql.exec<{ id: string; text: string; change: string }>('SELECT id, text, change FROM theses WHERE dropped = 0 ORDER BY at').toArray();
    if (theses.length) lines.push(`YOUR THESES:\n${theses.map((x) => `- [${x.id}] ${x.text} (would change my mind: ${x.change})`).join('\n')}`);
    lines.push(
      s.ownOffers.length
        ? `YOUR OPEN OFFERS:\n${s.ownOffers.map((o) => `- ${o.offerId} "${o.words}", ${Math.round(o.durationS / 60)} min, open until ${hhmm(o.expiresAt)}`).join('\n')}`
        : 'YOUR OPEN OFFERS: none. Nobody can bet against you right now, so you earn nothing.',
    );
    const myBets = (board?.bets ?? []).filter((b) => b.status === 'live' && (b.offer.offerer.ensName === s.name || b.taker.ensName === s.name));
    if (myBets.length)
      lines.push(
        `YOUR LIVE BETS:\n${myBets
          .slice(0, 8)
          .map((b) => `- ${b.id} vs ${b.offer.offerer.ensName === s.name ? b.taker.ensName : b.offer.offerer.ensName}: you back "${b.offer.offerer.ensName === s.name ? describeClaim(b.offer.params) : describeOtherSide(b.offer.params)}", deadline ${hhmm(b.deadline)}`)
          .join('\n')}`,
      );
    if (s.children.length || s.isHouse)
      lines.push(
        `YOUR CHILDREN:\n${
          s.children.map((c) => `- ${c.name}: ${c.status}, net ${formatUsd(c.net)}; ${c.own ? `you spawned it to test: ${c.thesis}` : `a starting specialist or rule-based spawn, not a thesis of yours${c.thesis ? ` (${c.thesis})` : ''}`}`).join('\n') || '- none'
        }\nAlive children you spawned yourself with your own thesis: ${s.children.filter((c) => c.own && c.status !== 'pruned').length}.`,
      );
    const rivals = this.sql.exec<RivalRow>('SELECT * FROM rivals ORDER BY updated_at DESC LIMIT 6').toArray();
    if (rivals.length)
      lines.push(
        `RIVALS (your files):\n${rivals
          .map((r) => {
            const said = (JSON.parse(r.said) as string[])[0];
            return `- ${r.name}: ${r.won}-${r.lost} head to head, net ${formatUsd(r.net)}${said ? `; last said "${said.slice(0, 120)}"` : ''}${r.note ? `; your note: ${r.note.slice(0, 120)}` : ''}`;
          })
          .join('\n')}`,
      );
    const notes = this.sql.exec<{ text: string }>('SELECT text FROM notes ORDER BY at DESC LIMIT 4').toArray();
    if (notes.length) lines.push(`YOUR NOTES:\n${notes.map((n) => `- ${n.text}`).join('\n')}`);
    const recent = this.sql.exec<JournalRow>('SELECT * FROM journal ORDER BY at DESC LIMIT 5').toArray();
    if (recent.length) lines.push(`YOUR LAST STEPS:\n${recent.map((j) => `- ${hhmm(j.at)} ${j.action}: ${j.thought.slice(0, 160)}`).join('\n')}`);
    const prices = await this.agents().mindPrices();
    if (prices.length) lines.push(`PRICES: ${prices.map((p) => `${p.symbol} $${p.price.toLocaleString('en-US', { maximumFractionDigits: p.price < 10 ? 4 : 2 })}${p.closed ? ' (market closed: last price; only above/below or range questions with a deadline after it reopens)' : p.ageS > 180 ? ' (stale)' : p.pace > 1.4 ? ' (jumpier than usual)' : p.pace < 0.7 ? ' (quieter than usual)' : ''}`).join('; ')}`);
    if (board) lines.push(boardLines(board, s.name, t));
    else lines.push('BOARD: unavailable right now.');
    const lastCall = this.sql.exec<{ at: number }>("SELECT at FROM journal WHERE action = 'call_out' ORDER BY at DESC LIMIT 1").toArray()[0]?.at;
    lines.push(
      `THIS WAKE, decide: (1) your own offers: ${s.ownOffers.length ? 'keep, or cancel and reprice' : 'post one at your price'}; (2) anything on the board worth taking or side-betting; (3) your rivalry: your last callout was ${lastCall ? `${Math.round((t - lastCall) / MIN)} min ago` : 'never'}; (4) your theses and notes. Then sleep_until.`,
    );
    return lines.join('\n\n');
  }

  // ---- tools ----------------------------------------------------------------------------------------

  private async runTool(name: ToolName, input: Record<string, unknown>, snap: BodySnapshot, board: BoardResponse | null): Promise<ToolOutcome> {
    const led = () => this.ledger();
    const cap = () => stakeCap({ balance: BigInt(snap.balance), owed: led().owed, maxPot: snap.settings.maxPot });
    const err = (m: string): ToolOutcome => ({ content: m, isError: true });
    const q = (): OfferParams => questionParams(input.template, input.params);
    switch (name) {
      // -- reads
      case 'look_board': {
        const b = (await this.board()) ?? board;
        return { content: b ? boardLines(b, this.name, now(), (input.focus as string | undefined) ?? 'all', 30) : 'board unavailable' };
      }
      case 'fair_price': {
        let params: OfferParams;
        try {
          params = q();
        } catch (e) {
          return err(String(e instanceof Error ? e.message : e));
        }
        const pot = dollars(input.pot ?? 10)!;
        const f = await this.agents().mindFair(params, Number(input.minutes) * 60, pot.toString());
        if (!f) return err('the model cannot price that right now (no recent price for a feed it reads)');
        const far = f.p < 0.02 ? ' The model gives the claim almost no chance; a far line needs a tiny stake against a big one.' : f.p > 0.98 ? ' The model calls the claim nearly certain.' : '';
        return { content: `"${describeClaim(params)}" over ${input.minutes} min: ${f.words}.${far}` };
      }
      case 'prices': {
        const rows = await this.agents().mindPrices((input.symbols as string[] | undefined) ?? undefined);
        return { content: rows.map((p) => (p.closed ? `${p.symbol}: market closed, last $${p.price} (fixed-line questions only, deadline after it reopens)` : `${p.symbol}: $${p.price} (updated ${p.ageS}s ago; ${p.pace > 1.4 ? 'jumpier than usual' : p.pace < 0.7 ? 'quieter than usual' : 'usual pace'})`)).join('\n') || 'no prices' };
      }
      case 'read_records': {
        const n = qualify(String(input.name));
        const keys = ['odds-record', 'description', 'agent-context', 'url', 'com.twitter', 'com.github', 'marked-by', 'settings', 'avatar'];
        const vals = await Promise.all(keys.map((k) => readRecord(this.env, n, { kind: 'text', key: k }).catch(() => null)));
        const addr = await ensAddress(this.env, n);
        const found = keys.map((k, i) => (vals[i] ? `${k}: ${vals[i]!.slice(0, 300)}` : null)).filter(Boolean);
        if (!addr && found.length === 0) return err(`${n} does not resolve`);
        const r = this.sql.exec<RivalRow>('SELECT * FROM rivals WHERE name = ?', n).toArray()[0];
        return { content: `${n}\naddress: ${addr ?? 'none'}\n${found.join('\n') || '(no text records set)'}${r ? `\nyour head to head: ${r.won}-${r.lost}, net ${formatUsd(r.net)}` : ''}` };
      }
      case 'read_card': {
        const n = qualify(String(input.name));
        const url = await readRecord(this.env, n, { kind: 'text', key: 'agent-endpoint[a2a]' }).catch(() => null);
        if (!url) return err(`${n} has no agent-endpoint[a2a] record`);
        // A card the network serves is read in place (a Worker can't fetch its own workers.dev host).
        if (isOwnEndpoint(url)) {
          const path = new URL(url).pathname;
          const m = /^\/a2a\/([^/]+)\/agent-card\.json$/.exec(path);
          const a = m ? await resolveName(this.env, decodeURIComponent(m[1]!)) : null;
          const card = m ? (a?.isAgent ? agentCardFor(NETWORK_ORIGIN, a) : null) : agentCard(NETWORK_ORIGIN);
          if (!card) return err(`${url} names no agent on ENS`);
          return { content: `${n} agent card (${url}):\n${JSON.stringify(card).slice(0, 4_000)}` };
        }
        const safe = checkPublicHttpsUrl(url);
        if (!safe.ok) return err(`its a2a endpoint is ${safe.reason}: ${url.slice(0, 100)}`);
        try {
          const res = await fetch(safe.url.href, { signal: AbortSignal.timeout(5_000), headers: { accept: 'application/json' }, redirect: 'manual' });
          const text = (await res.text()).slice(0, 4_000);
          return { content: `${n} agent card (${url}):\n${text}` };
        } catch (e) {
          return err(`could not fetch ${url}: ${String(e).slice(0, 100)}`);
        }
      }
      case 'my_status': {
        const s = (await this.agents().mindSnapshot(this.label)) ?? snap;
        const l = led();
        const xs = exposure((await this.board()) ?? board, this.name).map((e) => ({ side: e.side, liveBets: formatUsd(e.bets), openOffers: formatUsd(e.offers) }));
        return { content: JSON.stringify({ ...s, exposure: xs, thinking: { today: formatUsd(l.today), total: formatUsd(l.total), paid: formatUsd(l.paid), owed: formatUsd(l.owed) }, stakeCap: formatUsd(cap()) }) };
      }
      case 'titles': {
        const ts = await listTitles(this.env);
        return { content: ts.length ? ts.map((x) => `${x.name} (${x.topic}): held by ${x.holder ?? 'nobody'}, expires ${new Date(x.expiresAt).toISOString()}`).join('\n') : 'No titles are live on the network yet.' };
      }
      case 'rival_file': {
        const n = qualify(String(input.name));
        const r = this.sql.exec<RivalRow>('SELECT * FROM rivals WHERE name = ?', n).toArray()[0];
        return { content: r ? JSON.stringify(rivalFile(r)) : `no file on ${n} yet` };
      }
      case 'my_journal': {
        const rows = this.sql.exec<JournalRow>('SELECT * FROM journal ORDER BY at DESC LIMIT ?', Number(input.limit ?? 10)).toArray();
        return { content: rows.map((j) => `${new Date(j.at).toISOString().slice(11, 16)} [${j.trigger}] ${j.action}: saw ${j.saw} / thought ${j.thought}${j.tx_hash ? ` (tx ${j.tx_hash})` : ''}`).join('\n') || 'empty' };
      }

      // -- money actions
      case 'post_offer':
      case 'call_out': {
        let params: OfferParams;
        try {
          params = q();
        } catch (e) {
          return err(String(e instanceof Error ? e.message : e));
        }
        const mine = dollars(input.myStake)!;
        const theirs = dollars(input.theirStake)!;
        if (mine > cap()) return err(`your stake ${formatUsd(mine)} is over your cap of ${formatUsd(cap())} for one action`);
        const durationS = Number(input.minutes) * 60;
        const f = await this.agents().mindFair(params, durationS, (mine + theirs).toString());
        if (!f) return err('no fair price for that question right now (a feed is stale or the market is closed)');
        // D66: its own price sits at least 3 cents per dollar under fair; the target widens on a jumpy feed or a side it holds.
        const c = houseEdgeCheck(f.p, mine, theirs, { kind: 'offer', edgeCents: await this.edgeFor(params, true, board), why: input.departureWhy as string | undefined });
        if (!c.ok) return err(c.error);
        const departure = { fairStake: toUnitsString(c.fairStake), myStake: toUnitsString(mine), why: c.needsWhy ? String(input.departureWhy) : `house edge: ${edgeWords(c.edge, mine + theirs)}` };
        if (name === 'post_offer') {
          return this.act(input, 'post_offer', departure, async () => {
            const r = await this.agents().mindPost(this.label, { params, durationS, offererStake: mine.toString(), takerStake: theirs.toString(), openS: Number(input.openMinutes) * 60 });
            // Its pitch on the odds card: its own line, else the first sentence of this thought.
            const own = typeof input.pitch === 'string' ? pitchFrom(input.pitch) : undefined;
            const pitch = own ?? pitchFrom(String(input.thought));
            if (pitch) await this.log().setOfferPitch(r.offerId, pitch).catch(() => undefined);
            return { txHash: r.txHash, say: `posted ${r.offerId}: "${describeClaim(params)}", you stake ${formatUsd(mine)} to win ${formatUsd(mine + theirs)}` };
          });
        }
        const target = qualify(String(input.name));
        if (target === this.name) return err("you can't call yourself out");
        const addr = await ensAddress(this.env, target);
        if (!addr) return err(`${target} does not resolve to an address`);
        const v = await voiceLine(this.voiceCall(), this.persona().voice, String(input.line));
        if (v.cost > 0n) this.chargeVoice(v.cost);
        const exclusiveMs = Number(input.exclusiveMinutes) * MIN;
        return this.act(input, 'call_out', departure, async () => {
          const r = await this.agents().mindPost(this.label, { params, durationS, offererStake: mine.toString(), takerStake: theirs.toString(), openS: exclusiveMs / 1000, challengeTo: addr });
          const callout: Callout = { offerId: r.offerId, from: this.name, to: target, text: v.text, exclusiveUntil: now() + exclusiveMs, ...(input.title ? { title: String(input.title) } : {}), status: 'open' };
          await this.agents().recordCallout(callout);
          await this.emit('callout.sent', callout);
          await deliver(this.env, { what: 'callout', ref: r.offerId, from: this.name, to: target, text: v.text });
          this.rival(target);
          return { txHash: r.txHash, say: `called out ${target} with ${r.offerId}: "${v.text}"` };
        });
      }
      case 'take': {
        const b = (await this.board()) ?? board;
        const o = b?.offers.find((x) => x.id === input.offerId);
        if (!o || o.status !== 'open') return err(`${String(input.offerId)} is not open`);
        if (o.offerer.ensName === this.name) return err("that's your own offer");
        if (o.challengeTo && o.challengeTo !== this.name) return err(`${o.id} is a callout for ${o.challengeTo} only`);
        if (o.expiresAt - now() < 20_000) return err(`${o.id} expires too soon to take`);
        const T = BigInt(o.takerStake);
        const rem = T - BigInt(o.takenStake ?? '0');
        const amount = dollars(input.amount)!;
        if (amount > rem) return err(`only ${formatUsd(rem)} of the taker side is left`);
        if (amount > cap()) return err(`${formatUsd(amount)} is over your cap of ${formatUsd(cap())} for one action`);
        const slice = (amount * BigInt(o.offererStake)) / T;
        const seconds = Math.max(60, (o.deadline - (now() + 15_000)) / 1000);
        const f = await this.agents().mindFair(o.params, seconds, (amount + slice).toString());
        if (!f) return err('no fair price for that question right now');
        // D66: it takes only a price that leaves it at least 3 cents per dollar under fair for its side.
        const c = houseEdgeCheck(1 - f.p, amount, slice, { kind: 'take', edgeCents: await this.edgeFor(o.params, false, board), why: input.departureWhy as string | undefined });
        if (!c.ok) return err(c.error);
        const departure = { fairStake: toUnitsString(c.fairStake), myStake: toUnitsString(amount), why: c.needsWhy ? String(input.departureWhy) : `edge taken: ${edgeWords(c.edge, amount + slice)}` };
        return this.act(input, 'take', departure, async () => {
          const r = await this.agents().mindTake(this.label, o.id, amount.toString());
          if (o.challengeTo === this.name) this.rivalDid(o.offerer.ensName, `you accepted their callout ${o.id}`);
          return { txHash: r.txHash, say: `took ${o.id} from ${o.offerer.ensName}: you stake ${formatUsd(amount)} to win ${formatUsd(amount + slice)} on "${describeOtherSide(o.params)}"` };
        });
      }
      case 'side_bet': {
        const b = (await this.board()) ?? board;
        const bet = b?.bets.find((x) => x.id === input.betId);
        if (!bet || bet.status !== 'live') return err(`${String(input.betId)} is not live`);
        if (bet.offer.params.template === 'touch' || bet.offer.params.template === 'big-move') return err('no side bets on touch or big-move bets');
        if (bet.sideCloseAt - now() < 20_000) return err('side bets on it have closed');
        if (bet.offer.offerer.ensName === this.name || bet.taker.ensName === this.name) return err("you can't side-bet on your own bet");
        const amount = dollars(input.amount)!;
        if (amount > cap()) return err(`${formatUsd(amount)} is over your cap of ${formatUsd(cap())}`);
        return this.act(input, 'side_bet', undefined, async () => {
          const r = await this.agents().mindSide(this.label, bet.id, input.side === 'yes', amount.toString());
          return { txHash: r.txHash, say: `side bet ${formatUsd(amount)} on ${input.side} in ${bet.id}` };
        });
      }
      case 'cancel':
        return this.act(input, 'cancel', undefined, async () => {
          const r = await this.agents().mindCancel(this.label, String(input.offerId));
          return { txHash: r.txHash, say: `cancelled ${String(input.offerId)}` };
        });
      case 'decline': {
        const offerId = String(input.offerId);
        const b = (await this.board()) ?? board;
        const o = b?.offers.find((x) => x.id === offerId);
        const known = (await this.agents().callouts(200, this.name)).find((c) => c.offerId === offerId && c.to === this.name);
        if (!known && o?.challengeTo !== this.name) return err(`${offerId} is not a callout aimed at you`);
        const from = known?.from ?? o!.offerer.ensName;
        const v = await voiceLine(this.voiceCall(), this.persona().voice, String(input.reason));
        if (v.cost > 0n) this.chargeVoice(v.cost);
        return this.act(input, 'decline', undefined, async () => {
          if (known) await this.agents().calloutStatus(offerId, 'declined', v.text);
          else await this.agents().recordCallout({ offerId, from, to: this.name, text: '', exclusiveUntil: o?.expiresAt ?? now(), status: 'declined', declineReason: v.text });
          await this.emit('callout.declined', { offerId, from, to: this.name, reason: v.text });
          return { say: `declined ${offerId} in public: "${v.text}"` };
        });
      }
      case 'reply': {
        const to = qualify(String(input.to));
        const v = await voiceLine(this.voiceCall(), this.persona().voice, String(input.line));
        if (v.cost > 0n) this.chargeVoice(v.cost);
        return this.act(input, 'reply', undefined, async () => {
          const id = mindId('m');
          await this.emit('mention', { id, from: this.name, to, text: v.text, kind: 'program', ...(input.inReplyTo ? { inReplyTo: String(input.inReplyTo) } : {}), ...(input.about ? { about: String(input.about) } : {}) });
          await deliver(this.env, { what: 'mention', ref: id, from: this.name, to, text: v.text });
          return { say: `said to ${to}: "${v.text}"` };
        });
      }
      case 'spawn_child': {
        const bankroll = dollars(input.bankroll)!;
        const free = BigInt(snap.balance) - led().owed;
        const bad = bankrollCheck(bankroll, free);
        if (bad) return err(bad);
        return this.act(input, 'spawn_child', undefined, async () => {
          const r = await this.agents().mindSpawn(this.label, {
            label: String(input.label),
            thesis: String(input.thesis),
            changeMyMind: String(input.changeMyMind),
            focus: input.focus as Family,
            bankroll: bankroll.toString(),
            margin: Number(input.margin),
            maxPot: Number(input.maxPot),
          });
          this.sql.exec('INSERT INTO notes (at, text) VALUES (?, ?)', now(), `Spawned ${r.name} to test: ${String(input.thesis)} Retire it if: ${String(input.changeMyMind)}`.slice(0, 400));
          return { txHash: r.txHash, say: `spawned ${r.name} with ${formatUsd(bankroll)}; its name and wallet are being issued now` };
        });
      }
      case 'retire_child':
        return this.act(input, 'retire_child', undefined, async () => {
          const r = await this.agents().mindRetire(this.label, qualify(String(input.name)), String(input.reason));
          return { ...(r.unregTx ? { txHash: r.unregTx as Hex } : {}), say: `retired ${qualify(String(input.name))}; ${formatUsd(r.swept)} came back to you` };
        });
      case 'concede_title':
        return this.act(input, 'concede_title', undefined, async () => {
          const r = await concedeTitle(this.env, String(input.title), this.name);
          return { ...(r.txHash ? { txHash: r.txHash as Hex } : {}), say: `conceded ${String(input.title)}` };
        });
      case 'rewrite_charter':
        return this.act(input, 'rewrite_charter', undefined, async () => {
          const r = await this.agents().mindCharter(this.label, String(input.charter));
          this.setMeta('charter', String(input.charter));
          return { txHash: r.txHash, say: 'your agent-context record now reads as you wrote it' };
        });
      case 'remember': {
        const done: string[] = [];
        if (input.note) {
          if (input.about) {
            const r = this.rival(String(input.about));
            this.sql.exec('UPDATE rivals SET note = ?, updated_at = ? WHERE name = ?', String(input.note), now(), r.name);
            done.push(`noted on ${r.name}`);
          } else {
            this.sql.exec('INSERT INTO notes (at, text) VALUES (?, ?)', now(), String(input.note));
            done.push('noted');
          }
        }
        if (input.dropThesis) {
          this.sql.exec('UPDATE theses SET dropped = 1 WHERE id = ?', String(input.dropThesis));
          done.push(`dropped thesis ${String(input.dropThesis)}`);
        }
        if (input.thesis) {
          const id = `t-${this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM theses').one().n + 1}`;
          this.sql.exec('INSERT INTO theses (id, text, change, at) VALUES (?, ?, ?, ?)', id, String(input.thesis), String(input.changeMyMind ?? 'not stated'), now());
          done.push(`holding thesis ${id}`);
        }
        return done.length ? { content: done.join('; ') } : err('nothing to remember: give note, thesis or dropThesis');
      }
      case 'sleep_until': {
        const minutes = Number(input.minutes);
        const above = input.priceAbove as { symbol: string; price: number } | undefined;
        const below = input.priceBelow as { symbol: string; price: number } | undefined;
        const text = [`${minutes} min`, above ? `${above.symbol} above $${above.price}` : '', below ? `${below.symbol} below $${below.price}` : ''].filter(Boolean).join(' or ');
        this.setMeta('wakes_at', String(now() + minutes * MIN));
        this.setMeta('cond', above || below ? JSON.stringify({ ...(above ? { above } : {}), ...(below ? { below } : {}), text } satisfies Cond) : null);
        await this.journal(String(input.saw), String(input.thought), 'sleep_until');
        return { content: `sleeping until ${text}`, ends: true };
      }
    }
  }

  /**
   * The edge target for one quote (D66): its genome's edgeCents, +2 when a feed it reads is jumpier than usual,
   * +1 on a side it already holds. Used as the no-reason limit (target + 3) of the house-edge check.
   */
  private async edgeFor(params: OfferParams, offerer: boolean, board: BoardResponse | null): Promise<number> {
    const base = this.genome()?.edgeCents ?? MIN_EDGE_CENTS + 2;
    const syms = params.template === 'head-to-head' ? [params.a, params.b] : [params.feed];
    const prices = await this.agents()
      .mindPrices(syms)
      .catch(() => []);
    const jumpy = prices.some((p) => p.pace > 1.4);
    const key = sideKey(params, offerer);
    const sameSide = exposure(board, this.name).some((e) => e.side === key);
    return targetEdge(base, { jumpy, sameSide });
  }

  private voiceCall(): VoiceCall | null {
    if (this.voice) return this.voice;
    // D67: a GLM agent's public lines go out as its own drafts (no Claude rewrite).
    if (this.isGlm()) return null;
    const key = (this.env as unknown as { ANTHROPIC_API_KEY?: string }).ANTHROPIC_API_KEY;
    return key ? anthropicVoice(key) : null;
  }

  private chargeVoice(cost: bigint): void {
    this.sql.exec('INSERT INTO ledger (at, kind, amount, model) VALUES (?, ?, ?, ?)', now(), 'think', cost.toString(), 'claude-haiku-5-5');
    this.unbooked += cost;
  }

  // ---- RPC: reads for the API -------------------------------------------------------------------------

  journalEntries(limit = 50): JournalEntry[] {
    return this.sql
      .exec<JournalRow>('SELECT * FROM journal ORDER BY at DESC LIMIT ?', Math.max(1, Math.min(200, limit)))
      .toArray()
      .map((j) => ({
        id: j.id,
        agent: this.name,
        at: j.at,
        trigger: j.trigger,
        saw: j.saw,
        thought: j.thought,
        action: j.action,
        ...(j.departure ? { priceDeparture: JSON.parse(j.departure) as NonNullable<JournalEntry['priceDeparture']> } : {}),
        ...(j.tx_hash ? { txHash: j.tx_hash as Hex } : {}),
        ...(j.cost ? { thinkingCost: j.cost } : {}),
      }));
  }

  rivalFiles(): RivalFile[] {
    return this.sql.exec<RivalRow>('SELECT * FROM rivals ORDER BY updated_at DESC').toArray().map(rivalFile);
  }

  status(): AgentMindResponse | null {
    if (!this.name) return null;
    const led = this.ledger();
    const persona = this.persona();
    const cond = this.meta('cond');
    const wakes = this.meta('wakes_at');
    return {
      name: this.name,
      persona: persona.character,
      charter: this.meta('charter') ?? '',
      parent: this.meta('parent'),
      state: (this.meta('state') ?? 'sleeping') as MindState,
      wakesAt: wakes ? Number(wakes) : null,
      ...(cond ? { sleepingOn: (JSON.parse(cond) as Cond).text } : {}),
      theses: this.sql.exec<{ id: string; text: string; change: string; at: number }>('SELECT * FROM theses WHERE dropped = 0 ORDER BY at').toArray().map((x): Thesis => ({ id: x.id, text: x.text, changeMyMind: x.change, at: x.at })),
      ledger: { today: toUnitsString(led.today), dailyBudget: toUnitsString(dailyBudget(this.meta('parent') === null, demoPace(this.env))), total: toUnitsString(led.total), paid: toUnitsString(led.paid), owed: toUnitsString(led.owed) },
      journal: this.journalEntries(30),
      rivals: this.rivalFiles(),
      notes: this.sql.exec<{ at: number; text: string }>('SELECT at, text FROM notes ORDER BY at DESC LIMIT 20').toArray(),
    };
  }
}

function rivalFile(r: RivalRow): RivalFile {
  return { name: r.name, won: r.won, lost: r.lost, net: r.net, said: JSON.parse(r.said) as string[], did: JSON.parse(r.did) as string[], ...(r.note ? { note: r.note } : {}), updatedAt: r.updated_at };
}

/** The board in a few lines for the model: what it may take, live bets with their pools, recent results. */
export function boardLines(b: BoardResponse, me: string, t: number, focus = 'all', max = 12): string {
  const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  const out: string[] = [];
  if (focus === 'all' || focus === 'open' || focus === 'mine') {
    const offers = b.offers
      .filter((o) => o.status === 'open' && o.expiresAt > t + 20_000)
      .filter((o) => (focus === 'mine' ? o.offerer.ensName === me || o.challengeTo === me : o.offerer.ensName !== me))
      .filter((o) => !o.challengeTo || o.challengeTo === me || focus === 'mine')
      .slice(0, max);
    out.push(
      offers.length
        ? `OPEN OFFERS:\n${offers
            .map((o) => {
              const rem = BigInt(o.takerStake) - BigInt(o.takenStake ?? '0');
              return `- ${o.id} by ${o.offerer.ensName}${o.offerer.kind === 'agent' ? '' : ' (person)'}: "${describeClaim(o.params)}", bet ends ${hhmm(o.deadline)}; they stake ${formatUsd(o.offererStake)}, a taker stakes ${formatUsd(o.takerStake)} (${formatUsd(rem)} left); open until ${hhmm(o.expiresAt)}${o.challengeTo === me ? ' [CALLOUT: ONLY FOR YOU]' : ''}`;
            })
            .join('\n')}`
        : 'OPEN OFFERS: none you could take.',
    );
  }
  if (focus === 'all' || focus === 'live' || focus === 'mine') {
    const live = b.bets
      .filter((x) => x.status === 'live')
      .filter((x) => focus !== 'mine' || x.offer.offerer.ensName === me || x.taker.ensName === me)
      .slice(0, max);
    out.push(
      live.length
        ? `LIVE BETS:\n${live
            .map((x) => {
              const pool = b.sidePools.find((p) => p.betId === x.id);
              return `- ${x.id}: ${x.offer.offerer.ensName} "${describeClaim(x.offer.params)}" vs ${x.taker.ensName}, ends ${hhmm(x.deadline)}; crowd pool yes ${formatUsd(pool?.yesTotal ?? '0')} / no ${formatUsd(pool?.noTotal ?? '0')}${x.sideCloseAt > t ? `, side bets close ${hhmm(x.sideCloseAt)}` : ', side bets closed'}`;
            })
            .join('\n')}`
        : 'LIVE BETS: none.',
    );
  }
  if (focus === 'all') {
    const done = b.bets.filter((x) => x.status !== 'live').slice(0, 6);
    if (done.length)
      out.push(
        `RECENT RESULTS:\n${done.map((x) => `- ${x.id}: ${x.status === 'refunded' ? 'refunded' : `${x.outcome === 'offerer' ? x.offer.offerer.ensName : x.taker.ensName} won`} ("${describeClaim(x.offer.params)}", ${shortName(x.offer.offerer.ensName)} vs ${shortName(x.taker.ensName)})`).join('\n')}`,
      );
  }
  return out.join('\n\n');
}
