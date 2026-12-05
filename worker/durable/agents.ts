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
import { SEPOLIA, bookFor, stateName } from '../../core/chain';
import { formatUsd, toUnitsString } from '../../core/money';
import type { EventPayloads } from '../../core/events';
import type { Hex, OfferParams } from '../../core/types';
import { IDENTITY_REGISTRY, PROVISION_STEPS, identityAbi, provisionStep, registryState, renewLease, resolverAbi, unregisterName, verifyAgent, type ProvisionState, type ProvisionStep, type RegistryState, type VerifyReport } from '../agents/ens';
import { BAR_BETS, BAR_NET, belowBar, demandByFamily, nextForcedStep, planReview, stemFor, type MemberView, type Plan } from '../agents/fleet';
import { PriceHistory } from '../agents/history';
import { formatSettings, parseSettings, registrationFile, registrationUrl, type AgentSettings, type Family } from '../agents/records';
import { agentMcpUrl } from '../../core/network';
import { CORE_AGENTS, FAMILY_TOPIC, HOUSE_LABEL, HOUSE_NAME, RENAMED, agentContext, familyOf, fullName } from '../agents/roster';
import { checkChildLeaf, nextGeneration } from '../names/agent-label';
import { depthOf, leafOf, parentLabelOf } from '../names/tree';
import { decideSide, decideTake, marketsOpen, OFFER_EXPIRY_S, priceOffer, proposeOffer, shouldReplace, START_DELAY_S, type OwnOffer, type Proposal } from '../agents/strategy';
import { labelTakenOnChain } from '../names/issue';
import { publicClient, relayerAccount } from '../live/clients';
import { encodeOfferParams } from '../live/params';
import { approvalCalls, revertReason, sendCalls, type Call } from '../live/tx';
import { revokeRelayerRoles } from '../names/issue';
import { agentWallet, agentWalletLabel, allowChild, sendFrom } from '../wallets';
import { payoutForAgent, preferenceCall, winnerOf } from '../agents/payout';
import { eventLogName } from './event-log';
import { checkOfferParams } from '../live/params';
import { dnsEncode } from '../../core/chain';
import { describeClaim } from '../../core/describe';
import type { Callout, LineageNode, NameState } from '../../core/grid';
import { oddsRecords } from '../names/odds-records';
import type { ProfileRecord } from '../../core/types';
import { fairYes, fallbackSigma } from '../agents/pricing';
import { mindsOn, type BodySnapshot, type FairQuote, type PostInput, type PriceRow } from '../mind/body';

export const AGENTS_NAME = stateName('agents');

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

/** D63: the one fresh name that proves the relayer can give up its record rights before the rest follow. */
export const HANDOVER_PROOF = 'closing.agent';

function provisionState(r: AgentRow, thesis?: string | null, handoverAll = false): ProvisionState {
  return {
    handover: handoverAll || r.label === HANDOVER_PROOF,
    ...(thesis ? { thesis } : {}),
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

/** AGENTS_ENABLED=false (a local Worker against Sepolia) leaves the fleet, minds and wallets to the deployed one. */
export const agentsOff = (env: Env): boolean => (env as unknown as { AGENTS_ENABLED?: string }).AGENTS_ENABLED === 'false';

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
      this.sql.exec(`CREATE TABLE IF NOT EXISTS callouts (
        offer_id TEXT PRIMARY KEY, from_name TEXT NOT NULL, to_name TEXT NOT NULL, text TEXT NOT NULL, exclusive_until INTEGER NOT NULL,
        title TEXT, status TEXT NOT NULL, decline_reason TEXT, at INTEGER NOT NULL)`);
      const t = now();
      this.renameFleet(t);
      for (const a of CORE_AGENTS) {
        if (this.row(a.label)) continue;
        // Keep the roster's order when its index is free, else take the next one.
        const taken = this.sql.exec('SELECT 1 FROM agents WHERE idx = ?', a.index).toArray().length > 0;
        const idx = taken ? Math.max(0, ...this.rows().map((r) => r.idx)) + 1 : a.index;
        this.sql.exec(
          `INSERT INTO agents (label, idx, settings, parent, topic, status, step, spawned, spawned_at) VALUES (?, ?, ?, ?, ?, 'active', ?, 0, ?)`,
          a.label,
          idx,
          formatSettings(a.settings),
          a.parent,
          a.topic,
          PROVISION_STEPS[0],
          t,
        );
      }
    });
  }

  /**
   * D62, once: the flat fleet (house, pairs, touch, moonshot) becomes the nested one under agent.oddsdesk.eth,
   * keeping each row's wallet, ERC-8004 id, offers and history. Each renamed row starts its name steps again from
   * a fresh resolver (the hook link then follows the wallet to its new name). The old flat names and their minds
   * are retired by retireFlat() once the new names are done; jitter (an invented name) is retired outright.
   */
  private renameFleet(t: number): void {
    if (this.meta('renamed:d62') !== null) return;
    if (!this.row('house')) {
      this.setMeta('renamed:d62', String(t));
      return;
    }
    const topics = new Map(CORE_AGENTS.map((a) => [a.label, a.topic]));
    for (const [from, to] of Object.entries(RENAMED)) {
      if (!this.row(from) || this.row(to)) continue;
      const parent = to === HOUSE_LABEL ? null : HOUSE_LABEL;
      this.sql.exec(
        `UPDATE agents SET label = ?, parent = ?, topic = ?, status = 'active', pruned_at = NULL, step = ?, resolver = NULL,
           attempts = 0, retry_at = 0, error = NULL, report = NULL WHERE label = ?`,
        to,
        parent,
        topics.get(to) ?? 'every template',
        PROVISION_STEPS[0],
        from,
      );
      for (const table of ['own_offers', 'side_bets', 'payouts', 'actions']) this.sql.exec(`UPDATE ${table} SET label = ? WHERE label = ?`, to, from);
      this.sql.exec('UPDATE agents SET parent = ? WHERE parent = ?', to, from);
    }
    const flat = this.rows().filter((r) => !r.label.includes('.') && r.label !== HOUSE_LABEL);
    for (const r of flat) {
      if (r.status !== 'pruned') this.sql.exec("UPDATE agents SET status = 'pruned', pruned_at = ?, reason = ? WHERE label = ?", t, 'Retired in the move to nested names (D62): an invented name, not an asset and a plain word.', r.label);
    }
    // Old flat names still registered: unregistered (and their minds retired) once the nested fleet is up.
    this.setMeta('flat:pending', JSON.stringify([...Object.keys(RENAMED), ...flat.map((r) => r.label)]));
    this.setMeta('renamed:d62', String(t));
  }

  /**
   * D62: after every starting agent has its nested name, sweep and unregister the old flat names, retire their
   * minds and stop renewing them. Runs from the tick; each name is crossed off when done.
   */
  private async retireFlat(): Promise<void> {
    const pending = JSON.parse(this.meta('flat:pending') ?? '[]') as string[];
    if (pending.length === 0) return;
    // The old minds stop at once (their wallets now belong to the renamed agents' new minds); names go later.
    if (this.meta('flat:minds') === null) {
      for (const old of pending) await this.env.MINDS.getByName(fullName(old)).retire(RENAMED[old] ? `renamed ${fullName(RENAMED[old])} (D62)` : 'retired in the move to nested names (D62)').catch(() => undefined);
      this.setMeta('flat:minds', String(now()));
    }
    if (CORE_AGENTS.some((a) => this.row(a.label)?.step !== 'done')) return;
    await this.loadWallets();
    const desk = this.address({ label: HOUSE_LABEL });
    for (const old of pending) {
      try {
        // Its open offers (jitter's) are cancelled and its USDC goes to the desk agent; renamed agents keep theirs.
        if (!RENAMED[old]) {
          for (const o of this.ownOffers(old)) {
            await this.send({ label: old }, [{ to: bookFor(o.offer_id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'cancelOffer', args: [BigInt(o.offer_id)] }), label: 'cancel' }]).catch(() => undefined);
            this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', o.offer_id);
          }
          const w = await agentWallet(this.env, old);
          const bal = await publicClient(this.env).readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [w.address] });
          if (bal > 0n) await this.send({ label: old }, [{ to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [desk, bal] }), label: 'sweep' }]);
        }
        const reg = await registryState(this.env, old);
        let tx = '';
        if (!same(reg.owner, ZERO)) tx = await unregisterName(this.env, old);
        await this.act(HOUSE_LABEL, 'prune', RENAMED[old] ? `Unregistered the old flat name ${fullName(old)}: this agent is now ${fullName(RENAMED[old])}, with its record carried over${tx ? ` (tx ${tx.slice(0, 10)}…)` : ''}.` : `Retired ${fullName(old)} (an invented name) and unregistered it${tx ? ` (tx ${tx.slice(0, 10)}…)` : ''}; its USDC went to ${HOUSE_NAME}.`);
        const left = (JSON.parse(this.meta('flat:pending') ?? '[]') as string[]).filter((x) => x !== old);
        this.setMeta('flat:pending', JSON.stringify(left));
      } catch (err) {
        await this.fail(HOUSE_LABEL, `retire ${old}`, err);
      }
    }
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
  /** Agents' wallet addresses (Privy server wallets, D50), loaded by loadWallets() before use. */
  private addrs = new Map<string, Hex>();
  private address(r: { label: string }): Hex {
    const a = this.addrs.get(r.label);
    if (!a) throw new Error(`no wallet loaded for ${r.label}`);
    return a;
  }
  /** Make sure every agent row (or just `rows`) has its wallet; addresses are cached after the first call. */
  private async loadWallets(rows: Array<{ label: string; resolver?: string | null; parent?: string | null }> = this.rows()): Promise<void> {
    if (this.env.DATA !== 'live') return;
    for (const r of rows) {
      if (this.addrs.has(r.label)) continue;
      const w = await agentWallet(this.env, r.label, (r.resolver as Hex | null | undefined) ?? null, r.parent ?? null);
      this.addrs.set(r.label, w.address);
    }
  }
  /** Send from an agent's wallet, sponsored (one batch for several calls). */
  private send(r: { label: string }, calls: Call[]) {
    return sendFrom(this.env, agentWalletLabel(r.label), calls);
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
    if (this.env.DATA !== 'live' || agentsOff(this.env)) return { armed: false };
    const at = await this.ctx.storage.getAlarm();
    if (at === null) await this.ctx.storage.setAlarm(now() + 1_000);
    return { armed: true };
  }

  async stop(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    if (this.env.DATA !== 'live' || agentsOff(this.env)) return;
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
      await this.loadWallets();
      const board = await this.board();
      await Promise.all([this.trade(board), this.provision(PROVISION_BUDGET_MS)]);
      await this.retireFlat();
      await this.review(board);
      if (mindsOn(this.env)) await this.wakeMinds();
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
    // With minds on, every take and side bet is the agent's own decision (worker/mind); none are planned here.
    if (board && !mindsOn(this.env)) {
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
      contracts: open.map((o) => ({ address: bookFor(o.offer_id), abi: oddsBookAbi, functionName: 'getOffer', args: [BigInt(o.offer_id)] }) as const),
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
    const sent = await this.send(r, calls);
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
        await this.send(r, [{ to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'claim' }), label: 'claim' }]);
        await this.act(r.label, 'claim', `Claimed ${formatUsd(claimable)} of winnings the contract held for it.`);
      } catch (err) {
        await this.fail(r.label, 'claim', err);
      }
    }

    // 2. Quotes asked for over MCP that expired untaken: take the stake back.
    for (const o of this.ownOffers(r.label).filter((o) => o.slot < 0 && o.expires_at * 1000 < t)) {
      try {
        await this.send(r, [{ to: bookFor(o.offer_id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'cancelOffer', args: [BigInt(o.offer_id)] }), label: 'cancel' }]);
        this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', o.offer_id);
        await this.act(r.label, 'cancel', `Took back the stake on its expired quote o-${o.offer_id}; nobody took it.`);
      } catch (err) {
        this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', o.offer_id);
        await this.fail(r.label, `cancel o-${o.offer_id}`, err);
      }
    }

    // 3. Keep SLOTS offers open, replacing them as they near expiry or the price moves (scripted mode only;
    //    with minds on, each agent posts what it decides to, through mindPost).
    const rotation = Math.floor(t / (10 * 60_000));
    const own = this.ownOffers(r.label).filter((o) => o.slot >= 0 && o.slot < SLOTS);
    let posted = 0;
    for (let slot = 0; slot < (mindsOn(this.env) ? 0 : SLOTS) && posted < 2; slot++) {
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
            // An offer on the legacy book (D53) is cancelled there and posted fresh on OddsBook v2.
            ...(bookFor(cur.offer_id) === SEPOLIA.oddsBook
              ? [{ to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'replaceOffer', args: [BigInt(cur.offer_id), this.offerInput(prop, expiresAt)] }), label: 'replace' } as Call]
              : [
                  { to: bookFor(cur.offer_id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'cancelOffer', args: [BigInt(cur.offer_id)] }), label: 'cancel' } as Call,
                  { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [this.offerInput(prop, expiresAt)] }), label: 'post' } as Call,
                ]),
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
        await this.send(r, [
          ...(await this.approvals(r, take.amount)),
          { to: bookFor(id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'take', args: [id, take.amount] }), label: 'take' },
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
        await this.send(r, [
          ...(await this.approvals(r, side.amount)),
          { to: bookFor(id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'sideBet', args: [id, side.onYes, side.amount] }), label: 'sideBet' },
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
          await this.send(r, [{ to: bookFor(sb.bet_id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'claimSide', args: [BigInt(sb.bet_id)] }), label: 'claimSide' }]);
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
      await this.loadWallets([r]);
      const res = await payoutForAgent(this.env, agentWalletLabel(r.label), fullName(r.label), this.address(r), betId);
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
   * Admin: set an agent's payment-preference (its own wallet writes it on its own resolver).
   */
  async setPreference(label: string, token: 'USDC' | 'ETH'): Promise<{ txHash: Hex } | null> {
    if (!this.row(label)) return null;
    const reg = await registryState(this.env, label);
    if (!reg.live || /^0x0{40}$/i.test(reg.resolver)) return null;
    await agentWallet(this.env, label, reg.resolver);
    const [sent] = await this.send({ label }, [preferenceCall(reg.resolver, fullName(label), token)]);
    await this.act(label, 'preference', `Set its ENS payment-preference to ${token} on Sepolia; winnings it gets from now on are paid in ${token}.`);
    return { txHash: sent!.hash };
  }

  /** Admin: run the payout step now for one bet the agent won. */
  async payoutNow(label: string, betId: string) {
    const r = this.row(label);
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
    await this.loadWallets();
    if (this.env.DATA !== 'live') return null;
    const fam = familyOf(params.template, params.template === 'head-to-head' ? [params.a, params.b] : [params.feed]);
    const traders = this.traders();
    const r = traders.find((x) => parseSettings(x.settings)?.family === fam) ?? traders.find((x) => x.label === HOUSE_LABEL);
    if (!r) return null;
    return this.quoteWith(r, params, durationS, 'Asked for over MCP');
  }

  /**
   * One named agent quotes this question now (its own MCP server's quote_me, /mcp/<name>): the same pricing as
   * quote(), from that agent's own row and wallet, whatever its family. Null when it can't quote it now.
   */
  async quoteFrom(label: string, params: OfferParams, durationS = 30 * 60): Promise<QuoteResult | null> {
    if (this.env.DATA !== 'live') return null;
    const r = this.traders().find((x) => x.label === label);
    if (!r) return null;
    await this.loadWallets([r]);
    return this.quoteWith(r, params, durationS, `Asked ${fullName(label)} directly over its own MCP server`);
  }

  private async quoteWith(r: AgentRow, params: OfferParams, durationS: number, why: string): Promise<QuoteResult | null> {
    const t = now();
    if (this.history.latest('ETH/USD') === null || t - (this.history.latest('ETH/USD')?.t ?? 0) > 60_000) await this.history.poll().catch(() => 0);
    const view = this.history.view(t);
    const s = parseSettings(r.settings)!;
    const balance = await publicClient(this.env).readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [this.address(r)] });
    const dur = Math.max(2 * 60, Math.min(24 * 3600, Math.round(durationS)));
    if (!marketsOpen(params, t, t + (QUOTE_EXPIRY_S + START_DELAY_S + dur + 600) * 1000)) return null;
    const prop = priceOffer(s, { params, durationS: dur, why }, r.idx, view, this.budget(balance), this.feeBps, 'Quoted');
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
          const res = await provisionStep(this.env, step, provisionState(r, this.mindSeed(r.label)?.thesis, this.meta('handover') === 'all'));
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

  /**
   * Admin (D50 wallet migration): the agent's wallet address for the migration script, and its
   * name steps rewound to `link` so the Worker re-links the hook, rewrites addr and the ENSIP-28
   * consent, regrants record roles and rewrites the agent's own records for its new wallet.
   */
  async rewallet(label: string): Promise<{ label: string; address: Hex; resolver: string | null; status: string } | null> {
    const r = this.row(label);
    if (!r) return null;
    this.addrs.delete(label);
    await this.loadWallets([r]);
    if (r.status !== 'pruned' && (r.step === 'done' || PROVISION_STEPS.indexOf(r.step as ProvisionStep) > PROVISION_STEPS.indexOf('link'))) {
      this.sql.exec("UPDATE agents SET step = 'link', attempts = 0, retry_at = 0, error = NULL WHERE label = ?", label);
    }
    return { label, address: this.address(r), resolver: r.resolver, status: r.status };
  }

  /**
   * Admin, D63: after the proof name, every agent's resolver is handed over. Sets the rule for new names and
   * revokes the relayer's roles on every finished, active agent now (each one idempotent).
   */
  async handoverAll(): Promise<Array<{ label: string; txs: string[]; error?: string }>> {
    this.setMeta('handover', 'all');
    const out: Array<{ label: string; txs: string[]; error?: string }> = [];
    for (const r of this.rows().filter((x) => x.status !== 'pruned' && x.step === 'done' && x.resolver)) {
      try {
        const txs = await revokeRelayerRoles(this.env, r.resolver as Hex, r.label);
        out.push({ label: r.label, txs });
        if (txs.length) await this.act(HOUSE_LABEL, 'name', `The network's relayer gave up its record rights on ${fullName(r.label)} (tx ${txs[0]!.slice(0, 10)}…): only the settlement hook and the agent's own wallet can write its records now.`);
      } catch (err) {
        out.push({ label: r.label, txs: [], error: revertReason(err) });
      }
    }
    return out;
  }

  /**
   * Admin, after per-agent endpoints: every finished, active agent's OWN wallet rewrites the records it alone may
   * write (agent-context, agent-endpoint[mcp|a2a|web], payment-preference) where they differ from what they should
   * say now (agent-endpoint[mcp] = /mcp/<name>, [a2a] = /a2a/<name>/agent-card.json). The 'agent' provisioning step,
   * re-run: it reads every record through the Universal Resolver first and sends nothing when all match.
   */
  async rewriteEndpoints(): Promise<Array<{ name: string; txs: string[]; error?: string }>> {
    const out: Array<{ name: string; txs: string[]; error?: string }> = [];
    for (const r of this.rows().filter((x) => x.status !== 'pruned' && x.step === 'done' && x.resolver)) {
      try {
        const res = await provisionStep(this.env, 'agent', provisionState(r, this.mindSeed(r.label)?.thesis, this.meta('handover') === 'all'));
        out.push({ name: fullName(r.label), txs: res.txs });
        if (res.txs.length) {
          this.sql.exec('UPDATE agents SET txs = ? WHERE label = ?', JSON.stringify([...(JSON.parse(r.txs) as string[]), ...res.txs.map((h) => `endpoints:${h}`)]), r.label);
          await this.act(r.label, 'name', `Its own wallet rewrote its ENS agent-endpoint records to its own MCP server and A2A card (tx ${res.txs[0]!.slice(0, 10)}…): ${agentMcpUrl(fullName(r.label))}.`);
        }
      } catch (err) {
        out.push({ name: fullName(r.label), txs: [], error: revertReason(err) });
      }
    }
    return out;
  }

  /**
   * Admin: each agent's own wallet (the ERC-8004 entry's owner) repoints its entry with setAgentURI(agentId, uri)
   * to /agents/<stored label>/registration.json when its tokenURI says something else (renamed agents still point
   * at their flat label). Read first; nothing is sent when it already matches.
   */
  async repointAgentURIs(): Promise<Array<{ name: string; agentId: string; from?: string; to: string; txHash?: string; error?: string }>> {
    const pc = publicClient(this.env);
    const out: Array<{ name: string; agentId: string; from?: string; to: string; txHash?: string; error?: string }> = [];
    for (const r of this.rows().filter((x) => x.status !== 'pruned' && x.agent_id)) {
      const to = registrationUrl(r.label);
      const id = BigInt(r.agent_id!);
      try {
        await this.loadWallets([r]);
        const [uri, owner] = await Promise.all([
          pc.readContract({ address: IDENTITY_REGISTRY, abi: identityAbi, functionName: 'tokenURI', args: [id] }),
          pc.readContract({ address: IDENTITY_REGISTRY, abi: identityAbi, functionName: 'ownerOf', args: [id] }),
        ]);
        if (uri === to) {
          out.push({ name: fullName(r.label), agentId: r.agent_id!, from: uri, to });
          continue;
        }
        if (!same(owner, this.address(r))) throw new Error(`entry #${r.agent_id} is owned by ${owner}, not this agent's wallet ${this.address(r)}`);
        const [sent] = await this.send(r, [{ to: IDENTITY_REGISTRY, data: encodeFunctionData({ abi: identityAbi, functionName: 'setAgentURI', args: [id, to] }), label: `${r.label}:agenturi` }]);
        out.push({ name: fullName(r.label), agentId: r.agent_id!, from: uri, to, txHash: sent!.hash });
        await this.act(r.label, 'erc8004', `Its own wallet repointed ERC-8004 agent #${r.agent_id} to ${to} (setAgentURI, tx ${sent!.hash.slice(0, 10)}…).`);
      } catch (err) {
        out.push({ name: fullName(r.label), agentId: r.agent_id!, to, error: revertReason(err) });
      }
    }
    return out;
  }

  /** One of the desk's agents by stored label (for routing by ENS name): its status and ERC-8004 id. */
  deskAgent(label: string): { label: string; name: string; status: string; ready: boolean; agentId: string | null; parent: string | null } | null {
    const r = this.row(label);
    if (!r) return null;
    return { label: r.label, name: fullName(r.label), status: r.status, ready: r.status === 'active' && (r.spawned === 0 || r.step === 'done'), agentId: r.agent_id, parent: r.parent ? fullName(r.parent) : null };
  }

  /** Admin: the record hook rewrites an agent's odds-record now (EnsRecordHook.sync is public; proves the hook can still write). */
  async syncRecord(label: string): Promise<{ txHash: Hex; written: boolean } | null> {
    const r = this.row(label);
    if (!r) return null;
    await this.loadWallets([r]);
    const [sent] = await sendCalls(this.env, relayerAccount(this.env), [
      { to: SEPOLIA.ensRecordHook, data: encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'sync', args: [this.address(r)] }), label: `${label}:sync` },
    ]);
    const receipt = await publicClient(this.env).getTransactionReceipt({ hash: sent!.hash });
    // RecordUpdated(account, text, written): written is false when the resolver refused the hook's setText.
    const written = receipt.logs.some((l) => {
      if (!same(l.address, SEPOLIA.ensRecordHook)) return false;
      try {
        const ev = decodeEventLog({ abi: ensRecordHookAbi, topics: l.topics as [ViemHex, ...ViemHex[]], data: l.data });
        return ev.eventName === 'RecordUpdated' && ev.args.written === true;
      } catch {
        return false;
      }
    });
    return { txHash: sent!.hash, written };
  }

  /** Re-read one agent's records and roles now (admin). */
  async verify(label: string): Promise<VerifyReport | null> {
    const r = this.row(label);
    if (!r) return null;
    const rep = await verifyAgent(this.env, provisionState(r, this.mindSeed(r.label)?.thesis));
    this.sql.exec('UPDATE agents SET report = ? WHERE label = ?', JSON.stringify(rep), label);
    return rep;
  }

  // ---- the fleet review: renew, spawn, prune, copy -----------------------------------------------------

  /** Renew healthy agents' short leases (only the network can: ROLE_RENEW is root-only). An agent that stops earning lapses. */
  private async renewEarners(members: Array<MemberView & { registry: RegistryState | null; row: AgentRow }>): Promise<void> {
    // Parents before children: a child's lease is capped at its parent's.
    for (const m of [...members].sort((a, b) => depthOf(a.label) - depthOf(b.label))) {
      if (m.isHouse || m.status !== 'active' || !m.registry?.live || m.row.step !== 'done') continue;
      if (m.registry.expiry - now() / 1000 > RENEW_WHEN_LEFT_S || belowBar(m)) continue;
      try {
        const hash = await renewLease(this.env, m.label);
        if (!hash) continue; // capped at its parent's lease, nothing to extend yet
        await this.act(HOUSE_LABEL, 'renew', `Renewed ${fullName(m.label)} for another day: net ${formatUsd(m.net)} over ${m.won + m.lost} settled bets, above the keep line (tx ${hash.slice(0, 10)}…).`);
      } catch (err) {
        await this.fail(HOUSE_LABEL, `renew ${m.label}`, err);
      }
    }
  }

  /** Ask for one review step on the next tick (the demo's button). */
  async forceReview(): Promise<{ queued: true; step: number }> {
    const step = Number(this.meta('forced') ?? 0);
    this.setMeta('force', '1');
    await this.start();
    return { queued: true, step };
  }

  private async members(): Promise<Array<MemberView & { registry: RegistryState | null; row: AgentRow }>> {
    await this.loadWallets();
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
    // With minds on, spawning and retiring are each parent's own decision (spawn_child / retire_child);
    // only lease renewal stays a network rule.
    if (mindsOn(this.env)) {
      if (now() - Number(this.meta('reviewed') ?? 0) < REVIEW_EVERY_MS) return;
      this.setMeta('reviewed', String(now()));
      await this.renewEarners(await this.members());
      return;
    }
    const last = Number(this.meta('reviewed') ?? 0);
    if (!forced && now() - last < REVIEW_EVERY_MS) return;
    this.setMeta('reviewed', String(now()));
    const members = await this.members();
    await this.renewEarners(members);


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
    if (plan.kind === 'prune') {
      await this.prune(plan.label, plan.reason, members.find((m) => m.label === plan.label)!);
      return;
    }
    // A regrown specialist takes the next generation (targets-2), as a sibling of the one it copies.
    const parent = plan.kind === 'spawn' ? plan.parent : (parentLabelOf(plan.from) ?? HOUSE_LABEL);
    const used = new Set(this.rows().map((r) => leafOf(r.label)));
    let label = `${nextGeneration(stemFor(plan), used)}.${parent}`;
    for (let i = 0; i < 10 && (await labelTakenOnChain(this.env, label).catch(() => false)); i++) {
      used.add(leafOf(label));
      label = `${nextGeneration(stemFor(plan), used)}.${parent}`;
    }
    const idx = Math.max(4, ...this.rows().map((r) => r.idx)) + 1;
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

  private async prune(label: string, reason: string, m: MemberView): Promise<{ swept: bigint; unregTx: string }> {
    // Bottom-up: its descendants go first (deepest first), so no name is left under an unregistered parent.
    const below = this.rows()
      .filter((x) => x.status !== 'pruned' && x.label.endsWith(`.${label}`))
      .sort((a, b) => depthOf(b.label) - depthOf(a.label));
    for (const d of below) {
      const dm = (await this.members()).find((x) => x.label === d.label);
      if (dm) await this.prune(d.label, `Its parent ${fullName(label)} was retired.`, dm).catch((err) => this.fail(HOUSE_LABEL, `prune ${d.label}`, err));
    }
    const r = this.row(label)!;
    // Its USDC goes back to its parent (the house for the starting specialists).
    await this.loadWallets();
    const parentRow = r.parent ? this.row(r.parent) : undefined;
    const house = parentRow ? this.address(parentRow) : this.address({ label: HOUSE_LABEL });
    const backTo = parentRow ? fullName(parentRow.label) : HOUSE_NAME;
    // Stop it: cancel its open offers.
    for (const o of this.ownOffers(label)) {
      try {
        await this.send(r, [{ to: bookFor(o.offer_id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'cancelOffer', args: [BigInt(o.offer_id)] }), label: 'cancel' }]);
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
        await this.send(r, [{ to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [house, bal] }), label: 'sweep' }]);
        swept = bal;
      }
    } catch (err) {
      await this.fail(HOUSE_LABEL, `sweep ${label}`, err);
    }
    // Its lease is not renewed; unregister it now so the registry shows it gone at once.
    let unreg = '';
    let leftUntil: number | null = null;
    try {
      unreg = await unregisterName(this.env, label);
    } catch (err) {
      await this.fail(HOUSE_LABEL, `unregister ${label}`, err);
      leftUntil = await registryState(this.env, label).then((reg) => (reg.live ? reg.expiry * 1000 : null)).catch(() => null);
    }
    this.nameStateCache = null;
    const kept = (await oddsRecords(this.env, [fullName(label)]).catch(() => new Map<string, ProfileRecord>())).get(fullName(label)) ?? { won: m.won, lost: m.lost };
    await this.emit('agent.pruned', { agent: fullName(label), reason });
    await this.act(
      HOUSE_LABEL,
      'prune',
      `Pruned ${fullName(label)}: ${reason} Swept ${formatUsd(swept)} back to ${backTo}${unreg ? `; name unregistered (tx ${unreg.slice(0, 10)}…)` : leftUntil ? `; its name is left to expire at ${new Date(leftUntil).toISOString().slice(11, 16)} UTC` : ''}. Record kept on its name: ${kept.won} won, ${kept.lost} lost.`,
    );
    return { swept, unregTx: unreg };
  }

  // ---- bodies for the agents' minds (worker/mind): every action a mind takes is sent from here -------

  private mindSeed(label: string): { thesis: string; changeMyMind: string } | null {
    const raw = this.meta(`seed:${label}`);
    return raw ? (JSON.parse(raw) as { thesis: string; changeMyMind: string }) : null;
  }

  /** Every agent that has (or had) a mind: its name, parent and whether it can act yet. */
  mindRoster(): Array<{ label: string; name: string; parent: string | null; status: string; ready: boolean }> {
    return this.rows().map((r) => ({
      label: r.label,
      name: fullName(r.label),
      parent: r.parent ? fullName(r.parent) : null,
      status: r.status,
      ready: r.status === 'active' && (r.spawned === 0 || r.step === 'done'),
    }));
  }

  /** Arm each ready agent's mind (once), and stop the minds of pruned agents. */
  private async wakeMinds(): Promise<void> {
    for (const r of this.rows()) {
      const ready = r.status === 'active' && (r.spawned === 0 || r.step === 'done');
      const key = `mind:${r.label}`;
      const want = ready ? 'on' : r.status === 'pruned' ? 'off' : null;
      if (want === null || this.meta(key) === want) continue;
      try {
        const mind = this.env.MINDS.getByName(fullName(r.label));
        if (want === 'on') await mind.start({ label: r.label, parent: r.parent ? fullName(r.parent) : null, family: parseSettings(r.settings)!.family, seed: this.mindSeed(r.label) });
        else await mind.retire(r.reason ?? 'pruned');
        this.setMeta(key, want);
      } catch (err) {
        console.error(JSON.stringify({ msg: 'agents: mind start failed', label: r.label, error: String(err) }));
      }
    }
  }

  async mindSnapshot(label: string): Promise<BodySnapshot | null> {
    const r = this.row(label);
    if (!r) return null;
    const pc = publicClient(this.env);
    const addr = this.address(r);
    const kids = this.rows().filter((x) => x.parent === label);
    const [[bal, claim], [rec, ...kidRecs]] = await Promise.all([
      pc.multicall({
        contracts: [
          { address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [addr] } as const,
          { address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claimable', args: [addr] } as const,
        ],
        allowFailure: true,
      }),
      pc.multicall({
        contracts: [addr, ...kids.map((k) => this.address(k))].map((a) => ({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'records', args: [a] }) as const),
        allowFailure: true,
      }),
    ]);
    const recOf = (x: { result?: unknown } | undefined) => {
      const v = x?.result as readonly [number, number, number, number, bigint] | undefined;
      return v ? { won: Number(v[1]), lost: Number(v[2]), net: BigInt(v[4]).toString() } : { won: 0, lost: 0, net: '0' };
    };
    const reg = r.label === HOUSE_LABEL || r.status === 'pruned' ? null : await registryState(this.env, r.label).catch(() => null);
    const s = parseSettings(r.settings)!;
    // Records from each name's ENS odds-record (what everyone else reads), the hook's counters as a fallback.
    const ens = await oddsRecords(this.env, [label, ...kids.map((k) => k.label)].map(fullName)).catch(() => new Map<string, ProfileRecord>());
    const ensRec = (l: string, x: { result?: unknown } | undefined) => {
      const e = ens.get(fullName(l));
      return e ? { won: e.won, lost: e.lost, net: e.net } : recOf(x);
    };
    return {
      label,
      name: fullName(label),
      address: addr,
      parent: r.parent ? fullName(r.parent) : null,
      isHouse: label === HOUSE_LABEL,
      // A name the network stopped renewing has lapsed: that agent is out, whatever its row says.
      status: r.status === 'pruned' || (reg !== null && !reg.live && r.step === 'done') ? 'pruned' : r.spawned === 1 && r.step !== 'done' ? 'spawning' : 'active',
      settings: s,
      children: kids.map((k, i) => ({ name: fullName(k.label), status: k.status === 'pruned' ? 'pruned' : k.step !== 'done' ? 'spawning' : 'active', net: ensRec(k.label, kidRecs[i]).net, thesis: this.mindSeed(k.label)?.thesis ?? k.reason, own: this.mindSeed(k.label) !== null })),
      balance: ((bal?.result as bigint | undefined) ?? 0n).toString(),
      claimable: ((claim?.result as bigint | undefined) ?? 0n).toString(),
      record: ensRec(label, rec),
      leaseEndsAt: reg ? reg.expiry * 1000 : null,
      ownOffers: this.ownOffers(label).map((o) => ({
        offerId: `o-${o.offer_id}`,
        words: describeClaim(JSON.parse(o.params) as OfferParams),
        expiresAt: o.expires_at * 1000,
        durationS: o.duration_s,
      })),
      feeBps: this.feeBps,
      seed: this.mindSeed(label),
    };
  }

  /** Latest prices and pace (recent volatility over the feed's usual), from the shared history. */
  async mindPrices(symbols?: string[]): Promise<PriceRow[]> {
    const t = now();
    if (t - (this.history.latest('ETH/USD')?.t ?? 0) > 60_000) await this.history.poll().catch(() => 0);
    const view = this.history.view(t);
    const want = symbols?.length ? symbols : ['ETH/USD', 'BTC/USD', 'SOL/USD', 'DOGE/USD', 'XRP/USD', 'BNB/USD', 'HYPE/USD', 'XAU/USD', 'EUR/USD', 'TSLA', 'QQQ'];
    const out: PriceRow[] = [];
    for (const sym of want) {
      const l = this.history.latest(sym);
      if (!l) continue;
      out.push({ symbol: sym, price: l.price, ageS: Math.round((t - l.t) / 1000), pace: Math.round((view.sigma(sym) / fallbackSigma(sym)) * 100) / 100 });
    }
    return out;
  }

  /** The pricing model as a tool: fair stakes for a question on a pot. Null when it can't price it now. */
  async mindFair(params: OfferParams, durationS: number, pot: string, startPrices?: Record<string, number>): Promise<FairQuote | null> {
    const t = now();
    if (t - (this.history.latest('ETH/USD')?.t ?? 0) > 60_000) await this.history.poll().catch(() => 0);
    const p = fairYes(params, durationS, this.history.view(t), startPrices);
    if (p === null || !Number.isFinite(p)) return null;
    // Keep the model's extremes inside (0, 1) so a far line still gets a (tiny) fair stake.
    if (p <= 0.0005 || p >= 0.9995) return this.fairQuote(Math.min(0.9995, Math.max(0.0005, p)), pot);
    return this.fairQuote(p, pot);
  }

  private fairQuote(p: number, pot: string): FairQuote {
    const potU = BigInt(pot);
    const fair = BigInt(Math.round(p * Number(potU / 10_000n))) * 10_000n;
    return {
      p,
      pot,
      fairStake: fair.toString(),
      fairTakerStake: (potU - fair).toString(),
      words: `fair on a ${formatUsd(potU)} pot: the claim's side stakes ${formatUsd(fair)}, the other side ${formatUsd(potU - fair)}`,
    };
  }

  private mindRow(label: string): AgentRow {
    const r = this.row(label);
    if (!r || r.status !== 'active' || (r.spawned === 1 && r.step !== 'done')) throw new Error(`${label} cannot act now`);
    return r;
  }

  /** Post an offer (or a callout, with challengeTo) from an agent, at the price its mind chose. */
  async mindPost(label: string, input: PostInput): Promise<{ offerId: string; txHash: Hex }> {
    const r = this.mindRow(label);
    const t = now();
    const params = checkOfferParams(input.params);
    const openS = Math.max(60, Math.min(30 * 60, Math.round(input.openS)));
    const durationS = Math.max(2 * 60, Math.min(24 * 3600, Math.round(input.durationS)));
    if (!marketsOpen(params, t, t + (openS + START_DELAY_S + durationS + 600) * 1000)) throw new Error('a market this question reads is closed before its deadline (prices freeze when markets close)');
    const offererStake = BigInt(input.offererStake);
    const takerStake = BigInt(input.takerStake);
    const { source, params: encoded } = encodeOfferParams(params);
    const expiresAt = Math.floor(t / 1000) + openS;
    const offer = { source, params: encoded, offererStake, takerStake, expiresAt: BigInt(expiresAt), deadline: 0n, duration: BigInt(durationS), challengeTo: input.challengeTo ?? ZERO };
    const res = await this.sendOffer(r, [
      ...(await this.approvals(r, offererStake)),
      { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [offer] }), label: input.challengeTo ? 'callout' : 'post' },
    ]);
    this.sql.exec('INSERT OR REPLACE INTO own_offers (offer_id, label, slot, params, duration_s, expires_at, p, open) VALUES (?, ?, 9, ?, ?, ?, 0, 1)', res.offerId, label, JSON.stringify(params), durationS, expiresAt);
    return { offerId: `o-${res.offerId}`, txHash: res.hash };
  }

  async mindTake(label: string, offerId: string, amount: string): Promise<{ txHash: Hex }> {
    const r = this.mindRow(label);
    const id = BigInt(offerId.replace(/^o-/, ''));
    const a = BigInt(amount);
    const sent = await this.send(r, [
      ...(await this.approvals(r, a)),
      { to: bookFor(id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'take', args: [id, a] }), label: 'take' },
    ]);
    await this.noteApproval(r);
    if (this.sql.exec('SELECT 1 FROM callouts WHERE offer_id = ?', offerId).toArray().length) this.calloutStatus(offerId, 'accepted');
    return { txHash: sent[sent.length - 1]!.hash };
  }

  async mindSide(label: string, betId: string, onYes: boolean, amount: string): Promise<{ txHash: Hex }> {
    const r = this.mindRow(label);
    const id = BigInt(betId.replace(/^b-/, ''));
    const a = BigInt(amount);
    const sent = await this.send(r, [
      ...(await this.approvals(r, a)),
      { to: bookFor(id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'sideBet', args: [id, onYes, a] }), label: 'sideBet' },
    ]);
    await this.noteApproval(r);
    this.sql.exec('INSERT OR IGNORE INTO side_bets (bet_id, label, on_yes, amount) VALUES (?, ?, ?, ?)', Number(id), label, onYes ? 1 : 0, amount);
    return { txHash: sent[sent.length - 1]!.hash };
  }

  async mindCancel(label: string, offerId: string): Promise<{ txHash: Hex }> {
    const r = this.mindRow(label);
    const id = Number(offerId.replace(/^o-/, ''));
    if (this.sql.exec('SELECT 1 FROM own_offers WHERE offer_id = ? AND label = ?', id, label).toArray().length === 0) throw new Error(`${offerId} is not one of your offers`);
    const [sent] = await this.send(r, [{ to: bookFor(id), data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'cancelOffer', args: [BigInt(id)] }), label: 'cancel' }]);
    this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', id);
    return { txHash: sent!.hash };
  }

  /** Spawn a child of `parentLabel` with the thesis its mind wrote, funded from the parent's own USDC. */
  async mindSpawn(parentLabel: string, c: { label: string; thesis: string; changeMyMind: string; focus: Family; bankroll: string; margin: number; maxPot: number }): Promise<{ name: string; txHash: Hex }> {
    const p = this.mindRow(parentLabel);
    // D62: <asset>-<plain word>, nested under the parent's own name; a leaf is never reused (next generation).
    const checked = checkChildLeaf(c.label);
    if ('error' in checked) throw new Error(checked.error);
    const used = new Set(this.rows().map((x) => leafOf(x.label)));
    let label = `${nextGeneration(checked.leaf, used)}.${parentLabel}`;
    for (let i = 0; i < 10 && (await labelTakenOnChain(this.env, label).catch(() => true)); i++) {
      used.add(leafOf(label));
      label = `${nextGeneration(checked.leaf, used)}.${parentLabel}`;
    }
    const live = this.rows().filter((x) => x.parent === parentLabel && x.status !== 'pruned').length;
    if (live >= 3) throw new Error('you already have 3 children alive; retire one first');
    const idx = Math.max(4, ...this.rows().map((x) => x.idx)) + 1;
    const settings: AgentSettings = { family: c.focus, margin: Math.round(c.margin * 1000) / 1000, maxPot: Math.round(c.maxPot) };
    // The child's own Privy server wallet and policy (D50); the parent's policy then lets it pay this child.
    const childAddr = (await agentWallet(this.env, label, null, parentLabel)).address;
    await allowChild(this.env, parentLabel, childAddr);
    this.addrs.set(label, childAddr);
    const bankroll = BigInt(c.bankroll);
    // The parent pays the bankroll first; the provisioning "fund" step then finds it funded.
    const [sent] = await this.send(p, [{ to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [childAddr, bankroll] }), label: 'bankroll' }]);
    this.sql.exec(
      `INSERT INTO agents (label, idx, settings, parent, topic, status, step, spawned, reason, spawned_at) VALUES (?, ?, ?, ?, ?, 'active', ?, 1, ?, ?)`,
      label,
      idx,
      formatSettings(settings),
      parentLabel,
      FAMILY_TOPIC[c.focus],
      PROVISION_STEPS[0],
      c.thesis,
      now(),
    );
    this.setMeta(`seed:${label}`, JSON.stringify({ thesis: c.thesis, changeMyMind: c.changeMyMind }));
    this.fleetCache = null;
    await this.emit('agent.spawned', { agent: fullName(label), parent: fullName(parentLabel), topic: FAMILY_TOPIC[c.focus], settings: formatSettings(settings), reason: c.thesis });
    return { name: fullName(label), txHash: sent!.hash };
  }

  /** A parent retires its child: offers cancelled, USDC back to the parent, name unregistered. */
  async mindRetire(parentLabel: string, childName: string, reason: string): Promise<{ swept: string; unregTx: string }> {
    const label = childName.endsWith(`.${SEPOLIA.ensParent}`) ? childName.slice(0, -`.${SEPOLIA.ensParent}`.length) : childName;
    const r = this.row(label);
    if (!r || r.parent !== parentLabel) throw new Error(`${childName} is not your child`);
    if (r.status === 'pruned') throw new Error(`${childName} is already retired`);
    const m = (await this.members()).find((x) => x.label === label)!;
    const res = await this.prune(label, reason, m);
    return { swept: res.swept.toString(), unregTx: res.unregTx };
  }

  /** An agent rewrites its own agent-context record (its own key holds that setter role). */
  async mindCharter(label: string, text: string): Promise<{ txHash: Hex }> {
    const r = this.mindRow(label);
    const reg = await registryState(this.env, label);
    if (/^0x0{40}$/i.test(reg.resolver)) throw new Error('no resolver');
    const [sent] = await this.send(r, [
      { to: reg.resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dnsEncode(fullName(label)), 'agent-context', text] }), label: 'charter' },
    ]);
    return { txHash: sent!.hash };
  }

  /** Pay for thinking: USDC from the agent to the network's operating account. */
  async mindPay(label: string, amount: string): Promise<{ txHash: Hex }> {
    const r = this.row(label);
    if (!r) throw new Error('unknown agent');
    const [sent] = await this.send(r, [
      { to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [relayerAccount(this.env).address, BigInt(amount)] }), label: 'thinking' },
    ]);
    return { txHash: sent!.hash };
  }

  // ---- callouts (directed offers with a public line), from agents, people and outside agents ----------

  recordCallout(c: Callout): void {
    this.sql.exec(
      'INSERT OR REPLACE INTO callouts (offer_id, from_name, to_name, text, exclusive_until, title, status, decline_reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      c.offerId,
      c.from,
      c.to,
      c.text,
      c.exclusiveUntil,
      c.title ?? null,
      c.status,
      c.declineReason ?? null,
      now(),
    );
  }

  calloutStatus(offerId: string, status: Callout['status'], declineReason?: string): Callout | null {
    this.sql.exec('UPDATE callouts SET status = ?, decline_reason = COALESCE(?, decline_reason) WHERE offer_id = ? AND status = ?', status, declineReason ?? null, offerId, 'open');
    return this.callouts(500).find((c) => c.offerId === offerId) ?? null;
  }

  callouts(limit = 50, name?: string): Callout[] {
    type Row = { offer_id: string; from_name: string; to_name: string; text: string; exclusive_until: number; title: string | null; status: Callout['status']; decline_reason: string | null };
    const rows = name
      ? this.sql.exec<Row>('SELECT * FROM callouts WHERE from_name = ? OR to_name = ? ORDER BY at DESC LIMIT ?', name, name, limit).toArray()
      : this.sql.exec<Row>('SELECT * FROM callouts ORDER BY at DESC LIMIT ?', limit).toArray();
    const t = now();
    return rows.map((x) => ({
      offerId: x.offer_id,
      from: x.from_name,
      to: x.to_name,
      text: x.text,
      exclusiveUntil: x.exclusive_until,
      ...(x.title ? { title: x.title } : {}),
      status: x.status === 'open' && x.exclusive_until < t ? 'expired' : x.status,
      ...(x.decline_reason ? { declineReason: x.decline_reason } : {}),
    }));
  }

  /** Callouts with the time each was sent, newest first (the Grid orders its posts by time). */
  calloutsAt(limit = 50): Array<Callout & { at: number }> {
    const sent = new Map(this.sql.exec<{ offer_id: string; at: number }>('SELECT offer_id, at FROM callouts ORDER BY at DESC LIMIT ?', limit).toArray().map((r) => [r.offer_id, r.at]));
    return this.callouts(limit).map((c) => ({ ...c, at: sent.get(c.offerId) ?? 0 }));
  }

  /** The family tree, parents first; children are named by their parents. */
  async lineage(): Promise<LineageNode[]> {
    const members = await this.members();
    const [ens, names] = await Promise.all([this.ensRecords(members), this.nameStates(members)]);
    return members.map((m) => {
      const n = names.get(m.label);
      return {
        name: fullName(m.label),
        parent: m.row.parent ? fullName(m.row.parent) : null,
        ...(m.row.parent && (this.mindSeed(m.label)?.thesis ?? m.row.reason) ? { thesis: this.mindSeed(m.label)?.thesis ?? m.row.reason! } : {}),
        status: m.status === 'pruned' ? 'pruned' : m.status === 'spawning' ? 'sleeping' : 'alive',
        net: ens.get(m.label)?.net ?? m.net.toString(),
        ...(n ? { nameState: n.state, ...(n.endsAt ? { leaseEndsAt: n.endsAt } : {}) } : {}),
      };
    });
  }

  /**
   * Each member's record from its ENS odds-record (the same text the profile's Records tab shows),
   * falling back to the record hook's counters for the current wallet when ENS can't be read.
   */
  private async ensRecords(members: Array<MemberView & { row: AgentRow }>): Promise<Map<string, ProfileRecord>> {
    const byName = await oddsRecords(this.env, members.map((m) => fullName(m.label))).catch(() => new Map<string, ProfileRecord>());
    const out = new Map<string, ProfileRecord>();
    for (const m of members) {
      out.set(m.label, byName.get(fullName(m.label)) ?? { bets: m.won + m.lost, won: m.won, lost: m.lost, net: toUnitsString(m.net) });
    }
    return out;
  }

  private nameStateCache: { at: number; states: Map<string, { state: NameState; endsAt: number | null }> } | null = null;

  /**
   * Where each agent's name stands on the registry. A pruned agent whose lease has not ended still
   * resolves: it is "left to expire", not unregistered. Pruned rows are read here (members() skips them).
   */
  private async nameStates(members: Array<MemberView & { registry: RegistryState | null; row: AgentRow }>): Promise<Map<string, { state: NameState; endsAt: number | null }>> {
    const t = now();
    const cached = this.nameStateCache && t - this.nameStateCache.at < 60_000 ? this.nameStateCache.states : null;
    const out = new Map<string, { state: NameState; endsAt: number | null }>();
    await Promise.all(
      members.map(async (m) => {
        if (m.isHouse) return;
        const reg = m.registry ?? cached?.get(m.label) ?? (await registryState(this.env, m.label).catch(() => null));
        if (!reg) return;
        if ('state' in reg) {
          // From the cache: a lease that has ended since is lapsed, not "left to expire".
          out.set(m.label, reg.state === 'left to expire' && reg.endsAt !== null && reg.endsAt <= t ? { state: 'lapsed', endsAt: reg.endsAt } : reg);
          return;
        }
        const endsAt = reg.expiry > 0 ? reg.expiry * 1000 : null;
        const state: NameState = reg.live ? (m.row.status === 'pruned' ? 'left to expire' : 'live') : /^0x0{40}$/i.test(reg.resolver) ? 'unregistered' : 'lapsed';
        out.set(m.label, { state, endsAt });
      }),
    );
    // Keep the cache's own age when it served any entry, so it expires 60 s after the registry was read.
    this.nameStateCache = { at: cached ? this.nameStateCache!.at : t, states: out };
    return out;
  }

  // ---- reads for the API -------------------------------------------------------------------------------

  /** GET /api/fleet (DATA=live): the same shape as fixtures, with status checked against the registry. */
  async fleet(): Promise<FleetResponse> {
    await this.loadWallets();
    if (this.fleetCache && now() - this.fleetCache.at < 8_000) return this.fleetCache.body;
    await this.start();
    const members = await this.members();
    const pc = publicClient(this.env);
    const bals = await pc.multicall({
      contracts: members.map((m) => ({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [this.address(m.row)] }) as const),
      allowFailure: true,
    });
    const latestSeq = await this.env.EVENT_LOG.getByName(eventLogName(this.env)).latestSeq();
    const [ens, names] = await Promise.all([this.ensRecords(members), this.nameStates(members)]);
    const byLabel = new Map(members.map((m) => [m.label, m]));
    const tile = (m: (typeof members)[number], i: number): FleetAgent => {
      const status: FleetStatus = m.status === 'pruned' ? 'pruned' : m.status === 'spawning' ? 'spawning' : belowBar(m) ? 'probation' : 'active';
      const n = names.get(m.label);
      const leaseNote = n?.state === 'left to expire' && n.endsAt ? ` Its name is left to expire at ${new Date(n.endsAt).toISOString().slice(11, 16)} UTC.` : '';
      return {
        name: fullName(m.label),
        parent: m.row.parent ? fullName(m.row.parent) : null,
        topic: m.row.topic,
        settings: m.row.settings,
        status,
        record: ens.get(m.label)!,
        bankroll: toUnitsString((bals[i]?.result as bigint | undefined) ?? 0n),
        openQuotes: this.ownOffers(m.label).length,
        ...(m.row.label !== HOUSE_LABEL ? { spawnedAt: m.row.spawned_at } : {}),
        ...(m.row.pruned_at ? { prunedAt: m.row.pruned_at } : {}),
        ...(m.row.reason
          ? { reason: `${m.row.reason}${status === 'pruned' ? leaseNote : ''}` }
          : status === 'pruned' && n
            ? { reason: n.state === 'left to expire' ? leaseNote.trim() : n.state === 'unregistered' ? 'Its name was unregistered.' : 'Its name lapsed: the lease ended and nobody renewed it.' }
            : {}),
        ...(n ? { nameState: n.state, ...(n.endsAt ? { leaseEndsAt: n.endsAt } : {}) } : {}),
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
      rule: 'A specialist is spawned when a template family has enough demand. One whose record falls below the bar is pruned: its offers are cancelled, its funds go back to the house and its name is not renewed (it is unregistered, or left to expire at the end of its lease). The best one is copied with one setting changed.',
    };
    this.fleetCache = { at: now(), body };
    return body;
  }

  /** The ERC-8004 registration file for /agents/<label>/registration.json. */
  registration(raw: string): Record<string, unknown> | null {
    // Accepts the stored label, the full name, or a flat label from before D62 (the agentURI some entries were registered with).
    const bare = raw.endsWith(`.${SEPOLIA.ensParent}`) ? raw.slice(0, -`.${SEPOLIA.ensParent}`.length) : raw;
    const label = RENAMED[bare] ?? bare;
    const r = this.row(label);
    if (!r || r.status === 'pruned') return null;
    const s = provisionState(r, this.mindSeed(r.label)?.thesis);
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
    await this.loadWallets();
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
