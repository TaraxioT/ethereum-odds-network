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
import type { AdminMind, BoardResponse, EvolutionState, FleetAgent, FleetResponse, FleetStatus, ReviewResult } from '../../core/api';
import type { Birth, Fitness, Genome, Mutation, Obituary } from '../../core/genome';
import { ensRecordHookAbi, oddsBookAbi } from '../../core/abi';
import { SEPOLIA, bookFor, stateName } from '../../core/chain';
import { formatUsd, toUnitsString } from '../../core/money';
import type { EventPayloads } from '../../core/events';
import type { Hex, OfferParams } from '../../core/types';
import { IDENTITY_REGISTRY, PROVISION_STEPS, identityAbi, isPermanent, provisionStep, readRecord, registryState, renewLease, resolverAbi, unregisterName, verifyAgent, type ProvisionState, type ProvisionStep, type RegistryState, type VerifyReport } from '../agents/ens';
import { brainError, causeLine, contextStamp, defaultEvolution, fitnessOf, modelValue, mutate, patchEvolution, planEvolution, seedGenome, signedMoney, withModelLine, type EvoMember, type EvolutionSettings } from '../agents/evolution';
import {
  DEPARTMENTS,
  DEPARTMENT_FAMILY,
  DEPARTMENT_TOPIC,
  JOBS,
  checkJob,
  deptLabel,
  formatJob,
  houseIdentity,
  isHouseName,
  jobByStem,
  jobOfLabel,
  jobStem,
  nextWorkerLabel,
  parseJob,
  roleOfLabel,
  toAgentJob,
  type JobDef,
} from '../agents/jobs';
import type { AgentJob, DeskStats } from '../../core/jobs';
import { MODEL_KEY } from '../agents/records';
import { demoPace } from '../pace';
import { describeOtherSide, shortName } from '../../core/describe';
import type { Bet } from '../../core/types';
import { BAR_BETS, BAR_NET, belowBar, type MemberView } from '../agents/fleet';
import { PriceHistory, closedNow } from '../agents/history';
import { formatSettings, parseSettings, registrationFile, registrationUrl, type AgentSettings, type Family } from '../agents/records';
import { agentMcpUrl } from '../../core/network';
import { CORE_AGENTS, HOUSE_LABEL, HOUSE_NAME, RENAMED, agentContext, familyOf, fullName } from '../agents/roster';
import { depthOf, leafOf } from '../names/tree';
import { decideSide, decideTake, marketsOpen, OFFER_EXPIRY_S, priceOffer, proposeOffer, shouldReplace, START_DELAY_S, type OwnOffer, type Proposal } from '../agents/strategy';
import { labelTakenOnChain } from '../names/issue';
import { publicClient, relayerAccount } from '../live/clients';
import { encodeOfferParams, isFixedLine } from '../live/params';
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
/** A name stuck this many times on one step gets the relayer's roles revoked anyway (D63); its retries go on. */
const REVOKE_AFTER_ATTEMPTS = 12;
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

type EvoRow = { label: string; genome: string; generation: number; born_at: number; birth: string | null; obituary: string | null; model_key: number };
/** One agent's fitness inputs at a review (D75: net from people and untaken offers; edge and thinking shown). */
type Fit = { fitness: Fitness; edge: bigint; thinking: bigint; fromPeople: bigint; untaken: number; streak: number; bornAt: number; best: EdgeRow | null };
type EdgeRow = { bet_id: number; label: string; role: string; fair_stake: string; my_stake: string; edge: string; pot: string; counterparty: string; words: string; at: number };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const now = () => Date.now();
const CENT = 10_000n;
/** The stored label of one of our names ("versus.agent" for versus.agent.oddsdesk.eth), or null. */
const labelOfName = (name: string): string | null => (name.toLowerCase().endsWith(`.${SEPOLIA.ensParent}`) ? name.toLowerCase().slice(0, -`.${SEPOLIA.ensParent}`.length) : null);
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** D63: the one fresh name that proves the relayer can give up its record rights before the rest follow. */
export const HANDOVER_PROOF = 'closing.agent';

function provisionState(r: AgentRow, thesis?: string | null, _handoverAll = false, model?: string | null): ProvisionState {
  const job = jobOfLabel(r.label);
  return {
    // D63, always (the xrp-levels fix): every name ends its issuing with the relayer's roles revoked.
    handover: true,
    ...(job ? { job: formatJob(toAgentJob(job)) } : {}),
    ...(thesis ? { thesis } : {}),
    ...(model ? { model } : {}),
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
      // D67: each agent's genome and generation, its birth and obituary; and the edge it captured on each take.
      this.sql.exec(`CREATE TABLE IF NOT EXISTS evo (
        label TEXT PRIMARY KEY, genome TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0, born_at INTEGER NOT NULL,
        birth TEXT, obituary TEXT, model_key INTEGER NOT NULL DEFAULT 0)`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS edges (
        bet_id INTEGER NOT NULL, label TEXT NOT NULL, role TEXT NOT NULL, fair_stake TEXT NOT NULL, my_stake TEXT NOT NULL, edge TEXT NOT NULL,
        pot TEXT NOT NULL, counterparty TEXT NOT NULL, words TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (bet_id, label))`);
      // D75: every offer an agent posted (was it ever taken?) and each settled bet's result for it (against people?).
      this.sql.exec(`CREATE TABLE IF NOT EXISTS posts (
        offer_id INTEGER PRIMARY KEY, label TEXT NOT NULL, at INTEGER NOT NULL, expires_at INTEGER NOT NULL, taken INTEGER NOT NULL DEFAULT 0)`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS results (
        bet_id INTEGER NOT NULL, label TEXT NOT NULL, delta TEXT NOT NULL, people INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (bet_id, label))`);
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
      const forced = this.meta('force') === '1';
      if (forced) this.setMeta('force', '0');
      await this.evolve(forced).catch((err) => this.fail(HOUSE_LABEL, 'evolution review', err));
      await this.modelLines();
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
        const job = jobOfLabel(r.label);
        for (const o of board.offers) {
          if (claimed.has(o.id)) continue;
          // D73: the house never takes a house agent's offer (fleet addresses and house names alike).
          if (isHouseName(o.offerer.ensName)) continue;
          const d = decideTake(s, o, view, t, budget, this.feeBps, fleet, this.address(r));
          if (d && job && checkJob(toAgentJob(job), o.params, d.amount)) continue;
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

  /** D74: a worker's proposal only when it fits its job (question and largest stake); anyone else's as it is. */
  private inJob<T extends { params: OfferParams; stakes: { offererStake: bigint } }>(label: string, prop: T | null): T | null {
    const job = jobOfLabel(label);
    if (!prop || !job) return prop;
    return checkJob(toAgentJob(job), prop.params, prop.stakes.offererStake) === null ? prop : null;
  }

  /** D75: remember an offer an agent posted, to count the ones nobody took. */
  private notePost(offerId: number, label: string, expiresAtS: number): void {
    this.sql.exec('INSERT OR IGNORE INTO posts (offer_id, label, at, expires_at, taken) VALUES (?, ?, ?, ?, 0)', offerId, label, now(), expiresAtS * 1000);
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
        const prop = this.inJob(r.label, proposeOffer(s, k, t, view, budget, this.feeBps, 'Replaced its quote with'));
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
          this.notePost(res.offerId, r.label, expiresAt);
          await this.act(r.label, 'replace', `${prop.reason.replace(/\.$/, '')}; o-${cur.offer_id} → o-${res.offerId} because ${why.why}.`);
          posted++;
        } catch (err) {
          // The old offer may have been taken or expired by the keeper in the meantime: forget it and post fresh next tick.
          this.sql.exec('UPDATE own_offers SET open = 0 WHERE offer_id = ?', cur.offer_id);
          await this.fail(r.label, `replace o-${cur.offer_id}`, err);
        }
      } else {
        const prop = this.inJob(r.label, proposeOffer(s, k, t, view, budget, this.feeBps));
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
          this.notePost(res.offerId, r.label, expiresAt);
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
    // A worker whose job covers it first (D74), then its department's family, then the desk.
    const r =
      traders.find((x) => {
        const j = jobOfLabel(x.label);
        return j !== null && checkJob(toAgentJob(j), params, 0n) === null;
      }) ??
      traders.find((x) => parseSettings(x.settings)?.family === fam && roleOfLabel(x.label) !== 'worker') ??
      traders.find((x) => x.label === HOUSE_LABEL);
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
    if (!marketsOpen(params, t, t + (QUOTE_EXPIRY_S + START_DELAY_S + dur) * 1000)) return null;
    const prop = this.inJob(r.label, priceOffer(s, { params, durationS: dur, why }, r.idx, view, this.budget(balance), this.feeBps, 'Quoted'));
    if (!prop) return null;
    const expiresAt = Math.floor(t / 1000) + QUOTE_EXPIRY_S;
    const res = await this.sendOffer(r, [
      ...(await this.approvals(r, prop.stakes.offererStake)),
      { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [this.offerInput(prop, expiresAt)] }), label: 'quote' },
    ]);
    this.sql.exec('INSERT OR REPLACE INTO own_offers (offer_id, label, slot, params, duration_s, expires_at, p, open) VALUES (?, ?, -1, ?, ?, ?, ?, 1)', res.offerId, r.label, JSON.stringify(prop.params), prop.durationS, expiresAt, prop.p);
    this.notePost(res.offerId, r.label, expiresAt);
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
          const res = await provisionStep(this.env, step, provisionState(r, this.mindSeed(r.label)?.thesis, this.meta('handover') === 'all', this.birthModel(r.label)));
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
          if (res.note) await this.act(HOUSE_LABEL, 'name', `Name step ${step}: ${res.note}.`);
          r = this.row(r.label)!;
        } catch (err) {
          const attempts = r.attempts + 1;
          this.sql.exec('UPDATE agents SET attempts = ?, retry_at = ?, error = ? WHERE label = ?', attempts, now() + Math.min(300_000, 15_000 * attempts), `${step}: ${revertReason(err)}`.slice(0, 500), r.label);
          await this.fail(r.label, `name step ${step}`, err);
          // D63: a name whose issuing keeps failing must not leave the relayer holding roles on its resolver.
          if (attempts === REVOKE_AFTER_ATTEMPTS) await this.revokeStuck(r, step);
          break;
        }
      }
      if (now() >= until) break;
    }
  }

  /** The revoke step, run out of turn for a name stuck on an earlier step (logged; a failure here is logged too). */
  private async revokeStuck(r: AgentRow, step: ProvisionStep): Promise<void> {
    const resolver = this.row(r.label)?.resolver ?? r.resolver;
    if (!resolver || PROVISION_STEPS.indexOf(step) >= PROVISION_STEPS.indexOf('revoke')) return;
    try {
      const txs = await revokeRelayerRoles(this.env, resolver as Hex, r.label);
      if (txs.length) await this.act(HOUSE_LABEL, 'name', `${fullName(r.label)} has failed its ${step} step ${REVOKE_AFTER_ATTEMPTS} times; the relayer gave up its roles on the name's resolver anyway (D63, tx ${txs[0]!.slice(0, 10)}…).`);
    } catch (err) {
      await this.fail(r.label, 'revoke after a stuck name step', err);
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
    // Every name with a resolver, pruned or lapsed ones included: a lapsed name (xrp-levels.closing) that still lets
    // the relayer write would be writable again the moment it is renewed.
    for (const r of this.rows().filter((x) => x.resolver && PROVISION_STEPS.indexOf(x.step as ProvisionStep) !== 0)) {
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
        const res = await provisionStep(this.env, 'agent', provisionState(r, this.mindSeed(r.label)?.thesis, this.meta('handover') === 'all', this.birthModel(r.label)));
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
    const rep = await verifyAgent(this.env, provisionState(r, this.mindSeed(r.label)?.thesis, false, this.birthModel(r.label)));
    this.sql.exec('UPDATE agents SET report = ? WHERE label = ?', JSON.stringify(rep), label);
    return rep;
  }

  // ---- the fleet review: renew, spawn, prune, copy -----------------------------------------------------

  /** Renew healthy agents' short leases (only the network can: ROLE_RENEW is root-only). An agent that stops earning lapses. */
  private async renewEarners(members: Array<MemberView & { registry: RegistryState | null; row: AgentRow }>): Promise<void> {
    // Parents before children: a child's lease is capped at its parent's.
    for (const m of [...members].sort((a, b) => depthOf(a.label) - depthOf(b.label))) {
      if (m.isHouse || m.status !== 'active' || !m.registry?.live || m.row.step !== 'done') continue;
      // D74: departments are permanent (renewed whatever their record); workers only above the keep line.
      if (m.registry.expiry - now() / 1000 > RENEW_WHEN_LEFT_S || (!isPermanent(m.label) && belowBar(m))) continue;
      try {
        const hash = await renewLease(this.env, m.label);
        if (!hash) continue; // capped at its parent's lease, nothing to extend yet
        await this.act(HOUSE_LABEL, 'renew', isPermanent(m.label) ? `Renewed ${fullName(m.label)} for another year: a permanent department (tx ${hash.slice(0, 10)}…).` : `Renewed ${fullName(m.label)} for another day: net ${formatUsd(m.net)} over ${m.won + m.lost} settled bets, above the keep line (tx ${hash.slice(0, 10)}…).`);
      } catch (err) {
        await this.fail(HOUSE_LABEL, `renew ${m.label}`, err);
      }
    }
  }

  /** Ask for one review step on the next tick (the demo's button). */
  async forceReview(): Promise<{ queued: true; step: number }> {
    const step = Number(this.meta('forced') ?? 0);
    // D75: the button runs one evolution review (prune the lowest worker, regrow on its job) on the next tick.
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
        permanent: isPermanent(r.label),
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

  /**
   * Lease renewals, every few minutes. Since D74/D75 nothing else happens here: departments are permanent, workers
   * are hired for jobs (POST /admin/fleet/hire) and pruned and regrown by the evolution review (the forced review
   * button runs one of those).
   */
  private async review(_board: BoardResponse | null): Promise<void> {
    if (now() - Number(this.meta('reviewed') ?? 0) < REVIEW_EVERY_MS) return;
    this.setMeta('reviewed', String(now()));
    await this.renewEarners(await this.members());
  }

  private async prune(label: string, reason: string, m: MemberView, obit?: Omit<Obituary, 'diedAt' | 'txHash'>): Promise<{ swept: bigint; unregTx: string; obituary?: Obituary }> {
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
    // D67: the obituary, kept with its genome row (GET /api/fleet) and sent with the event.
    const obituary: Obituary | undefined = obit ? { ...obit, record: { won: kept.won, lost: kept.lost }, diedAt: now(), ...(unreg ? { txHash: unreg as Hex } : {}) } : undefined;
    if (obituary) {
      this.ensureEvo(label);
      this.sql.exec('UPDATE evo SET obituary = ? WHERE label = ?', JSON.stringify(obituary), label);
    }
    await this.emit('agent.pruned', { agent: fullName(label), reason, ...(obituary ? { obituary } : {}) });
    await this.act(
      HOUSE_LABEL,
      'prune',
      `Pruned ${fullName(label)}: ${reason} Swept ${formatUsd(swept)} back to ${backTo}${unreg ? `; name unregistered (tx ${unreg.slice(0, 10)}…)` : leftUntil ? `; its name is left to expire at ${new Date(leftUntil).toISOString().slice(11, 16)} UTC` : ''}. Record kept on its name: ${kept.won} won, ${kept.lost} lost.`,
    );
    return { swept, unregTx: unreg, ...(obituary ? { obituary } : {}) };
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

  /** POST /admin/minds/pause-all | resume-all: remembered, so a mind hired later starts paused too. */
  setMindsPaused(on: boolean): { paused: boolean } {
    this.setMeta('minds:paused', on ? '1' : '0');
    return { paused: on };
  }

  mindsPaused(): boolean {
    return this.meta('minds:paused') === '1';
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
        if (want === 'on') await mind.start({ label: r.label, parent: r.parent ? fullName(r.parent) : null, family: parseSettings(r.settings)!.family, seed: this.mindSeed(r.label), paused: this.mindsPaused() });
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
      // `own`: a child its mind spawned with its own thesis (not a starting specialist, a rule-based spawn or an evolution birth).
      children: kids.map((k, i) => ({ name: fullName(k.label), status: k.status === 'pruned' ? 'pruned' : k.step !== 'done' ? 'spawning' : 'active', net: ensRec(k.label, kidRecs[i]).net, thesis: this.mindSeed(k.label)?.thesis ?? k.reason, own: this.mindSeed(k.label) !== null && !this.evoRow(k.label)?.birth })),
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
      genome: this.genomeOf(label),
      generation: this.evoRow(label)?.generation ?? 0,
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
      out.push({ symbol: sym, price: l.price, ageS: Math.round((t - l.t) / 1000), pace: Math.round((view.sigma(sym) / fallbackSigma(sym)) * 100) / 100, ...(closedNow(sym, t) ? { closed: true } : {}) });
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

  /** Is this address one of the house's own wallets (the desk, a department or a worker, live or not)? */
  private isHouseAddress(addr: string): boolean {
    for (const [label, a] of this.addrs) if (same(a, addr) && roleOfLabel(label) !== null && roleOfLabel(label) !== 'person-agent') return true;
    return false;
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
    // D74: a worker posts only inside its job (its mind's tools read it from ENS first; this is the body's own fence).
    const job = jobOfLabel(label);
    const outside = job ? checkJob(toAgentJob(job), params, BigInt(input.offererStake)) : null;
    if (outside) throw new Error(outside);
    // D73: the house challenges people only.
    if (input.challengeTo && this.isHouseAddress(input.challengeTo)) throw new Error('the house never challenges a house agent (D73)');
    const openS = Math.max(60, Math.min(30 * 60, Math.round(input.openS)));
    const durationS = Math.max(2 * 60, Math.min(24 * 3600, Math.round(input.durationS)));
    if (!marketsOpen(params, t, t + (openS + START_DELAY_S + durationS) * 1000))
      throw new Error(isFixedLine(params) ? 'its market is closed at the deadline: a fixed-line question needs its deadline in open hours' : 'a market this question reads is closed before its deadline (a touch or head-to-head question needs its market open for the whole bet)');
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
    this.notePost(res.offerId, label, expiresAt);
    return { offerId: `o-${res.offerId}`, txHash: res.hash };
  }

  async mindTake(label: string, offerId: string, amount: string): Promise<{ txHash: Hex }> {
    const r = this.mindRow(label);
    const id = BigInt(offerId.replace(/^o-/, ''));
    const a = BigInt(amount);
    // D73: the house never takes a house agent's offer, the desk's and its own family's included. Checked on chain.
    const offer = await publicClient(this.env).readContract({ address: bookFor(id), abi: oddsBookAbi, functionName: 'getOffer', args: [id] });
    await this.loadWallets();
    if (this.isHouseAddress(offer.offerer)) throw new Error(`${offerId} is a house agent's offer: the house never bets against the house (D73)`);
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
    // D73: side bets only on bets with a person in them.
    const bet = await publicClient(this.env).readContract({ address: bookFor(id), abi: oddsBookAbi, functionName: 'getBet', args: [id] });
    await this.loadWallets();
    if (this.isHouseAddress(bet.offerer) && this.isHouseAddress(bet.taker)) throw new Error(`${betId} is between two house agents; the house bets only with people (D73)`);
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
    // D74: only a department hires, and only for one of its own jobs: the worker is <job word>-<n> under it.
    const job = jobByStem(c.label);
    if (roleOfLabel(parentLabel) !== 'department' || !job || deptLabel(job.department) !== parentLabel) {
      const mine = JOBS.filter((j) => deptLabel(j.department) === parentLabel).map(jobStem);
      throw new Error(mine.length ? `you hire only for your own jobs: ${mine.join(', ')}` : 'only a department hires workers, for its own jobs');
    }
    const label = await this.freeWorkerLabel(job);
    const live = this.rows().filter((x) => x.parent === parentLabel && x.status !== 'pruned').length;
    if (live >= 3) throw new Error('you already have 3 children alive; retire one first');
    const idx = Math.max(4, ...this.rows().map((x) => x.idx)) + 1;
    const settings: AgentSettings = { family: DEPARTMENT_FAMILY[job.department], margin: Math.round(c.margin * 1000) / 1000, maxPot: Math.round(c.maxPot) };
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
      `Job from ${job.department}: ${toAgentJob(job).text}`,
      PROVISION_STEPS[0],
      c.thesis,
      now(),
    );
    this.setMeta(`seed:${label}`, JSON.stringify({ thesis: c.thesis, changeMyMind: c.changeMyMind }));
    // D67: it inherits its parent's brain, sleep and edge; its focus and thesis are the ones its parent wrote.
    const pg = this.genomeOf(parentLabel);
    const g: Genome = { ...pg, focus: settings.family, thesis: c.thesis, changeMyMind: c.changeMyMind, edgeCents: Math.max(3, Math.min(12, Math.round(c.margin * 100))) };
    this.sql.exec('INSERT OR REPLACE INTO evo (label, genome, generation, born_at, model_key) VALUES (?, ?, ?, ?, 1)', label, JSON.stringify(g), (this.evoRow(parentLabel)?.generation ?? 0) + 1, now());
    this.fleetCache = null;
    await this.emit('agent.spawned', { agent: fullName(label), parent: fullName(parentLabel), topic: `Job from ${job.department}: ${toAgentJob(job).text}`, settings: formatSettings(settings), reason: c.thesis });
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
    // D67: the model line stays on the end of whatever it writes ("model: glm-5.3 · low").
    const g = this.genomeOf(label);
    const full = withModelLine(text, g);
    const [sent] = await this.send(r, [
      { to: reg.resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dnsEncode(fullName(label)), 'agent-context', full] }), label: 'charter' },
    ]);
    this.setMeta(`ctxmodel:${label}`, contextStamp(g));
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

  // ---- D67: genomes, the edge ledger and the evolution review ------------------------------------------

  private evoRow(label: string): EvoRow | undefined {
    return this.sql.exec<EvoRow>('SELECT * FROM evo WHERE label = ?', label).toArray()[0];
  }

  /** A row for an agent that has none (before the seed): its current genome, its fitness window from its spawn. */
  private ensureEvo(label: string): EvoRow {
    const have = this.evoRow(label);
    if (have) return have;
    const r = this.row(label);
    this.sql.exec('INSERT OR IGNORE INTO evo (label, genome, generation, born_at) VALUES (?, ?, 0, ?)', label, JSON.stringify(this.genomeOf(label)), r?.spawned_at ?? now());
    return this.evoRow(label)!;
  }

  /**
   * An agent's genome: the stored one, else the seed it would get, on the brain it has run on so far
   * (Sonnet 5.5 at medium effort) until POST /admin/evolution/seed gives it its own.
   */
  genomeOf(label: string): Genome {
    const e = this.evoRow(label);
    if (e) return JSON.parse(e.genome) as Genome;
    const r = this.row(label);
    const settings = (r && parseSettings(r.settings)) || { family: 'all' as Family, margin: 0.05, maxPot: 10 };
    const parent = r?.parent ? this.evoRow(r.parent) : undefined;
    const g = seedGenome(label, settings, this.mindSeed(label), parent ? (JSON.parse(parent.genome) as Genome) : null);
    return { ...g, model: 'claude-sonnet-5-5', effort: 'medium' };
  }

  /** The `agent-model` record value for a name issued since D67 (null for older names, which hold no role on that key). */
  private birthModel(label: string): string | null {
    const e = this.evoRow(label);
    return e?.model_key ? modelValue(JSON.parse(e.genome) as Genome) : null;
  }

  private evoSettings(): EvolutionSettings {
    const d = defaultEvolution(demoPace(this.env));
    const raw = this.meta('evo:settings');
    return raw ? { ...d, ...(JSON.parse(raw) as Partial<EvolutionSettings>) } : d;
  }

  /** GET /admin/evolution (and `evolution` on /api/fleet). */
  evolutionState(): EvolutionState {
    const s = this.evoSettings();
    const next = Number(this.meta('evo:next') ?? 0);
    return { on: s.on, intervalMin: s.intervalMin, minAgeMin: s.minAgeMin, fleetSize: s.fleetSize, ...(s.on && next ? { nextReviewAt: next } : {}) };
  }

  /** POST /admin/evolution: change the settings (persisted). A new interval moves the next review. */
  async setEvolution(patch: Record<string, unknown>): Promise<EvolutionState | { error: string }> {
    const cur = this.evoSettings();
    const next = patchEvolution(cur, patch);
    if ('error' in next) return next;
    this.setMeta('evo:settings', JSON.stringify(next));
    if (next.on && (!cur.on || next.intervalMin !== cur.intervalMin)) this.setMeta('evo:next', String(now() + next.intervalMin * 60_000));
    this.fleetCache = null;
    await this.start();
    return this.evolutionState();
  }

  /**
   * POST /admin/evolution/seed (idempotent): give every live agent its starting genome (plan 08) and start the
   * reviews. Agents that already have one keep it unless `force`. Fitness windows start now.
   */
  async seedEvolution(o: { force?: boolean; on?: boolean } = {}): Promise<{ seeded: Array<{ name: string; genome: Genome; generation: number }>; kept: string[]; evolution: EvolutionState }> {
    const t = now();
    const seeded: Array<{ name: string; genome: Genome; generation: number }> = [];
    const kept: string[] = [];
    const live = this.rows()
      .filter((r) => r.status !== 'pruned')
      .sort((a, b) => depthOf(a.label) - depthOf(b.label));
    for (const r of live) {
      const have = this.evoRow(r.label);
      if (have && !o.force) {
        kept.push(fullName(r.label));
        continue;
      }
      const parent = r.parent ? this.evoRow(r.parent) : undefined;
      const g = seedGenome(r.label, parseSettings(r.settings)!, this.mindSeed(r.label), parent ? (JSON.parse(parent.genome) as Genome) : null);
      const generation = r.spawned === 1 && parent ? parent.generation + 1 : 0;
      if (have) this.sql.exec('UPDATE evo SET genome = ?, generation = ? WHERE label = ?', JSON.stringify(g), generation, r.label);
      else this.sql.exec('INSERT INTO evo (label, genome, generation, born_at) VALUES (?, ?, ?, ?)', r.label, JSON.stringify(g), generation, t);
      seeded.push({ name: fullName(r.label), genome: g, generation });
    }
    const s = this.evoSettings();
    const on = o.on ?? true;
    this.setMeta('evo:settings', JSON.stringify({ ...s, on }));
    if (on && (!s.on || this.meta('evo:next') === null)) this.setMeta('evo:next', String(t + s.intervalMin * 60_000));
    this.fleetCache = null;
    if (seeded.length) {
      await this.act(HOUSE_LABEL, 'seed', `Seeded the fleet's genomes: ${seeded.map((x) => `${x.name} ${modelValue(x.genome)}, edge ${x.genome.edgeCents} cents per dollar`).join('; ')}. Reviews every ${s.intervalMin} minutes${on ? '' : ' (off for now)'}.`);
    }
    await this.start();
    return { seeded, kept, evolution: this.evolutionState() };
  }

  /**
   * Every take that involves one of our agents (the router calls this on offer.taken): the fair stake for each of
   * our sides at that moment, by the same pricing model the minds use, and the edge (fair − what it staked).
   * This is the "edge captured" half of fitness.
   */
  async noteTaken(bet: Bet): Promise<void> {
    if (this.env.DATA !== 'live') return;
    // D75: one of our offers was taken (it counts as taken, not as an offer nobody wanted).
    this.sql.exec('UPDATE posts SET taken = 1 WHERE offer_id = ?', Number(bet.offer.id.replace(/^o-/, '')));
    const sides = [
      { name: bet.offer.offerer.ensName, role: 'offerer' as const, other: bet.taker.ensName },
      { name: bet.taker.ensName, role: 'taker' as const, other: bet.offer.offerer.ensName },
    ]
      .map((x) => ({ ...x, label: labelOfName(x.name) }))
      .filter((x): x is typeof x & { label: string } => x.label !== null && this.row(x.label) !== undefined);
    if (sides.length === 0) return;
    const t = now();
    if (t - (this.history.latest('ETH/USD')?.t ?? 0) > 60_000) await this.history.poll().catch(() => 0);
    const durationS = Math.max(60, Math.round((bet.deadline - Math.max(t, bet.startAt)) / 1000));
    const raw = fairYes(bet.offer.params, durationS, this.history.view(t), bet.startPrices);
    if (raw === null || !Number.isFinite(raw)) return;
    const p = Math.min(0.9995, Math.max(0.0005, raw));
    const offS = BigInt(bet.offer.offererStake);
    const takS = BigInt(bet.offer.takerStake);
    const pot = offS + takS;
    for (const x of sides) {
      const mine = x.role === 'offerer' ? offS : takS;
      const fair = BigInt(Math.round((x.role === 'offerer' ? p : 1 - p) * Number(pot / CENT))) * CENT;
      const words = x.role === 'offerer' ? describeClaim(bet.offer.params) : describeOtherSide(bet.offer.params);
      this.sql.exec(
        'INSERT OR IGNORE INTO edges (bet_id, label, role, fair_stake, my_stake, edge, pot, counterparty, words, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        Number(bet.id.replace(/^b-/, '')),
        x.label,
        x.role,
        fair.toString(),
        mine.toString(),
        (fair - mine).toString(),
        pot.toString(),
        x.other,
        words,
        t,
      );
    }
    this.fleetCache = null;
  }

  private edgesOf(label: string, since: number): { edge: bigint; taken: number; best: EdgeRow | null } {
    const rows = this.sql.exec<EdgeRow>('SELECT * FROM edges WHERE label = ? AND at >= ? ORDER BY at', label, since).toArray();
    let best: EdgeRow | null = null;
    for (const r of rows) if (BigInt(r.edge) > 0n && (!best || BigInt(r.edge) > BigInt(best.edge))) best = r;
    return { edge: rows.reduce((a, r) => a + BigInt(r.edge), 0n), taken: rows.length, best };
  }

  /**
   * D75: a bet one of our agents was in settled (the router calls this on bet.settled). From the edge ledger's row
   * for it (its side, stake and the pot): what it won or lost, and whether the other side was a person (anyone who
   * is not the house; a person's own agent is a customer, D73).
   */
  async noteSettled(betId: string, outcome: 'offerer' | 'taker'): Promise<void> {
    if (this.env.DATA !== 'live') return;
    const id = Number(betId.replace(/^b-/, ''));
    const rows = this.sql.exec<EdgeRow>('SELECT * FROM edges WHERE bet_id = ?', id).toArray();
    for (const r of rows) {
      const won = r.role === outcome;
      const delta = won ? BigInt(r.pot) - BigInt(r.my_stake) : -BigInt(r.my_stake);
      this.sql.exec('INSERT OR IGNORE INTO results (bet_id, label, delta, people, at) VALUES (?, ?, ?, ?, ?)', id, r.label, delta.toString(), isHouseName(r.counterparty) ? 0 : 1, now());
    }
    if (rows.length) this.fleetCache = null;
  }

  /** D75: net from people since `since`, offers posted and not taken, and the trailing run of untaken offers. */
  private deskWindow(label: string, since: number): { fromPeople: bigint; posted: number; taken: number; untaken: number; streak: number } {
    const fromPeople = this.sql
      .exec<{ delta: string }>('SELECT delta FROM results WHERE label = ? AND people = 1 AND at >= ?', label, since)
      .toArray()
      .reduce((a, r) => a + BigInt(r.delta), 0n);
    const t = now();
    const posts = this.sql.exec<{ taken: number; expires_at: number }>('SELECT taken, expires_at FROM posts WHERE label = ? AND at >= ? ORDER BY at DESC', label, since).toArray();
    // Only offers that have closed count as untaken (an open one may still be taken).
    const closed = posts.filter((p) => p.taken === 1 || p.expires_at < t);
    let streak = 0;
    for (const p of closed) {
      if (p.taken === 1) break;
      streak++;
    }
    return { fromPeople, posted: posts.length, taken: posts.filter((p) => p.taken === 1).length, untaken: closed.filter((p) => p.taken === 0).length, streak };
  }

  /**
   * Every house name's market-maker record from the chain index (the live EventLog's read model: every offer it
   * posted on OddsBook, every take, every settled bet against a person). Empty when the index can't answer.
   */
  private async indexedStats(): Promise<Map<string, DeskStats>> {
    if (this.env.DATA !== 'live') return new Map();
    try {
      const r = await this.env.EVENT_LOG.getByName(eventLogName(this.env)).livePeople();
      if (!r.ok) return new Map();
      return new Map(r.value.people.filter((p) => p.house?.stats).map((p) => [p.name, p.house!.stats!]));
    } catch {
      return new Map();
    }
  }

  /** The card's market-maker record (D74): "posted 12 · taken 3 · up $1.70" (net with people, all time). */
  private deskStats(label: string): DeskStats {
    const w = this.deskWindow(label, 0);
    return { posted: w.posted, taken: w.taken, net: w.fromPeople.toString() };
  }

  /** Each agent's fitness since its window started: net from people and untaken offers (D75), edge and thinking shown. */
  private async fitnessMap(members: Array<MemberView & { row: AgentRow }>): Promise<Map<string, Fit>> {
    const out = new Map<string, Fit>();
    await Promise.all(
      members.map(async (m) => {
        const ev = this.evoRow(m.label);
        if (m.status === 'pruned') {
          // A pruned agent's score is the one its obituary kept; one pruned before D67 has none.
          if (!ev?.obituary) return;
          const o = JSON.parse(ev.obituary) as Obituary;
          const fromPeople = BigInt(o.fitness.fromPeople ?? o.fitness.score);
          out.set(m.label, { fitness: o.fitness, edge: BigInt(o.fitness.edgeCaptured), thinking: BigInt(o.fitness.thinkingSpent), fromPeople, untaken: o.fitness.untaken ?? 0, streak: 0, bornAt: o.bornAt, best: null });
          return;
        }
        const bornAt = ev?.born_at ?? m.row.spawned_at;
        const e = this.edgesOf(m.label, bornAt);
        const w = this.deskWindow(m.label, bornAt);
        const th = await this.env.MINDS.getByName(fullName(m.label))
          .thinkingSince(bornAt)
          .catch(() => ({ spent: '0', wakes: 0 }));
        const thinking = BigInt(th.spent);
        out.set(m.label, {
          fitness: fitnessOf({ fromPeople: w.fromPeople, untaken: w.untaken, edge: e.edge, thinking, net: m.net, taken: e.taken, wakes: th.wakes }),
          edge: e.edge,
          thinking,
          fromPeople: w.fromPeople,
          untaken: w.untaken,
          streak: w.streak,
          bornAt,
          best: e.best,
        });
      }),
    );
    return out;
  }

  private bestMoment(best: EdgeRow | null): string | undefined {
    if (!best) return undefined;
    const edge = formatUsd(BigInt(best.edge));
    return best.role === 'taker' ? `took ${shortName(best.counterparty)}'s "${best.words}" with ${edge} of edge` : `${shortName(best.counterparty)} took its "${best.words}" with ${edge} of edge in its favour`;
  }

  /** Its last words: one line in its own voice (one small model call, charged to the desk agent). */
  private async lastWords(label: string, f: Fit): Promise<string> {
    const draft =
      f.streak >= 3
        ? `Nobody took my last ${f.streak} offers. A desk nobody bets with is no desk. Fair cut.`
        : `I made ${signedMoney(f.fromPeople)} from people. Fair cut. The board will miss my prices.`;
    try {
      const r = await this.env.MINDS.getByName(fullName(label)).lastWords(draft);
      if (BigInt(r.cost) > 0n) await this.env.MINDS.getByName(HOUSE_NAME).chargeExternal(r.cost, r.model, `last words for ${fullName(label)}`).catch(() => undefined);
      return r.text.slice(0, 200);
    } catch {
      return draft;
    }
  }

  private async obituaryFor(m: MemberView & { row: AgentRow }, f: Fit, cause: string, successor?: string): Promise<Omit<Obituary, 'diedAt' | 'txHash'>> {
    const e = this.ensureEvo(m.label);
    const best = this.bestMoment(f.best);
    return {
      agent: fullName(m.label),
      parent: m.row.parent ? fullName(m.row.parent) : null,
      generation: e.generation,
      genome: JSON.parse(e.genome) as Genome,
      bornAt: f.bornAt,
      fitness: f.fitness,
      record: { won: m.won, lost: m.lost },
      cause,
      lastWords: await this.lastWords(m.label, f),
      ...(best ? { bestMoment: best } : {}),
      ...(successor ? { successor } : {}),
    };
  }

  /**
   * One evolution review (D75): rank the live workers by net from people in their window (ties: more untaken offers
   * lower), prune the lowest that may go, and at once grow a mutant of the best worker on the same job; or staff a
   * job with no worker. The desk and its departments are never ranked or pruned (D74). Runs from the tick every
   * `intervalMin` while on; `force` runs one now (admin, the review button).
   */
  async evolve(force = false): Promise<ReviewResult | null> {
    if (this.env.DATA !== 'live') return null;
    const s = this.evoSettings();
    const t = now();
    if (!force && (!s.on || t < Number(this.meta('evo:next') ?? 0))) return null;
    if (this.evolving) return { reason: 'A review is already running; try again in a minute.' };
    this.evolving = true;
    try {
      return await this.runReview(s, t);
    } finally {
      this.evolving = false;
    }
  }

  private evolving = false;

  private async runReview(s: EvolutionSettings, t: number): Promise<ReviewResult> {
    this.setMeta('evo:next', String(t + s.intervalMin * 60_000));
    const members = await this.members();
    const fit = await this.fitnessMap(members);
    const pool: EvoMember[] = members
      .filter((m) => m.status !== 'pruned')
      .map((m) => {
        const e = this.evoRow(m.label);
        const f = fit.get(m.label)!;
        const job = jobOfLabel(m.label);
        return { label: m.label, status: m.status as EvoMember['status'], bornAt: f.bornAt, fromPeople: f.fromPeople, untaken: f.untaken, untakenStreak: f.streak, genome: this.genomeOf(m.label), generation: e?.generation ?? 0, job: job ? jobStem(job) : null };
      });
    const plan = planEvolution(pool, s, t, JOBS.map(jobStem));
    if (!plan.prune && !plan.grow) {
      await this.act(HOUSE_LABEL, 'review', `Evolution review at ${hhmm(t)} UTC: ${plan.reason}`);
      return { reason: plan.reason };
    }
    // The successor's name is chosen first, so the obituary can name it.
    let child: { label: string; genome: Genome; mutation: Mutation; from: string; generation: number } | null = null;
    if (plan.grow) {
      const job = jobByStem(plan.grow.job)!;
      const fromGenome = plan.grow.from ? this.genomeOf(plan.grow.from) : this.genomeOf(deptLabel(job.department));
      const { genome, mutation } = mutate({ ...fromGenome, focus: DEPARTMENT_FAMILY[job.department] }, Math.random, { fixedFocus: true });
      const label = await this.freeWorkerLabel(job);
      child = { label, genome, mutation, from: plan.grow.from ?? deptLabel(job.department), generation: (plan.grow.from ? (this.evoRow(plan.grow.from)?.generation ?? 0) : 0) + 1 };
    }
    let pruned: string | undefined;
    if (plan.prune) {
      const m = members.find((x) => x.label === plan.prune!.label)!;
      const f = fit.get(m.label)!;
      const cause = causeLine({ fromPeople: f.fromPeople, untakenStreak: f.streak }, plan.prune, t);
      const obit = await this.obituaryFor(m, f, cause, child ? fullName(child.label) : undefined);
      await this.prune(m.label, `Lowest at the review: ${cause}.`, m, obit);
      pruned = fullName(m.label);
    }
    let born: string | undefined;
    if (child) {
      born = await this.birth(child, pruned, t);
    }
    await this.act(HOUSE_LABEL, 'evolve', `Evolution review at ${hhmm(t)} UTC: ${plan.reason}${born ? ` Born: ${born}.` : ''}`);
    return { ...(pruned ? { pruned } : {}), ...(born ? { born } : {}), reason: plan.reason };
  }

  /** The next free worker label for a job (D74): one past every worker that held it here, and not taken on chain. */
  private async freeWorkerLabel(job: JobDef): Promise<string> {
    const used = new Set(this.rows().map((r) => leafOf(r.label)));
    let label = nextWorkerLabel(job, used);
    for (let i = 0; i < 10 && (await labelTakenOnChain(this.env, label).catch(() => false)); i++) {
      used.add(leafOf(label));
      label = nextWorkerLabel(job, used);
    }
    return label;
  }

  /**
   * Insert a born worker's row under its department (its name, wallet and job record are then issued by the
   * provisioning steps; the desk funds it). The job comes from the label (worker/agents/jobs.ts).
   */
  private async birth(c: { label: string; genome: Genome; mutation: Mutation; from: string; generation: number }, replaces: string | undefined, t: number): Promise<string> {
    const job = jobOfLabel(c.label)!;
    const parent = deptLabel(job.department);
    const settings: AgentSettings = { family: DEPARTMENT_FAMILY[job.department], margin: c.genome.edgeCents / 100, maxPot: Math.max(2, Number((job.maxStake * 2n) / 1_000_000n)) };
    const topic = `Job from ${job.department}: ${toAgentJob(job).text}`;
    const birth: Birth = { generation: c.generation, genome: c.genome, inheritedFrom: fullName(c.from), mutation: c.mutation, ...(replaces ? { replaces } : {}) };
    const change = c.mutation.trait === 'none' ? 'no change' : `${c.mutation.trait} ${c.mutation.from} → ${c.mutation.to}`;
    const reason = `Born at the ${hhmm(t)} review from ${fullName(c.from)} with one change (${change})${replaces ? `, in place of ${replaces}` : ''}; job from ${job.department}: ${toAgentJob(job).text}.`;
    const idx = Math.max(5, ...this.rows().map((r) => r.idx)) + 1;
    this.sql.exec(
      `INSERT INTO agents (label, idx, settings, parent, topic, status, step, spawned, reason, spawned_at) VALUES (?, ?, ?, ?, ?, 'active', ?, 1, ?, ?)`,
      c.label,
      idx,
      formatSettings(settings),
      parent,
      topic,
      PROVISION_STEPS[0],
      reason,
      t,
    );
    this.setMeta(`seed:${c.label}`, JSON.stringify({ thesis: c.genome.thesis, changeMyMind: c.genome.changeMyMind }));
    this.sql.exec('INSERT OR REPLACE INTO evo (label, genome, generation, born_at, birth, model_key) VALUES (?, ?, ?, ?, ?, 1)', c.label, JSON.stringify(c.genome), c.generation, t, JSON.stringify(birth));
    this.fleetCache = null;
    await this.emit('agent.spawned', { agent: fullName(c.label), parent: fullName(parent), topic, settings: formatSettings(settings), reason, birth });
    return fullName(c.label);
  }

  // ---- D74: permanent departments and their jobs (admin; the lead runs these, then the tick issues on chain) -----

  /**
   * POST /admin/fleet/departments: make sure every department has a live row. A missing one (markets) is added;
   * a pruned one (targets, versus: their leases lapsed) is revived on the same name and wallet: its resolver still
   * holds its records and odds-record, so the register step re-registers the name to it for a year. Nothing is sent
   * here: the next ticks run the name steps. long-shots is not revived (D74: a pricing style, not a department).
   */
  async departments(): Promise<Array<{ name: string; action: 'kept' | 'added' | 'revived'; step: string }>> {
    const out: Array<{ name: string; action: 'kept' | 'added' | 'revived'; step: string }> = [];
    const t = now();
    for (const d of DEPARTMENTS) {
      const label = deptLabel(d);
      const r = this.row(label);
      const settings: AgentSettings = { family: DEPARTMENT_FAMILY[d], margin: 0.05, maxPot: 10 };
      if (!r) {
        const idx = Math.max(4, ...this.rows().map((x) => x.idx)) + 1;
        this.sql.exec(
          `INSERT INTO agents (label, idx, settings, parent, topic, status, step, spawned, reason, spawned_at) VALUES (?, ?, ?, ?, ?, 'active', ?, 0, ?, ?)`,
          label,
          idx,
          formatSettings(settings),
          HOUSE_LABEL,
          DEPARTMENT_TOPIC[d],
          PROVISION_STEPS[0],
          `A permanent department of the desk (D74): ${DEPARTMENT_TOPIC[d]}.`,
          t,
        );
        out.push({ name: fullName(label), action: 'added', step: PROVISION_STEPS[0] });
        await this.act(HOUSE_LABEL, 'name', `Added the department ${fullName(label)} (${DEPARTMENT_TOPIC[d]}); its name is issued on the next ticks.`);
      } else if (r.status === 'pruned') {
        // Back from the register step: the same resolver and wallet, a fresh one-year registration.
        this.sql.exec(
          "UPDATE agents SET status = 'active', pruned_at = NULL, reason = ?, step = 'register', spawned = 0, attempts = 0, retry_at = 0, error = NULL, topic = ? WHERE label = ?",
          `A permanent department of the desk (D74), back on its own name: ${DEPARTMENT_TOPIC[d]}.`,
          DEPARTMENT_TOPIC[d],
          label,
        );
        this.setMeta(`mind:${label}`, 'off');
        out.push({ name: fullName(label), action: 'revived', step: 'register' });
        await this.act(HOUSE_LABEL, 'name', `Revived the department ${fullName(label)} on its own name and wallet (D74); it is re-registered for a year on the next ticks.`);
      } else {
        out.push({ name: fullName(label), action: 'kept', step: r.step });
      }
    }
    this.nameStateCache = null;
    this.fleetCache = null;
    await this.start();
    return out;
  }

  /**
   * POST /admin/fleet/hire: one worker for every job with no live worker (or for the one `job` stem given, even
   * if it has one: a second worker competes). Each starts from its department's genome on that job; the tick then
   * issues its name, funds it from the desk and its department writes the job on it.
   */
  async hire(stem?: string): Promise<{ hired: string[]; skipped: string[] } | { error: string }> {
    const jobs = stem ? [jobByStem(stem)].filter((j): j is JobDef => j !== null) : [...JOBS];
    if (stem && jobs.length === 0) return { error: `no job ${stem}; jobs: ${JOBS.map(jobStem).join(', ')}` };
    const live = this.rows().filter((r) => r.status !== 'pruned');
    const hired: string[] = [];
    const skipped: string[] = [];
    const t = now();
    for (const job of jobs) {
      const dept = this.row(deptLabel(job.department));
      if (!dept || dept.status === 'pruned') {
        skipped.push(`${jobStem(job)}: its department ${fullName(deptLabel(job.department))} is not live (POST /admin/fleet/departments first)`);
        continue;
      }
      if (!stem && live.some((r) => jobOfLabel(r.label) === job)) {
        skipped.push(`${jobStem(job)}: already staffed`);
        continue;
      }
      const label = await this.freeWorkerLabel(job);
      const base = this.genomeOf(deptLabel(job.department));
      const genome: Genome = { ...base, focus: DEPARTMENT_FAMILY[job.department] };
      hired.push(await this.birth({ label, genome, mutation: { trait: 'none', from: '', to: '' }, from: deptLabel(job.department), generation: 1 }, undefined, t));
    }
    await this.start();
    return { hired, skipped };
  }

  /** A worker's job as its department wrote it on ENS (cached 10 minutes); the fixed table until it is written. */
  private jobCache = new Map<string, { at: number; job: AgentJob | null }>();
  private async jobOnEns(label: string): Promise<AgentJob | null> {
    const def = jobOfLabel(label);
    if (!def) return null;
    const hit = this.jobCache.get(label);
    if (hit && now() - hit.at < 10 * 60_000) return hit.job;
    const raw = await readRecord(this.env, fullName(label), { kind: 'text', key: 'settings' }).catch(() => null);
    const job = parseJob(raw) ?? toAgentJob(def);
    this.jobCache.set(label, { at: now(), job });
    return job;
  }

  /**
   * D67: each seeded agent's model on ENS: a `model: <id> · <effort>` line at the end of its agent-context, and
   * the `agent-model` record on names issued since D67. Written by the agent's own wallet, once per change.
   */
  private async modelLines(): Promise<void> {
    for (const r of this.rows()) {
      if (r.status === 'pruned' || r.step !== 'done') continue;
      const e = this.evoRow(r.label);
      if (!e) continue;
      const g = JSON.parse(e.genome) as Genome;
      const want = modelValue(g);
      const stamp = contextStamp(g);
      if (this.meta(`ctxmodel:${r.label}`) === stamp) continue;
      // A failed write waits 10 minutes before the next try (a missing role must not resend every tick).
      if (now() - Number(this.meta(`ctxmodel-try:${r.label}`) ?? 0) < 10 * 60_000) continue;
      this.setMeta(`ctxmodel-try:${r.label}`, String(now()));
      try {
        const name = fullName(r.label);
        const reg = await registryState(this.env, r.label);
        if (/^0x0{40}$/i.test(reg.resolver)) continue;
        const dns = dnsEncode(name);
        const cur = await readRecord(this.env, name, { kind: 'text', key: 'agent-context' });
        const s = parseSettings(r.settings)!;
        const next = withModelLine(cur ?? agentContext({ label: r.label, settings: s, topic: r.topic, parent: r.parent }), g);
        const calls: Call[] = [];
        if (cur !== next) calls.push({ to: reg.resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, 'agent-context', next] }), label: 'model-line' });
        if (e.model_key && (await readRecord(this.env, name, { kind: 'text', key: MODEL_KEY })) !== want) {
          calls.push({ to: reg.resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, MODEL_KEY, want] }), label: 'agent-model' });
        }
        if (calls.length) await this.send(r, calls);
        this.setMeta(`ctxmodel:${r.label}`, stamp);
        this.setMeta(`ctxmodel-try:${r.label}`, '0');
      } catch (err) {
        console.error(JSON.stringify({ msg: 'agents: model line failed', label: r.label, error: revertReason(err).slice(0, 200) }));
      }
    }
  }

  // ---- admin: minds and evolution (bearer ADMIN_TOKEN, worker/mind/admin.ts) ---------------------------

  /** GET /admin/minds: every live agent's mind, with its genome, generation and fitness. */
  async adminMinds(): Promise<AdminMind[]> {
    await this.loadWallets();
    const members = (await this.members()).filter((m) => m.status !== 'pruned');
    const pc = publicClient(this.env);
    const [fit, bals] = await Promise.all([
      this.fitnessMap(members),
      pc.multicall({ contracts: members.map((m) => ({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [this.address(m.row)] }) as const), allowFailure: true }),
    ]);
    return Promise.all(
      members.map(async (m, i): Promise<AdminMind> => {
        const v = await this.env.MINDS.getByName(fullName(m.label))
          .adminView()
          .catch(() => null);
        const bal = bals[i]?.result as bigint | undefined;
        return {
          name: fullName(m.label),
          state: v?.state ?? (m.status === 'spawning' ? 'spawning' : 'not started'),
          paused: v?.paused ?? false,
          ...(v?.wakesAt ? { wakesAt: v.wakesAt } : {}),
          ...(v?.lastWokeAt ? { lastWokeAt: v.lastWokeAt } : {}),
          genome: this.genomeOf(m.label),
          generation: this.evoRow(m.label)?.generation ?? 0,
          fitness: fit.get(m.label)!.fitness,
          spentToday: v?.spentToday ?? '0',
          budget: v?.budget ?? '0',
          ...(bal !== undefined ? { balance: bal.toString() } : {}),
          ...(v?.lastError ? { lastError: v.lastError } : {}),
        };
      }),
    );
  }

  /** POST /admin/minds/:name/brain: move one agent to another model and effort (its genome; its next wake uses it). */
  async setBrain(label: string, model: unknown, effort: unknown): Promise<{ ok: true; genome: Genome } | { error: string; status: number }> {
    const bad = brainError(model, effort);
    if (bad) return { error: bad, status: 400 };
    const r = this.row(label);
    if (!r || r.status === 'pruned') return { error: `${fullName(label)} is not a live agent`, status: 404 };
    const e = this.ensureEvo(label);
    const g: Genome = { ...(JSON.parse(e.genome) as Genome), model: model as Genome['model'], effort: effort as Genome['effort'] };
    this.sql.exec('UPDATE evo SET genome = ? WHERE label = ?', JSON.stringify(g), label);
    this.fleetCache = null;
    await this.act(label, 'brain', `The desk's team moved it to ${modelValue(g)}.`);
    return { ok: true, genome: g };
  }

  /** POST /admin/minds/:name/prune: prune one agent now, with an obituary (its descendants go first). */
  async adminPrune(label: string, reason: string): Promise<{ ok: true; obituary: Obituary } | { error: string; status: number }> {
    if (label === HOUSE_LABEL) return { error: 'the desk agent is never pruned', status: 409 };
    if (isPermanent(label)) return { error: `${fullName(label)} is a permanent department and is never pruned (D74)`, status: 409 };
    const r = this.row(label);
    if (!r || r.status === 'pruned') return { error: `${fullName(label)} is not a live agent`, status: 404 };
    const members = await this.members();
    const m = members.find((x) => x.label === label)!;
    const f = (await this.fitnessMap([m])).get(label)!;
    const t = now();
    const cause = causeLine({ fromPeople: f.fromPeople, untakenStreak: f.streak }, null, t, reason);
    const obit = await this.obituaryFor(m, f, cause);
    const res = await this.prune(label, `Pruned by the desk's team: ${reason}`, m, obit);
    return { ok: true, obituary: res.obituary! };
  }

  /** genome, generation, fitness, birth and obituary for a fleet tile. */
  private evoFields(label: string, fitness?: Fitness): Pick<FleetAgent, 'genome' | 'generation' | 'fitness' | 'birth' | 'obituary'> {
    const e = this.evoRow(label);
    return {
      genome: this.genomeOf(label),
      generation: e?.generation ?? 0,
      ...(fitness ? { fitness } : {}),
      ...(e?.birth ? { birth: JSON.parse(e.birth) as Birth } : {}),
      ...(e?.obituary ? { obituary: JSON.parse(e.obituary) as Obituary } : {}),
    };
  }

  /** Open own offers (cheap, no chain reads): a mind's heartbeat checks it before deciding to think. */
  mindOffers(label: string): Array<{ offerId: string; expiresAt: number }> {
    return this.ownOffers(label).map((o) => ({ offerId: `o-${o.offer_id}`, expiresAt: o.expires_at * 1000 }));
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
    const [ens, names, fit, jobs, indexed] = await Promise.all([
      this.ensRecords(members),
      this.nameStates(members),
      this.fitnessMap(members),
      Promise.all(members.map((m) => this.jobOnEns(m.label))),
      this.indexedStats(),
    ]);
    const byLabel = new Map(members.map((m) => [m.label, m]));
    const stats = rollUpStats(
      members.map((m) => ({ label: m.label, parent: m.row.parent, own: indexed.get(fullName(m.label)) ?? this.deskStats(m.label) })),
    );
    const tile = (m: (typeof members)[number], i: number): FleetAgent => {
      const status: FleetStatus = m.status === 'pruned' ? 'pruned' : m.status === 'spawning' ? 'spawning' : belowBar(m) ? 'probation' : 'active';
      const n = names.get(m.label);
      const leaseNote = n?.state === 'left to expire' && n.endsAt ? ` Its name is left to expire at ${new Date(n.endsAt).toISOString().slice(11, 16)} UTC.` : '';
      const house = houseIdentity(fullName(m.label), { job: jobs[i] ?? null, stats: stats.get(m.label) ?? this.deskStats(m.label) });
      return {
        name: fullName(m.label),
        ...(house ? { house } : {}),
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
        ...this.evoFields(m.label, fit.get(m.label)?.fitness),
        ...(this.addrs.has(m.label) ? { address: this.addrs.get(m.label)! } : {}),
        ...(m.registry && !/^0x0{40}$/i.test(m.registry.resolver) ? { resolver: m.registry.resolver as Hex } : m.row.resolver ? { resolver: m.row.resolver as Hex } : {}),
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
      rule: `The desk and its departments (closing, targets, versus, markets) are permanent. Each department has fixed jobs and writes each worker's job on its ENS name. ${this.evoSettings().on ? `Every ${this.evoSettings().intervalMin} minutes` : 'At each review'} the workers are ranked by the money they made from people; at equal money, the one more people ignored (offers nobody took) ranks lower. The lowest worker at least ${this.evoSettings().minAgeMin} minutes old is pruned: its offers are cancelled, its funds go back to its department and its name is unregistered. A mutant of the best worker is born on the same job at once, with exactly one trait changed (its model, its edge, its sleep or its thesis), so no job is ever empty.`,
      evolution: this.evolutionState(),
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

  /** D84, admin: every row with its wallet address, for the move to new resolvers (POST /admin/names/migrate-resolvers). */
  async migrationRows(): Promise<Array<{ label: string; parent: string | null; status: string; step: string; resolver: string | null; address: Hex | null }>> {
    const rows = this.rows();
    await this.loadWallets(rows).catch(() => undefined);
    return rows.map((r) => ({ label: r.label, parent: r.parent, status: r.status, step: r.step, resolver: r.resolver, address: this.addrs.get(r.label) ?? null }));
  }

  /** D84, admin: the name moved to a new resolver on chain; later steps (records, charter edits, jobs) use it. */
  setResolver(label: string, resolver: Hex): boolean {
    if (!this.row(label)) return false;
    this.sql.exec('UPDATE agents SET resolver = ? WHERE label = ?', resolver, label);
    this.nameStateCache = null;
    this.fleetCache = null;
    return true;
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

/**
 * The desk and its departments post little themselves; their record is their own plus everything below them
 * (a department's workers, the desk's whole house), so the cards show the department's book, not zeros.
 */
export function rollUpStats(rows: Array<{ label: string; parent: string | null; own: DeskStats }>): Map<string, DeskStats> {
  const out = new Map<string, DeskStats>();
  const kids = new Map<string, string[]>();
  for (const r of rows) if (r.parent) kids.set(r.parent, [...(kids.get(r.parent) ?? []), r.label]);
  const byLabel = new Map(rows.map((r) => [r.label, r]));
  const total = (label: string, seen: Set<string>): DeskStats => {
    const hit = out.get(label);
    if (hit) return hit;
    const own = byLabel.get(label)!.own;
    let posted = own.posted;
    let taken = own.taken;
    let net = BigInt(own.net);
    seen.add(label);
    for (const k of kids.get(label) ?? []) {
      if (seen.has(k)) continue;
      const t = total(k, seen);
      posted += t.posted;
      taken += t.taken;
      net += BigInt(t.net);
    }
    const sum = { posted, taken, net: net.toString() };
    out.set(label, sum);
    return sum;
  };
  for (const r of rows) total(r.label, new Set());
  return out;
}
