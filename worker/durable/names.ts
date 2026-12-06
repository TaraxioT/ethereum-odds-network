// The names object: issues people's ENS names, one at a time, on an alarm.
// One instance ("main") so label picks are unique and relayer sends for names
// never race each other. Each row moves through STEPS; a failed step is retried
// with backoff and resumes where it stopped (every step reads the chain first).

import { DurableObject } from 'cloudflare:workers';
import type { NameProgress } from '../../core/api';
import type { TxProgress } from '../../core/grid';
import type { Hex, PartyKind } from '../../core/types';
import { EVENT_LOG_NAME } from './event-log';
import { pickLabel } from '../names/label';
import { STEPS, fullName, labelTakenOnChain, revokeRelayerRoles, runStep, type IssueStep } from '../names/issue';
import { stateName } from '../../core/chain';
import { relayerAccount } from '../live/clients';
import { TOKENS_NAME } from '../tokens/store';

export const NAMES_NAME = stateName('main');
const MAX_ATTEMPTS = 6;

export type NameStatus = 'pending' | 'ready' | 'failed';

/** A name as /api/me and the forge UI see it. */
export interface NameInfo extends NameProgress {
  kind: PartyKind;
  status: NameStatus;
}

export interface EnsureInput {
  address: Hex;
  /** X handle, if the person signed in with X. */
  handle?: string | null;
  privyId?: string | null;
  /** A wallet the Worker holds (people's agents, test users): the relayer holds the name token. */
  held?: boolean;
  /** A label chosen by the caller (people's agents); refused when taken. Default: picked here. */
  label?: string;
  /** "agent" issues class=Agent (people's agents). Default: person. */
  kind?: PartyKind;
  /** Extra text records written with the resolver (ENSIP-26 agent-context, agent-endpoint[mcp], ...). */
  texts?: Record<string, string>;
  /** Data records written with the resolver (ENSIP-28 accounts and consent, ENSIP-31 payment preference). */
  data?: Record<string, Hex>;
}

type Row = {
  address: string;
  label: string;
  kind: string;
  privy_id: string | null;
  key_index: number | null;
  status: string;
  step: string;
  resolver: string | null;
  error: string | null;
  attempts: number;
  drip_tx: string | null;
  no_drip: number;
  txs: string;
  created_at: number;
  updated_at: number;
  texts: string | null;
  data: string | null;
};

function info(r: Row): NameInfo {
  const idx = r.step === 'done' ? STEPS.length : Math.max(0, STEPS.indexOf(r.step as IssueStep));
  return {
    label: r.label,
    name: fullName(r.label),
    address: r.address as Hex,
    kind: r.kind as PartyKind,
    status: r.status as NameStatus,
    step: r.step,
    done: idx,
    steps: STEPS.length,
    resolver: (r.resolver as Hex | null) ?? null,
    error: r.error,
    txs: JSON.parse(r.txs) as Hex[],
    progress: progressOf(r.status as NameStatus, idx, r.step, (JSON.parse(r.txs) as Hex[]).at(-1), r.error),
  };
}

/** Plain words for each issuing step, as the progress line shows it. */
export const STEP_LABELS: Record<IssueStep, string> = {
  resolver: 'Deploying its own resolver',
  role: 'Letting settlements write its record',
  register: 'Registering the name',
  link: 'Linking it to the record hook',
  grants: 'Giving its own wallet its record-edit roles',
  endpoints: 'Its own wallet writing its MCP and A2A endpoints',
  revoke: 'Handing the record rights to the name',
  gas: 'Sending a little gas',
};

/** Name issuance as one TxProgress (core/grid.ts): states, never wallet pop-ups. */
export function progressOf(status: NameStatus, done: number, step: string, txHash: Hex | undefined, error: string | null): TxProgress {
  const total = STEPS.length;
  if (status === 'ready') return { phase: 'confirmed', step: total, total, label: 'Name ready', ...(txHash ? { txHash } : {}) };
  if (status === 'failed') return { phase: 'failed', step: Math.min(done + 1, total), total, label: STEP_LABELS[step as IssueStep] ?? 'Issuing the name', error: error ?? 'failed' };
  return {
    phase: done === 0 && !txHash ? 'preparing' : 'mining',
    step: Math.min(done + 1, total),
    total,
    label: STEP_LABELS[step as IssueStep] ?? 'Issuing the name',
    ...(txHash ? { txHash } : {}),
  };
}

export class Names extends DurableObject<Env> {
  private running = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS names (
          address TEXT PRIMARY KEY,
          label TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL DEFAULT 'person',
          privy_id TEXT,
          key_index INTEGER,
          status TEXT NOT NULL,
          step TEXT NOT NULL,
          resolver TEXT,
          error TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          drip_tx TEXT,
          no_drip INTEGER NOT NULL DEFAULT 0,
          txs TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS names_privy ON names (privy_id)');
      const cols = this.ctx.storage.sql.exec<{ name: string }>('PRAGMA table_info(names)').toArray();
      if (!cols.some((c) => c.name === 'texts')) this.ctx.storage.sql.exec('ALTER TABLE names ADD COLUMN texts TEXT');
      if (!cols.some((c) => c.name === 'data')) this.ctx.storage.sql.exec('ALTER TABLE names ADD COLUMN data TEXT');
    });
  }

  private row(address: string): Row | undefined {
    return this.ctx.storage.sql.exec<Row>('SELECT * FROM names WHERE address = ?', address.toLowerCase()).toArray()[0];
  }

  /** The name for an address, if one was reserved. */
  get(address: Hex): NameInfo | null {
    const r = this.row(address);
    return r ? info(r) : null;
  }

  /** Move a reserved name to a new wallet address (the D50 wallet migration). */
  rekey(from: Hex, to: Hex): boolean {
    if (this.row(to) || !this.row(from)) return false;
    this.ctx.storage.sql.exec('UPDATE names SET address = ? WHERE address = ?', to.toLowerCase(), from.toLowerCase());
    return true;
  }

  /**
   * Admin, test users only: drop the finished (or failed) name reserved for `address` and issue `label` instead.
   * Refused while the old name is still being issued, so its steps can't write over the new row.
   */
  async reissue(input: EnsureInput & { label: string }): Promise<NameInfo> {
    const old = this.row(input.address);
    if (old && old.label !== input.label) {
      if (old.status === 'pending') throw new Error(`${fullName(old.label)} is still being issued; try again when it is done`);
      this.ctx.storage.sql.exec('DELETE FROM names WHERE address = ?', old.address);
    }
    return this.ensure(input);
  }

  /**
   * Admin, D63: hand a finished name's records over: the name's own wallet gets its own keys (payment-preference
   * for a person; context, endpoints and payment-preference for an agent), then the relayer revokes every role
   * it holds on the resolver. For names issued before D63 (maya, leo, priya, noor).
   */
  async handover(label: string): Promise<{ name: string; txs: Hex[] }> {
    const r = this.ctx.storage.sql.exec<Row>('SELECT * FROM names WHERE label = ?', label).toArray()[0];
    if (!r) throw new Error(`no name ${label}`);
    if (r.status !== 'ready' || !r.resolver) throw new Error(`${fullName(label)} is not finished yet`);
    const wallet = await this.walletOf(r);
    const base = { label: r.label, address: r.address as Hex, resolver: r.resolver as Hex, kind: r.kind === 'agent' ? ('agent' as const) : ('person' as const), ...(wallet ? { wallet } : {}) };
    const txs: Hex[] = [];
    try {
      for (const step of ['grants', 'endpoints'] as const) txs.push(...(await runStep(this.env, step, base)).txs);
    } finally {
      // D63: the relayer gives up its roles even when a grant or the endpoints failed (the error still surfaces).
      txs.push(...(await runStep(this.env, 'revoke', base)).txs);
    }
    this.ctx.storage.sql.exec('UPDATE names SET txs = ?, updated_at = ? WHERE address = ?', JSON.stringify([...(JSON.parse(r.txs) as Hex[]), ...txs]), Date.now(), r.address);
    return { name: fullName(label), txs };
  }

  /** The relayer's roles on a name whose issuing failed for good are revoked anyway; a failed revoke is logged, never thrown. */
  private async revokeAfterFailure(r: Row): Promise<void> {
    const row = this.row(r.address) ?? r;
    if (!row.resolver) return;
    try {
      const txs = await revokeRelayerRoles(this.env, row.resolver as Hex, row.label);
      if (txs.length) this.ctx.storage.sql.exec('UPDATE names SET txs = ?, updated_at = ? WHERE address = ?', JSON.stringify([...(JSON.parse(row.txs) as Hex[]), ...txs]), Date.now(), row.address);
    } catch (err) {
      console.error(JSON.stringify({ msg: 'revoke after a failed issue failed', name: fullName(row.label), error: String(err).slice(0, 300) }));
    }
  }

  /** D78: a person's agent's person (agent.<person> -> <person>'s address), who writes its challenge-cap; else null. */
  private ownerOf(r: Row): Hex | null {
    if (r.kind !== 'agent' || !r.label.startsWith('agent.')) return null;
    const person = r.label.slice('agent.'.length);
    const row = this.ctx.storage.sql.exec<{ address: string }>('SELECT address FROM names WHERE label = ? LIMIT 1', person).toArray()[0];
    return row ? (row.address as Hex) : null;
  }

  /** A person's agent's own Privy wallet label (the tokens store keeps it), or null for anyone else. */
  private async walletOf(r: Row): Promise<string | null> {
    if (r.kind !== 'agent') return null;
    const row = await this.env.TOKENS.getByName(TOKENS_NAME).agentByLabel(r.label);
    return row && row.address.toLowerCase() === r.address.toLowerCase() ? row.wallet : null;
  }

  /**
   * Admin: finished people's agents (one `label`, or all) have their OWN wallet rewrite their agent-endpoint records
   * to their own MCP server and A2A card (the `endpoints` step, re-run; it reads first and skips matching records).
   */
  async endpoints(label?: string): Promise<Array<{ name: string; txs: Hex[]; error?: string }>> {
    const rows = this.ctx.storage.sql
      .exec<Row>("SELECT * FROM names WHERE kind = 'agent' AND status = 'ready' ORDER BY created_at")
      .toArray()
      .filter((r) => label === undefined || r.label === label);
    if (label !== undefined && rows.length === 0) throw new Error(`no finished agent name ${label}`);
    const out: Array<{ name: string; txs: Hex[]; error?: string }> = [];
    for (const r of rows) {
      try {
        const wallet = await this.walletOf(r);
        if (!wallet) throw new Error(`no agent wallet on record for ${fullName(r.label)}`);
        const res = await runStep(this.env, 'endpoints', { label: r.label, address: r.address as Hex, resolver: r.resolver as Hex, kind: 'agent', wallet });
        if (res.txs.length) this.ctx.storage.sql.exec('UPDATE names SET txs = ?, updated_at = ? WHERE address = ?', JSON.stringify([...(JSON.parse(r.txs) as Hex[]), ...res.txs]), Date.now(), r.address);
        out.push({ name: fullName(r.label), txs: res.txs });
      } catch (err) {
        out.push({ name: fullName(r.label), txs: [], error: (err instanceof Error ? err.message : String(err)).slice(0, 300) });
      }
    }
    return out;
  }

  /** D84, admin: finished names with what the move to new resolvers needs (POST /admin/names/migrate-resolvers). */
  async migrationRows(): Promise<Array<{ label: string; address: Hex; kind: string; resolver: string | null; held: boolean; wallet: string | null }>> {
    const rows = this.ctx.storage.sql.exec<Row>("SELECT * FROM names WHERE status = 'ready' ORDER BY created_at").toArray();
    const out: Array<{ label: string; address: Hex; kind: string; resolver: string | null; held: boolean; wallet: string | null }> = [];
    for (const r of rows) out.push({ label: r.label, address: r.address as Hex, kind: r.kind, resolver: r.resolver, held: r.key_index !== null, wallet: await this.walletOf(r).catch(() => null) });
    return out;
  }

  /** D84, admin: the name moved to a new resolver on chain. */
  setResolver(label: string, resolver: Hex): boolean {
    const r = this.ctx.storage.sql.exec<Row>('SELECT * FROM names WHERE label = ?', label).toArray()[0];
    if (!r) return false;
    this.ctx.storage.sql.exec('UPDATE names SET resolver = ?, updated_at = ? WHERE address = ?', resolver, Date.now(), r.address);
    return true;
  }

  byLabel(label: string): NameInfo | null {
    const r = this.ctx.storage.sql.exec<Row>('SELECT * FROM names WHERE label = ?', label).toArray()[0];
    return r ? info(r) : null;
  }

  /** Is this stored label free here and on chain? (Reserved words are checked by the caller.) */
  async available(label: string, chain = true): Promise<boolean> {
    if (this.ctx.storage.sql.exec('SELECT 1 FROM names WHERE label = ?', label).toArray().length > 0) return false;
    if (!chain) return true;
    try {
      return !(await labelTakenOnChain(this.env, label));
    } catch {
      return true; // RPC down: the register step re-checks before it registers
    }
  }

  list(): NameInfo[] {
    return this.ctx.storage.sql.exec<Row>('SELECT * FROM names ORDER BY created_at').toArray().map(info);
  }

  /**
   * Reserve a name for `address` (or return the existing one) and start issuing it.
   * The label is chosen here, before any transaction, so the session can carry it at once.
   */
  async ensure(input: EnsureInput): Promise<NameInfo> {
    const existing = this.row(input.address);
    if (existing) {
      if (existing.status === 'failed') {
        // A new sign-in retries a failed issuance from where it stopped.
        this.ctx.storage.sql.exec("UPDATE names SET status = 'pending', attempts = 0, updated_at = ? WHERE address = ?", Date.now(), existing.address);
        await this.ctx.storage.setAlarm(Date.now());
      }
      return info(this.row(input.address)!);
    }
    const taken = async (l: string) => {
      if (this.ctx.storage.sql.exec('SELECT 1 FROM names WHERE label = ?', l).toArray().length > 0) return true;
      try {
        return await labelTakenOnChain(this.env, l);
      } catch {
        return false; // RPC down: the register step re-checks before it registers
      }
    };
    if (input.label !== undefined && (await taken(input.label))) throw new Error(`${fullName(input.label)} is taken`);
    const label = input.label ?? (await pickLabel(input.handle, taken));
    // Another call may have reserved this address while we were reading the chain.
    const raced = this.row(input.address);
    if (raced) return info(raced);
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO names (address, label, kind, privy_id, key_index, status, step, no_drip, created_at, updated_at, texts, data)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
      input.address.toLowerCase(),
      label,
      input.kind ?? 'person',
      input.privyId ?? null,
      input.held ? 1 : null, // key_index: non-null marks a wallet the Worker holds (was the HD index before D50)
      STEPS[0],
      1,
      now,
      now,
      input.texts ? JSON.stringify(input.texts) : null,
      input.data ? JSON.stringify(input.data) : null,
    );
    await this.ctx.storage.setAlarm(now);
    return info(this.row(input.address)!);
  }

  override async alarm(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const pending = this.ctx.storage.sql.exec<Row>("SELECT * FROM names WHERE status = 'pending' ORDER BY created_at").toArray();
      let retryAt: number | null = null;
      for (const r of pending) {
        const wait = await this.issue(r);
        if (wait !== null) retryAt = retryAt === null ? wait : Math.min(retryAt, wait);
      }
      if (retryAt !== null) await this.ctx.storage.setAlarm(retryAt);
    } finally {
      this.running = false;
    }
  }

  /** Run the remaining steps for one row. Returns when to retry, or null when finished or failed for good. */
  private async issue(start: Row): Promise<number | null> {
    let r = start;
    const address = r.address as Hex;
    let stepIdx = Math.max(0, STEPS.indexOf(r.step as IssueStep));
    const wallet = await this.walletOf(r);
    const owner = this.ownerOf(r);
    for (; stepIdx < STEPS.length; stepIdx++) {
      const step = STEPS[stepIdx]!;
      this.ctx.storage.sql.exec('UPDATE names SET step = ?, updated_at = ? WHERE address = ?', step, Date.now(), r.address);
      try {
        const res = await runStep(this.env, step, {
          label: r.label,
          address,
          resolver: (r.resolver as Hex | null) ?? null,
          dripTx: (r.drip_tx as Hex | null) ?? null,
          noDrip: r.no_drip === 1,
          ...(r.key_index !== null ? { holder: relayerAccount(this.env).address } : {}),
          kind: r.kind === 'agent' ? 'agent' : 'person',
          ...(wallet ? { wallet } : {}),
          ...(owner ? { owner } : {}),
          ...(r.texts ? { texts: JSON.parse(r.texts) as Record<string, string> } : {}),
          ...(r.data ? { data: JSON.parse(r.data) as Record<string, Hex> } : {}),
        });
        const txs = [...(JSON.parse(r.txs) as Hex[]), ...res.txs];
        this.ctx.storage.sql.exec(
          'UPDATE names SET resolver = COALESCE(?, resolver), drip_tx = COALESCE(?, drip_tx), txs = ?, error = NULL, updated_at = ? WHERE address = ?',
          res.resolver ?? null,
          res.dripTx ?? null,
          JSON.stringify(txs),
          Date.now(),
          r.address,
        );
        r = this.row(r.address)!;
      } catch (err) {
        const attempts = r.attempts + 1;
        const message = err instanceof Error ? err.message : String(err);
        const failed = attempts >= MAX_ATTEMPTS;
        this.ctx.storage.sql.exec(
          'UPDATE names SET attempts = ?, error = ?, status = ?, updated_at = ? WHERE address = ?',
          attempts,
          message.slice(0, 500),
          failed ? 'failed' : 'pending',
          Date.now(),
          r.address,
        );
        console.error(JSON.stringify({ msg: 'name issue step failed', name: fullName(r.label), step, attempts, error: message.slice(0, 300) }));
        // D63: issuing that died part way must not leave the relayer holding roles on the name's resolver.
        if (failed) await this.revokeAfterFailure(r);
        return failed ? null : Date.now() + 10_000 * attempts;
      }
    }
    this.ctx.storage.sql.exec("UPDATE names SET status = 'ready', step = 'done', updated_at = ? WHERE address = ?", Date.now(), r.address);
    await this.env.EVENT_LOG.getByName(EVENT_LOG_NAME).append('name.issued', {
      name: fullName(r.label),
      address,
      resolver: r.resolver as Hex,
      kind: r.kind === 'agent' ? 'agent' : 'person',
    });
    return null;
  }
}
