// The agents object: runs the house agent and its specialists on Sepolia in
// one loop on an alarm (DATA=live, about every 20 s). Each tick: refresh
// prices, read the board, and for each agent keep 1–3 short-expiry offers
// (replaced as prices move), take mispriced human offers, side-bet on lopsided
// crowd pools and claim winnings. Every action appends `agent.action` with a
// one-line reason. It also issues agents' ENS names and records step by step,
// renews healthy specialists' short leases, and spawns and prunes specialists
// (worker/agents/fleet.ts). Fixtures mode never arms the alarm.

import { DurableObject } from 'cloudflare:workers';
import { decodeEventLog, encodeFunctionData, erc20Abi, formatEther, type Hex as ViemHex } from 'viem';
import type { BoardResponse, FleetAgent, FleetResponse, FleetStatus } from '../../core/api';
import { ensRecordHookAbi, oddsBookAbi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import { formatUsd, toUnitsString } from '../../core/money';
import type { EventPayloads } from '../../core/events';
import type { Hex, OfferParams } from '../../core/types';
import { IDENTITY_REGISTRY, PROVISION_STEPS, provisionStep, registryState, renewLease, unregisterName, verifyAgent, type ProvisionState, type ProvisionStep, type RegistryState, type VerifyReport } from '../agents/ens';
import { BAR_BETS, BAR_NET, belowBar, demandByFamily, nextForcedStep, nextLabel, planReview, stemFor, type MemberView, type Plan } from '../agents/fleet';
import { PriceHistory } from '../agents/history';
import { formatSettings, parseSettings, registrationFile, type AgentSettings } from '../agents/records';
import { CORE_AGENTS, FAMILY_TOPIC, HOUSE_LABEL, HOUSE_NAME, agentContext, familyOf, fullName } from '../agents/roster';
import { decideSide, decideTake, marketsOpen, OFFER_EXPIRY_S, priceOffer, proposeOffer, shouldReplace, START_DELAY_S, type OwnOffer, type Proposal } from '../agents/strategy';
import { labelTakenOnChain } from '../names/issue';
import { derivedAccount, publicClient } from '../live/clients';
import { encodeOfferParams } from '../live/params';
import { approvalCalls, revertReason, sendAs, type Call } from '../live/tx';
import { payoutForAgent, preferenceCall, winnerOf } from '../agents/payout';
import { eventLogName } from './event-log';

export const AGENTS_NAME = 'agents';

const TICK_MS = 20_000;
const REVIEW_EVERY_MS = 5 * 60_000;
const PROVISION_BUDGET_MS = 50_000;
/** Renew a healthy specialist's lease when less than this is left. */
const RENEW_WHEN_LEFT_S = 12 * 3600;
/** Offers each agent keeps open. */
const SLOTS = 2;
/** The most an agent escrows in one action, as a share of its balance. */
const BUDGET_SHARE = 0.3;
/** Quotes asked for over MCP stay open this long. */
const QUOTE_EXPIRY_S = 60;
const ZERO: Hex = '0x0000000000000000000000000000000000000000';

export interface AgentStatus {
  name: string;
  address: Hex;
  ethBalance: string;
  usdcBalance: string;
  openOffers: number;
  lastAction?: { at: number; action: string; reason: string };
}

export interface QuoteResult {
  offerId: string;
  offerer: string;
  offererStake: string;
  takerStake: string;
  expiresAt: number;
  durationS: number;
  reason: string;
  txHash: Hex;
}

type AgentRow = {
  label: string;
  idx: number;
  settings: string;
  parent: string | null;
  topic: string;
  status: string; // active | pruned
  step: string; // a provisioning step, or 'done'
  spawned: number;
  resolver: string | null;
  agent_id: string | null;
  attempts: number;
  retry_at: number;
  error: string | null;
  txs: string;
  report: string | null;
  reason: string | null;
  spawned_at: number;
  pruned_at: number | null;
};

type OfferRow = { offer_id: number; label: string; slot: number; params: string; duration_s: number; expires_at: number; p: number; open: number };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const now = () => Date.now();

function provisionState(r: AgentRow): ProvisionState {
  return {
    label: r.label,
    index: r.idx,
    settings: parseSettings(r.settings)!,
    parent: r.parent,
    topic: r.topic,
    resolver: (r.resolver as Hex | null) ?? null,
    agentId: r.agent_id,
    spawned: r.spawned === 1,
  };
}

export class Agents extends DurableObject<Env> {
  private sql: SqlStorage;
  private history: PriceHistory;
  private feeBps = 100;
  private ticking = false;
  private fleetCache: { at: number; body: FleetResponse } | null = null;
  private pendingApproval = new Set<string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.history = new PriceHistory(this.sql, env.PYTH_API_KEY);
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS agents (
        label TEXT PRIMARY KEY, idx INTEGER NOT NULL UNIQUE, settings TEXT NOT NULL, parent TEXT, topic TEXT NOT NULL,
        status TEXT NOT NULL, step TEXT NOT NULL, spawned INTEGER NOT NULL DEFAULT 0, resolver TEXT, agent_id TEXT,
        attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, error TEXT, txs TEXT NOT NULL DEFAULT '[]',
        report TEXT, reason TEXT, spawned_at INTEGER NOT NULL, pruned_at INTEGER)`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS own_offers (
        offer_id INTEGER PRIMARY KEY, label TEXT NOT NULL, slot INTEGER NOT NULL, params TEXT NOT NULL, duration_s INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, p REAL NOT NULL, open INTEGER NOT NULL DEFAULT 1)`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS side_bets (
        bet_id INTEGER NOT NULL, label TEXT NOT NULL, on_yes INTEGER NOT NULL, amount TEXT NOT NULL, claimed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bet_id, label))`);
      this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      this.sql.exec('CREATE TABLE IF NOT EXISTS payouts (bet_id INTEGER PRIMARY KEY, label TEXT NOT NULL, token TEXT NOT NULL, at INTEGER NOT NULL)');
      this.sql.exec(`CREATE TABLE IF NOT EXISTS actions (at INTEGER NOT NULL, label TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL)`);
      const t = now();
      for (const a of CORE_AGENTS) {
        this.sql.exec(
          `INSERT OR IGNORE INTO agents (label, idx, settings, parent, topic, status, step, spawned, spawned_at) VALUES (?, ?, ?, ?, ?, 'active', ?, 0, ?)`,
          a.label,
          a.index,
          formatSettings(a.settings),
          a.parent,
          a.topic,
          PROVISION_STEPS[0],
          t,
        );
      }
    });
  }

  // ---- small helpers ---------------------------------------------------------------------

  private meta(key: string): string | null {
    return this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null;
  }
  private setMeta(key: string, value: string): void {
    this.sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, value);
  }
  private rows(): AgentRow[] {
    return this.sql.exec<AgentRow>('SELECT * FROM agents ORDER BY idx').toArray();
  }
  private row(label: string): AgentRow | undefined {
    return this.sql.exec<AgentRow>('SELECT * FROM agents WHERE label = ?', label).toArray()[0];
  }
  private address(r: { idx: number }): Hex {
    return derivedAccount(this.env, r.idx).address;
  }

  private async emit<T extends 'agent.action' | 'agent.spawned' | 'agent.pruned'>(type: T, data: EventPayloads[T]): Promise<void> {
    try {
      await this.env.EVENT_LOG.getByName(eventLogName(this.env)).append(type, data);
    } catch (err) {
      console.error(JSON.stringify({ msg: 'agents: event append failed', type, error: String(err) }));
    }
  }

  /** One line on why an agent did something, to the event log (and kept here for /admin/status). */
  private async act(label: string, action: string, reason: string): Promise<void> {
    this.sql.exec('INSERT INTO actions (at, label, action, reason) VALUES (?, ?, ?, ?)', now(), label, action, reason);
    this.sql.exec('DELETE FROM actions WHERE at < ?', now() - 24 * 3_600_000);
    console.log(JSON.stringify({ msg: 'agent.action', agent: fullName(label), action, reason }));
    await this.emit('agent.action', { agent: fullName(label), action, reason });
  }

  private async fail(label: string, what: string, err: unknown): Promise<void> {
    const reason = `${what} failed: ${revertReason(err)}`.slice(0, 400);
    await this.act(label, 'error', reason);
  }

  // ---- lifecycle ----------------------------------------------------------------------------

  /** Arm the loop (DATA=live only). Safe to call often. */
  async start(): Promise<{ armed: boolean }> {
    if (this.env.DATA !== 'live') return { armed: false };
    const at = await this.ctx.storage.getAlarm();
    if (at === null) await this.ctx.storage.setAlarm(now() + 1_000);
    return { armed: true };
  }

  async stop(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    if (this.env.DATA !== 'live') return;
    try {
      await this.tick();
    } catch (err) {
      console.error(JSON.stringify({ msg: 'agents tick failed', error: String(err) }));
    } finally {
      await this.ctx.storage.setAlarm(now() + TICK_MS);
    }
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.meta('backfilled') === null) {
        await this.history.backfill().catch(() => 0);
        this.setMeta('backfilled', String(now()));
      }
      await this.history.poll().catch((err) => console.error(JSON.stringify({ msg: 'agents: price poll failed', error: String(err) })));
      if (this.meta('feeBps') === null) {
        const fee = await publicClient(this.env).readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'feeBps' });
        this.setMeta('feeBps', String(fee));
      }
      this.feeBps = Number(this.meta('feeBps') ?? 100);
      const board = await this.board();
      await Promise.all([this.trade(board), this.provision(PROVISION_BUDGET_MS)]);
      await this.review(board);
    } finally {
      this.ticking = false;
    }
  }

  private async board(): Promise<BoardResponse | null> {
    const r = await this.env.EVENT_LOG.getByName(eventLogName(this.env)).liveBoard();
    if (!r.ok) {
      console.error(JSON.stringify({ msg: 'agents: board read failed', error: r.error }));
      return null;
    }
    return r.value as BoardResponse;
  }

  // ---- trading -------------------------------------------------------------------------------

  /** Agents that trade: not pruned, and (if spawned) with their name issued. */
  private traders(): AgentRow[] {
    // Specialists first, so they get first pick of offers in their family; the house takes what's left.
    return this.rows()
      .filter((r) => r.status === 'active' && (r.spawned === 0 || r.step === 'done'))
      .sort((a, b) => (a.label === HOUSE_LABEL ? 1 : 0) - (b.label === HOUSE_LABEL ? 1 : 0) || a.idx - b.idx);
  }

  private async trade(board: BoardResponse | null): Promise<void> {
    const t = now();
    const view = this.history.view(t);
    const traders = this.traders();
    const fleet = new Set(this.rows().map((r) => this.address(r).toLowerCase()));
    const pc = publicClient(this.env);
    // Balances and claimable payouts, in one multicall.
    const reads = await pc.multicall({
      contracts: traders.flatMap((r) => [
        { address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [this.address(r)] } as const,
        { address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claimable', args: [this.address(r)] } as const,
      ]),
      allowFailure: true,
    });
    const balance = new Map<string, bigint>();
    const claimable = new Map<string, bigint>();
    traders.forEach((r, i) => {
      balance.set(r.label, (reads[2 * i]?.result as bigint | undefined) ?? 0n);
      claimable.set(r.label, (reads[2 * i + 1]?.result as bigint | undefined) ?? 0n);
    });
    await this.refreshOwnOffers();

    // Takes and side bets are planned for the whole fleet first, so two agents never take the same offer.
    const takes = new Map<string, ReturnType<typeof decideTake>>();
    const sides = new Map<string, ReturnType<typeof decideSide>>();
    if (board) {
      const claimed = new Set<string>();
      for (const r of traders) {
        const s = parseSettings(r.settings)!;
        const budget = this.budget(balance.get(r.label) ?? 0n);
        for (const o of board.offers) {
          if (claimed.has(o.id)) continue;
          const d = decideTake(s, o, view, t, budget, this.feeBps, fleet, this.address(r));
          if (d) {
            takes.set(r.label, d);
            claimed.add(o.id);
            break;
          }
        }
        const mine = new Set(this.sql.exec<{ bet_id: number }>('SELECT bet_id FROM side_bets WHERE label = ?', r.label).toArray().map((x) => `b-${x.bet_id}`));
        for (const b of board.bets) {
          if (mine.has(b.id) || claimed.has(b.id)) continue;
          const pool = board.sidePools.find((p) => p.betId === b.id);
          const d = decideSide(s, b, pool, view, t, budget, this.feeBps, this.address(r), this.startPrices(b));
          if (d) {
            sides.set(r.label, d);
            claimed.add(b.id); // one agent per bet per tick
            break;
          }
        }
      }
    }
    await Promise.allSettled(
      traders.map((r) => this.runAgent(r, view, balance.get(r.label) ?? 0n, claimable.get(r.label) ?? 0n, takes.get(r.label) ?? null, sides.get(r.label) ?? null, board)),
    );
  }

  private budget(balance: bigint): bigint {
    return (balance * BigInt(Math.round(BUDGET_SHARE * 100))) / 100n;
  }

  /** USD start prices for a live bet, from our own history (exact) or the board's cents (assets of $5 or more). */
  private startPrices(b: BoardResponse['bets'][number]): Record<string, number> | undefined {
    const syms = b.offer.params.template === 'head-to-head' ? [b.offer.params.a, b.offer.params.b] : [b.offer.params.feed];
    const out: Record<string, number> = {};
    for (const s of syms) {
      const own = this.history.near(s, b.startAt, 15_000);
      const cents = b.startPrices?.[s];
      if (own !== null) out[s] = own;
      else if (cents !== undefined && cents >= 500) out[s] = cents / 100;
      else return undefined;
    }
    return out;
  }

  /** Mark our offers that were taken in full, cancelled or expired on chain as closed. */
  private async refreshOwnOffers(): Promise<void> {
    const open = this.sql.exec<OfferRow>('SELECT * FROM own_offers WHERE open = 1').toArray();
    if (open.length === 0) return;
    const res = await publicClient(this.env).multicall({
      contracts: open.map((o) => ({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [BigInt(o.offer_id)] }) as const),
      allowFailure: true,
    });
    open.forEach((o, i) => {
      const r = res[i]?.result as { open: boolean } | undefined;
      if (r && !r.open) this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', o.offer_id);
    });
  }

  private ownOffers(label: string): OfferRow[] {
    return this.sql.exec<OfferRow>('SELECT * FROM own_offers WHERE label = ? AND open = 1 ORDER BY slot', label).toArray();
  }

  private offerInput(prop: Proposal, expiresAt: number) {
    const { source, params } = encodeOfferParams(prop.params);
    return {
      source,
      params,
      offererStake: prop.stakes.offererStake,
      takerStake: prop.stakes.takerStake,
      expiresAt: BigInt(expiresAt),
      deadline: 0n,
      duration: BigInt(prop.durationS),
      challengeTo: ZERO,
    };
  }

  /** Send calls from an agent's key, then read the new offer id (OfferPosted by this agent) from the receipt. */
  private async sendOffer(r: AgentRow, calls: Call[]): Promise<{ offerId: number; hash: Hex }> {
    const sent = await sendAs(this.env, r.idx, calls);
    await this.noteApproval(r);
    const last = sent[sent.length - 1]!;
    const receipt = await publicClient(this.env).getTransactionReceipt({ hash: last.hash });
    for (const log of receipt.logs) {
      if (!same(log.address, SEPOLIA.oddsBook)) continue;
      try {
        const ev = decodeEventLog({ abi: oddsBookAbi, topics: log.topics as [ViemHex, ...ViemHex[]], data: log.data });
        if (ev.eventName === 'OfferPosted') return { offerId: Number((ev.args as { offerId: bigint }).offerId), hash: last.hash };
      } catch {
        /* another event */
      }
    }
    throw new Error('no OfferPosted in the receipt');
  }

  /** The one-time USDC approval, if still needed; logged once it has been sent. */
  private async approvals(r: AgentRow, amount: bigint): Promise<Call[]> {
    const calls = await approvalCalls(this.env, this.address(r), amount);
    if (calls.length > 0) this.pendingApproval.add(r.label);
    return calls;
  }

  private async noteApproval(r: AgentRow): Promise<void> {
    if (!this.pendingApproval.delete(r.label)) return;
    await this.act(r.label, 'approve', 'Approved the odds contract to move its USDC (once), so it can post, take and side-bet.');
  }

  private async runAgent(
    r: AgentRow,
    view: ReturnType<PriceHistory['view']>,
    balance: bigint,
    claimable: bigint,
    take: ReturnType<typeof decideTake>,
    side: ReturnType<typeof decideSide>,
    board: BoardResponse | null,
  ): Promise<void> {
    const s = parseSettings(r.settings)!;
    const t = now();
    let budget = this.budget(balance);

    // 1. Winnings the contract couldn't push.
    if (claimable > 0n) {
      try {
        await sendAs(this.env, r.idx, [{ to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'claim' }), label: 'claim' }]);
        await this.act(r.label, 'claim', `Claimed ${formatUsd(claimable)} of winnings the contract held for it.`);
      } catch (err) {
        await this.fail(r.label, 'claim', err);
      }
    }

    // 2. Quotes asked for over MCP that expired untaken: take the stake back.
    for (const o of this.ownOffers(r.label).filter((o) => o.slot < 0 && o.expires_at * 1000 < t)) {
      try {
        await sendAs(this.env, r.idx, [{ to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'cancelOffer', args: [BigInt(o.offer_id)] }), label: 'cancel' }]);
        this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', o.offer_id);
        await this.act(r.label, 'cancel', `Took back the stake on its expired quote o-${o.offer_id}; nobody took it.`);
      } catch (err) {
        this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', o.offer_id);
        await this.fail(r.label, `cancel o-${o.offer_id}`, err);
      }
    }

    // 3. Keep SLOTS offers open, replacing them as they near expiry or the price moves.
    const rotation = Math.floor(t / (10 * 60_000));
    const own = this.ownOffers(r.label).filter((o) => o.slot >= 0);
    let posted = 0;
    for (let slot = 0; slot < SLOTS && posted < 2; slot++) {
      const cur = own.find((o) => o.slot === slot);
      const k = r.idx * 3 + slot * 2 + rotation;
      if (cur) {
        const ownOffer: OwnOffer = { offerId: cur.offer_id, params: JSON.parse(cur.params) as OfferParams, durationS: cur.duration_s, expiresAt: cur.expires_at, p: cur.p };
        const why = shouldReplace(ownOffer, s, t, view);
        if (!why.replace) continue;
        const prop = proposeOffer(s, k, t, view, budget, this.feeBps, 'Replaced its quote with');
        if (!prop) continue;
        const expiresAt = Math.floor(t / 1000) + OFFER_EXPIRY_S;
        try {
          const calls = [
            ...(await this.approvals(r, prop.stakes.offererStake)),
            { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'replaceOffer', args: [BigInt(cur.offer_id), this.offerInput(prop, expiresAt)] }), label: 'replace' } as Call,
          ];
          const res = await this.sendOffer(r, calls);
          this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', cur.offer_id);
          this.sql.exec('INSERT OR REPLACE INTO own_offers (offer_id, label, slot, params, duration_s, expires_at, p, open) VALUES (?, ?, ?, ?, ?, ?, ?, 1)', res.offerId, r.label, slot, JSON.stringify(prop.params), prop.durationS, expiresAt, prop.p);
          await this.act(r.label, 'replace', `${prop.reason.replace(/\.$/, '')}; o-${cur.offer_id} → o-${res.offerId} because ${why.why}.`);
          posted++;
        } catch (err) {
          // The old offer may have been taken or expired by the keeper in the meantime: forget it and post fresh next tick.
          this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', cur.offer_id);
          await this.fail(r.label, `replace o-${cur.offer_id}`, err);
        }
      } else {
        const prop = proposeOffer(s, k, t, view, budget, this.feeBps);
        if (!prop) {
          if (s.family === 'rwa' && slot === 0 && this.meta(`idle:${r.label}`) !== String(rotation)) {
            this.setMeta(`idle:${r.label}`, String(rotation));
            await this.act(r.label, 'wait', 'No quotes: the equity, metal and FX markets are closed now, so their prices are frozen and could not settle.');
          }
          continue;
        }
        if (prop.stakes.offererStake > budget) continue;
        const expiresAt = Math.floor(t / 1000) + OFFER_EXPIRY_S;
        try {
          const calls = [
            ...(await this.approvals(r, prop.stakes.offererStake)),
            { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [this.offerInput(prop, expiresAt)] }), label: 'post' } as Call,
          ];
          const res = await this.sendOffer(r, calls);
          this.sql.exec('INSERT OR REPLACE INTO own_offers (offer_id, label, slot, params, duration_s, expires_at, p, open) VALUES (?, ?, ?, ?, ?, ?, ?, 1)', res.offerId, r.label, slot, JSON.stringify(prop.params), prop.durationS, expiresAt, prop.p);
          budget -= prop.stakes.offererStake;
          await this.act(r.label, 'post', `${prop.reason.replace(/\.$/, '')} (o-${res.offerId}).`);
          posted++;
        } catch (err) {
          await this.fail(r.label, 'post', err);
        }
      }
    }

    // 4. Take one mispriced human offer.
    if (take) {
      try {
        const id = BigInt(take.offerId.replace(/^o-/, ''));
        await sendAs(this.env, r.idx, [
          ...(await this.approvals(r, take.amount)),
          { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'take', args: [id, take.amount] }), label: 'take' },
        ]);
        await this.noteApproval(r);
        await this.act(r.label, 'take', take.reason);
      } catch (err) {
        await this.fail(r.label, `take ${take.offerId}`, err);
      }
    }

    // 5. One side bet on a lopsided pool.
    if (side) {
      try {
        const id = BigInt(side.betId.replace(/^b-/, ''));
        await sendAs(this.env, r.idx, [
          ...(await this.approvals(r, side.amount)),
          { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'sideBet', args: [id, side.onYes, side.amount] }), label: 'sideBet' },
        ]);
        await this.noteApproval(r);
        this.sql.exec('INSERT OR IGNORE INTO side_bets (bet_id, label, on_yes, amount) VALUES (?, ?, ?, ?)', Number(id), r.label, side.onYes ? 1 : 0, side.amount.toString());
        await this.act(r.label, 'side-bet', side.reason);
      } catch (err) {
        await this.fail(r.label, `side bet ${side.betId}`, err);
      }
    }

    // 6. Collect side-bet winnings (or refunds) once a bet is decided.
    if (board) {
      const done = new Map(board.bets.filter((b) => b.status !== 'live').map((b) => [b.id, b]));
      for (const sb of this.sql.exec<{ bet_id: number; on_yes: number; amount: string }>('SELECT bet_id, on_yes, amount FROM side_bets WHERE label = ? AND claimed = 0', r.label).toArray()) {
        const b = done.get(`b-${sb.bet_id}`);
        if (!b) continue;
        const won = b.status === 'refunded' || (b.outcome === 'offerer') === (sb.on_yes === 1);
        this.sql.exec('UPDATE side_bets SET claimed = 1 WHERE bet_id = ? AND label = ?', sb.bet_id, r.label);
        if (!won) {
          await this.act(r.label, 'side-bet lost', `Lost its ${formatUsd(BigInt(sb.amount))} side bet on b-${sb.bet_id}.`);
          continue;
        }
        try {
          await sendAs(this.env, r.idx, [{ to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'claimSide', args: [BigInt(sb.bet_id)] }), label: 'claimSide' }]);
          await this.act(r.label, 'claim', `Collected its side bet on b-${sb.bet_id} (${b.status === 'refunded' ? 'refunded' : 'won'}).`);
        } catch (err) {
          await this.fail(r.label, `claim side bet b-${sb.bet_id}`, err);
        }
      }
    }

    // 7. Winnings in the token the agent's ENS name prefers (ENSIP-31): bets it won in the last 2 hours.
    if (board) {
      const me = fullName(r.label);
      for (const b of board.bets) {
        if (winnerOf(b) !== me || b.deadline < t - 2 * 3_600_000) continue;
        const id = Number(b.id.replace(/^b-/, ''));
        if (this.sql.exec('SELECT 1 FROM payouts WHERE bet_id = ?', id).toArray().length > 0) continue;
        await this.payOut(r, b.id).catch(() => undefined); // logged as an error action; retried next tick
      }
    }
  }

  /** Pay one won bet in the agent's preferred token (USDC: nothing to send) and remember it. */
  private async payOut(r: AgentRow, betId: string) {
    const id = Number(betId.replace(/^b-/, ''));
    this.sql.exec('INSERT OR IGNORE INTO payouts (bet_id, label, token, at) VALUES (?, ?, ?, ?)', id, r.label, 'pending', now());
    try {
      const res = await payoutForAgent(this.env, r.idx, fullName(r.label), this.address(r), betId);
      this.sql.exec('UPDATE payouts SET token = ? WHERE bet_id = ?', res.token, id);
      if (res.token !== 'USDC') await this.act(r.label, 'payout', res.reason);
      return res;
    } catch (err) {
      this.sql.exec('DELETE FROM payouts WHERE bet_id = ?', id);
      await this.fail(r.label, `payout ${betId}`, err);
      throw err;
    }
  }

  /**
   * Admin: set an agent's payment-preference (its own key writes it on its own resolver).
   * `idx` names the key when this object has no row for the label (e.g. a local dev copy).
   */
  async setPreference(label: string, token: 'USDC' | 'ETH', idx?: number): Promise<{ txHash: Hex } | null> {
    const keyIndex = this.row(label)?.idx ?? idx;
    if (keyIndex === undefined) return null;
    const reg = await registryState(this.env, label);
    if (!reg.live || /^0x0{40}$/i.test(reg.resolver)) return null;
    const [sent] = await sendAs(this.env, keyIndex, [preferenceCall(reg.resolver, fullName(label), token)]);
    await this.act(label, 'preference', `Set its ENS payment-preference to ${token} on Sepolia; winnings it gets from now on are paid in ${token}.`);
    return { txHash: sent!.hash };
  }

  /** Admin: run the payout step now for one bet the agent won (`idx` as for setPreference). */
  async payoutNow(label: string, betId: string, idx?: number) {
    const r = this.row(label) ?? (idx === undefined ? undefined : ({ label, idx } as AgentRow));
    if (!r) return null;
    const res = await this.payOut(r, betId);
    return { ...res, payout: res.payout.toString() };
  }

  // ---- odds as a service (S4E calls this for get_odds) --------------------------------------------

  /**
   * Ask the right specialist to post a short-expiry offer on this question now.
   * Returns null when no agent will quote it (closed market, no price, no budget).
   */
  async quote(params: OfferParams, durationS = 30 * 60): Promise<QuoteResult | null> {
    if (this.env.DATA !== 'live') return null;
    const t = now();
    if (this.history.latest('ETH/USD') === null || t - (this.history.latest('ETH/USD')?.t ?? 0) > 60_000) await this.history.poll().catch(() => 0);
    const view = this.history.view(t);
    const fam = familyOf(params.template, params.template === 'head-to-head' ? [params.a, params.b] : [params.feed]);
    const traders = this.traders();
    const r = traders.find((x) => parseSettings(x.settings)?.family === fam) ?? traders.find((x) => x.label === HOUSE_LABEL);
    if (!r) return null;
    const s = parseSettings(r.settings)!;
    const balance = await publicClient(this.env).readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [this.address(r)] });
    const dur = Math.max(5 * 60, Math.min(24 * 3600, Math.round(durationS)));
    if (!marketsOpen(params, t, t + (QUOTE_EXPIRY_S + START_DELAY_S + dur + 600) * 1000)) return null;
    const prop = priceOffer(s, { params, durationS: dur, why: 'Asked for over MCP' }, r.idx, view, this.budget(balance), this.feeBps, 'Quoted');
    if (!prop) return null;
    const expiresAt = Math.floor(t / 1000) + QUOTE_EXPIRY_S;
    const res = await this.sendOffer(r, [
      ...(await this.approvals(r, prop.stakes.offererStake)),
      { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [this.offerInput(prop, expiresAt)] }), label: 'quote' },
    ]);
    this.sql.exec('INSERT OR REPLACE INTO own_offers (offer_id, label, slot, params, duration_s, expires_at, p, open) VALUES (?, ?, -1, ?, ?, ?, ?, 1)', res.offerId, r.label, JSON.stringify(prop.params), prop.durationS, expiresAt, prop.p);
    await this.act(r.label, 'quote', `${prop.reason.replace(/\.$/, '')} (o-${res.offerId}, open ${QUOTE_EXPIRY_S} s).`);
    return {
      offerId: `o-${res.offerId}`,
      offerer: fullName(r.label),
      offererStake: prop.stakes.offererStake.toString(),
      takerStake: prop.stakes.takerStake.toString(),
      expiresAt: expiresAt * 1000,
      durationS: prop.durationS,
      reason: prop.reason,
      txHash: res.hash,
    };
  }

  // ---- ENS names, step by step ----------------------------------------------------------------------

  /** Run provisioning steps for agents whose names aren't finished, until `budgetMs` is used. */
  async provision(budgetMs: number): Promise<void> {
    const until = now() + budgetMs;
    for (const r0 of this.rows().filter((r) => r.step !== 'done' && r.status !== 'pruned')) {
      let r = r0;
      if (r.retry_at > now()) continue;
      while (r.step !== 'done' && now() < until) {
        const step = r.step as ProvisionStep;
        try {
          const res = await provisionStep(this.env, step, provisionState(r));
          const next = PROVISION_STEPS[PROVISION_STEPS.indexOf(step) + 1] ?? 'done';
          const txs = [...(JSON.parse(r.txs) as string[]), ...res.txs.map((h) => `${step}:${h}`)];
          this.sql.exec(
            'UPDATE agents SET step = ?, resolver = COALESCE(?, resolver), agent_id = COALESCE(?, agent_id), txs = ?, attempts = 0, error = NULL, report = COALESCE(?, report) WHERE label = ?',
            next,
            res.resolver ?? null,
            res.agentId ?? null,
            JSON.stringify(txs),
            res.report ? JSON.stringify(res.report) : null,
            r.label,
          );
          if (step === 'erc8004' && res.agentId && res.txs.length) await this.act(r.label, 'erc8004', `Registered in the ERC-8004 agent registry on Sepolia as agent #${res.agentId}; its ENS name will link to that entry (ENSIP-25).`);
          if (step === 'register' && res.txs.length) await this.act(HOUSE_LABEL, 'name', `Registered ${fullName(r.label)} on a ${r.label === HOUSE_LABEL ? 'one-year' : 'one-day'} lease, with its own resolver.`);
          if (res.report) await this.reportVerify(r.label, res.report);
          r = this.row(r.label)!;
        } catch (err) {
          const attempts = r.attempts + 1;
          this.sql.exec('UPDATE agents SET attempts = ?, retry_at = ?, error = ? WHERE label = ?', attempts, now() + Math.min(300_000, 15_000 * attempts), `${step}: ${revertReason(err)}`.slice(0, 500), r.label);
          await this.fail(r.label, `name step ${step}`, err);
          break;
        }
      }
      if (now() >= until) break;
    }
  }

  private async reportVerify(label: string, rep: VerifyReport): Promise<void> {
    const bad = [...rep.records.filter((x) => !x.ok).map((x) => x.key), ...rep.roles.filter((x) => x.allowed !== x.expected).map((x) => `${x.who} ${x.allowed ? 'can' : "can't"} write ${x.key}`)];
    const r = this.row(label);
    const wasSpawning = r?.spawned === 1;
    await this.act(
      HOUSE_LABEL,
      'verify',
      rep.ok
        ? `${rep.name} resolves with all ${rep.records.length} records, read back through the Universal Resolver; its key can edit its context and endpoints but not odds-record${wasSpawning ? '; it starts trading now' : ''}.`
        : `${rep.name} read back with problems: ${bad.join(', ') || (rep.registry.live ? 'consent' : 'name not live')}.`,
    );
  }

  /** Re-read one agent's records and roles now (admin). */
  async verify(label: string): Promise<VerifyReport | null> {
    const r = this.row(label);
    if (!r) return null;
    const rep = await verifyAgent(this.env, provisionState(r));
    this.sql.exec('UPDATE agents SET report = ? WHERE label = ?', JSON.stringify(rep), label);
    return rep;
  }

  // ---- the fleet review: renew, spawn, prune, copy -----------------------------------------------------

  /** Ask for one review step on the next tick (the demo's button). */
  async forceReview(): Promise<{ queued: true; step: number }> {
    const step = Number(this.meta('forced') ?? 0);
    this.setMeta('force', '1');
    await this.start();
    return { queued: true, step };
  }

  private async members(): Promise<Array<MemberView & { registry: RegistryState | null; row: AgentRow }>> {
    const rows = this.rows();
    const pc = publicClient(this.env);
    const recs = await pc.multicall({
      contracts: rows.map((r) => ({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'records', args: [this.address(r)] }) as const),
      allowFailure: true,
    });
    const regs = await Promise.all(rows.map((r) => (r.status === 'pruned' && r.pruned_at ? Promise.resolve(null) : registryState(this.env, r.label).catch(() => null))));
    return rows.map((r, i) => {
      const rec = recs[i]?.result as readonly [number, number, number, number, bigint] | undefined;
      const reg = regs[i] ?? null;
      const settled = rec ? { won: Number(rec[1]), lost: Number(rec[2]), net: BigInt(rec[4]) } : { won: 0, lost: 0, net: 0n };
      const expired = r.label !== HOUSE_LABEL && r.step === 'done' && reg !== null && !reg.live;
      return {
        label: r.label,
        settings: parseSettings(r.settings)!,
        status: r.status === 'pruned' || expired ? 'pruned' : r.step !== 'done' && r.spawned === 1 ? 'spawning' : 'active',
        isHouse: r.label === HOUSE_LABEL,
        ...settled,
        spawnedAt: r.spawned_at,
        activity: this.sql
          .exec<{ n: number }>("SELECT COUNT(*) AS n FROM actions WHERE label = ? AND at > ? AND action IN ('post', 'replace', 'take', 'side-bet', 'quote')", r.label, now() - 3_600_000)
          .one().n,
        registry: reg,
        row: r,
      };
    });
  }

  private async review(board: BoardResponse | null): Promise<void> {
    const forced = this.meta('force') === '1';
    const last = Number(this.meta('reviewed') ?? 0);
    if (!forced && now() - last < REVIEW_EVERY_MS) return;
    this.setMeta('reviewed', String(now()));
    const members = await this.members();

    // Renew healthy specialists' short leases (only the network can: ROLE_RENEW is root-only).
    for (const m of members) {
      if (m.isHouse || m.status !== 'active' || !m.registry?.live || m.row.step !== 'done') continue;
      if (m.registry.expiry - now() / 1000 > RENEW_WHEN_LEFT_S || belowBar(m)) continue;
      try {
        const hash = await renewLease(this.env, m.label);
        await this.act(HOUSE_LABEL, 'renew', `Renewed ${fullName(m.label)} for another day: net ${formatUsd(m.net)} over ${m.won + m.lost} settled bets, above the keep line (tx ${hash.slice(0, 10)}…).`);
      } catch (err) {
        await this.fail(HOUSE_LABEL, `renew ${m.label}`, err);
      }
    }

    // Demand per family: takes in the last 30 minutes.
    const takes = (board?.bets ?? []).map((b) => ({
      family: familyOf(b.offer.params.template, b.offer.params.template === 'head-to-head' ? [b.offer.params.a, b.offer.params.b] : [b.offer.params.feed]),
      at: b.startAt - START_DELAY_S * 1000,
    }));
    const demand = demandByFamily(takes, now());
    const step = Number(this.meta('forced') ?? 0);
    const plan = planReview(members, demand, now(), forced ? { step } : false);
    if (forced) {
      this.setMeta('force', '0');
      this.setMeta('forced', String(nextForcedStep(plan, step)));
    }
    if (!plan) {
      if (forced) await this.act(HOUSE_LABEL, 'review', 'Reviewed the fleet: nothing to spawn, prune or copy right now.');
      return;
    }
    try {
      await this.execute(plan, members);
    } catch (err) {
      await this.fail(HOUSE_LABEL, `fleet ${plan.kind}`, err);
    }
  }

  private async execute(plan: Plan, members: Array<MemberView & { row: AgentRow }>): Promise<void> {
    if (plan.kind === 'prune') return this.prune(plan.label, plan.reason, members.find((m) => m.label === plan.label)!);
    const taken = new Set(this.rows().map((r) => r.label));
    let label = nextLabel(stemFor(plan), taken);
    while (await labelTakenOnChain(this.env, label).catch(() => false)) {
      taken.add(label);
      label = nextLabel(stemFor(plan), taken);
    }
    const idx = Math.max(4, ...this.rows().map((r) => r.idx)) + 1;
    const parent = plan.kind === 'spawn' ? plan.parent : plan.from;
    const settings: AgentSettings = plan.settings;
    const topic = FAMILY_TOPIC[settings.family];
    this.sql.exec(
      `INSERT INTO agents (label, idx, settings, parent, topic, status, step, spawned, reason, spawned_at) VALUES (?, ?, ?, ?, ?, 'active', ?, 1, ?, ?)`,
      label,
      idx,
      formatSettings(settings),
      parent,
      topic,
      PROVISION_STEPS[0],
      plan.reason,
      now(),
    );
    this.fleetCache = null;
    await this.emit('agent.spawned', { agent: fullName(label), parent: fullName(parent), topic, settings: formatSettings(settings), reason: plan.reason });
    await this.act(HOUSE_LABEL, plan.kind === 'spawn' ? 'spawn' : 'copy', `Spawned ${fullName(label)} (${formatSettings(settings)}): ${plan.reason}`);
  }

  private async prune(label: string, reason: string, m: MemberView): Promise<void> {
    const r = this.row(label)!;
    const house = derivedAccount(this.env, 0).address;
    // Stop it: cancel its open offers.
    for (const o of this.ownOffers(label)) {
      try {
        await sendAs(this.env, r.idx, [{ to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'cancelOffer', args: [BigInt(o.offer_id)] }), label: 'cancel' }]);
      } catch {
        /* already taken or closed */
      }
      this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', o.offer_id);
    }
    this.sql.exec("UPDATE agents SET status = 'pruned', pruned_at = ?, reason = ? WHERE label = ?", now(), reason, label);
    this.fleetCache = null;
    // Sweep its USDC back to the house.
    let swept = 0n;
    try {
      const bal = await publicClient(this.env).readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [this.address(r)] });
      if (bal > 0n) {
        await sendAs(this.env, r.idx, [{ to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [house, bal] }), label: 'sweep' }]);
        swept = bal;
      }
    } catch (err) {
      await this.fail(HOUSE_LABEL, `sweep ${label}`, err);
    }
    // Its lease is not renewed; unregister it now so the registry shows it gone at once.
    let unreg = '';
    try {
      unreg = await unregisterName(this.env, label);
    } catch (err) {
      await this.fail(HOUSE_LABEL, `unregister ${label}`, err);
    }
    await this.emit('agent.pruned', { agent: fullName(label), reason });
    await this.act(
      HOUSE_LABEL,
      'prune',
      `Pruned ${fullName(label)}: ${reason} Swept ${formatUsd(swept)} back to ${HOUSE_NAME}${unreg ? `; name unregistered (tx ${unreg.slice(0, 10)}…)` : ''}. Record kept: ${m.won} won, ${m.lost} lost.`,
    );
  }

  // ---- reads for the API -------------------------------------------------------------------------------

  /** GET /api/fleet (DATA=live): the same shape as fixtures, with status checked against the registry. */
  async fleet(): Promise<FleetResponse> {
    if (this.fleetCache && now() - this.fleetCache.at < 8_000) return this.fleetCache.body;
    await this.start();
    const members = await this.members();
    const pc = publicClient(this.env);
    const bals = await pc.multicall({
      contracts: members.map((m) => ({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [this.address(m.row)] }) as const),
      allowFailure: true,
    });
    const latestSeq = await this.env.EVENT_LOG.getByName(eventLogName(this.env)).latestSeq();
    const byLabel = new Map(members.map((m) => [m.label, m]));
    const tile = (m: (typeof members)[number], i: number): FleetAgent => {
      const status: FleetStatus = m.status === 'pruned' ? 'pruned' : m.status === 'spawning' ? 'spawning' : belowBar(m) ? 'probation' : 'active';
      return {
        name: fullName(m.label),
        parent: m.row.parent ? fullName(m.row.parent) : null,
        topic: m.row.topic,
        settings: m.row.settings,
        status,
        record: { bets: m.won + m.lost, won: m.won, lost: m.lost, net: toUnitsString(m.net) },
        bankroll: toUnitsString((bals[i]?.result as bigint | undefined) ?? 0n),
        openQuotes: this.ownOffers(m.label).length,
        ...(m.row.label !== HOUSE_LABEL ? { spawnedAt: m.row.spawned_at } : {}),
        ...(m.row.pruned_at ? { prunedAt: m.row.pruned_at } : {}),
        ...(m.row.reason ? { reason: m.row.reason } : status === 'pruned' && m.registry ? { reason: `Name lapsed: the registry shows it ${m.registry.expiry * 1000 < now() ? 'expired' : 'unowned'}.` } : {}),
      };
    };
    const tiles = members.map(tile);
    // Parent before child, depth first.
    const order: string[] = [];
    const visit = (label: string) => {
      order.push(label);
      for (const m of members) if (m.row.parent === label && !order.includes(m.label)) visit(m.label);
    };
    visit(HOUSE_LABEL);
    for (const m of members) if (!order.includes(m.label)) order.push(m.label);
    const body: FleetResponse = {
      now: now(),
      latestSeq,
      agents: order.map((l) => tiles[members.indexOf(byLabel.get(l)!)]!),
      bar: `Keep line: at least ${BAR_BETS} settled bets and a net above ${formatUsd(BAR_NET)}.`,
      rule: 'A specialist is spawned when a template family has enough demand. One whose record falls below the bar is pruned: its offers are cancelled, its funds go back to the house and its name is unregistered rather than renewed. The best one is copied with one setting changed.',
    };
    this.fleetCache = { at: now(), body };
    return body;
  }

  /** The ERC-8004 registration file for /agents/<label>/registration.json. */
  registration(label: string): Record<string, unknown> | null {
    const r = this.row(label);
    if (!r) return null;
    const s = provisionState(r);
    return registrationFile({
      label,
      name: fullName(label),
      context: agentContext({ label, settings: s.settings, topic: s.topic, parent: s.parent }),
      ...(r.agent_id ? { registration: { chainId: 11155111, registry: IDENTITY_REGISTRY, agentId: BigInt(r.agent_id) } } : {}),
    });
  }

  /** Provisioning progress and verification reports, per agent (admin). */
  names(): Array<{ label: string; step: string; status: string; error: string | null; agentId: string | null; resolver: string | null; txs: string[]; report: VerifyReport | null }> {
    return this.rows().map((r) => ({
      label: r.label,
      step: r.step,
      status: r.status,
      error: r.error,
      agentId: r.agent_id,
      resolver: r.resolver,
      txs: JSON.parse(r.txs) as string[],
      report: r.report ? (JSON.parse(r.report) as VerifyReport) : null,
    }));
  }

  async status(): Promise<AgentStatus[]> {
    if (this.env.DATA !== 'live') return [];
    const rows = this.rows().filter((r) => r.status !== 'pruned');
    const pc = publicClient(this.env);
    const [eth, usdc] = await Promise.all([
      Promise.all(rows.map((r) => pc.getBalance({ address: this.address(r) }).catch(() => 0n))),
      pc.multicall({ contracts: rows.map((r) => ({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [this.address(r)] }) as const), allowFailure: true }),
    ]);
    return rows.map((r, i) => {
      const last = this.sql.exec<{ at: number; action: string; reason: string }>('SELECT at, action, reason FROM actions WHERE label = ? ORDER BY at DESC LIMIT 1', r.label).toArray()[0];
      return {
        name: fullName(r.label),
        address: this.address(r),
        ethBalance: formatEther(eth[i]!),
        usdcBalance: formatUsd((usdc[i]?.result as bigint | undefined) ?? 0n),
        openOffers: this.ownOffers(r.label).length,
        ...(last ? { lastAction: last } : {}),
      };
    });
  }

  /** Recent actions, newest first (admin and the PR log). */
  actions(limit = 50): Array<{ at: number; label: string; action: string; reason: string }> {
    return this.sql.exec<{ at: number; label: string; action: string; reason: string }>('SELECT * FROM actions ORDER BY at DESC LIMIT ?', limit).toArray();
  }
}
