// The tokens object: API tokens (stored as SHA-256 only) and people's own agents.
// One instance ("main"). An owner is the signed-in person's address; each owner
// has at most one agent, numbered by a counter that never reuses a number, and
// the agent's wallet is the Privy server wallet `user-agent-<n>` (decision D50).

import { DurableObject } from 'cloudflare:workers';
import { getAddress } from 'viem';
import type { Hex } from '../../core/types';
import { publicClient } from '../live/clients';
import { ensureWallet, findWallet, userAgentLabel } from '../wallets';
import { stateName } from '../../core/chain';

/** Has this address sent a transaction or holds ETH? (A wallet someone already uses.) */
async function walletUsed(env: Env, address: Hex): Promise<boolean> {
  try {
    const pc = publicClient(env);
    const [nonce, balance] = await Promise.all([pc.getTransactionCount({ address }), pc.getBalance({ address })]);
    return nonce > 0 || balance > 0n;
  } catch {
    return false; // RPC down: same as before this check
  }
}

export const TOKENS_NAME = stateName('main');
/** Write last_used at most this often per token. */
const TOUCH_EVERY = 60_000;
/** At most this many live tokens per owner. */
export const MAX_TOKENS = 10;

export interface TokenInfo {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

/** Who a valid token acts for. */
export interface TokenOwner {
  tokenId: string;
  /** The owner's address (lowercase): the session party's address. */
  owner: string;
  /** The owner's name when the token was issued. */
  ownerName: string;
}

/** A person's own agent (live mode): its name label, counter and wallet. */
export interface UserAgentRow {
  n: number;
  /** Its Privy server wallet's label (worker/wallets). */
  wallet: string;
  owner: string;
  ownerName: string;
  label: string;
  address: Hex;
  createdAt: number;
}

type TokenRow = {
  id: string;
  hash: string;
  owner: string;
  owner_name: string;
  label: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
};

type AgentRow = { n: number; owner: string; owner_name: string; label: string; address: string; created_at: number };

const tokenInfo = (r: TokenRow): TokenInfo => ({ id: r.id, label: r.label, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at });

const agentInfo = (r: AgentRow): UserAgentRow => ({
  n: r.n,
  wallet: userAgentLabel(r.n),
  owner: r.owner,
  ownerName: r.owner_name,
  label: r.label,
  address: (r.address ? getAddress(r.address) : r.address) as Hex,
  createdAt: r.created_at,
});

export class Tokens extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS tokens (
          id TEXT PRIMARY KEY,
          hash TEXT NOT NULL UNIQUE,
          owner TEXT NOT NULL,
          owner_name TEXT NOT NULL,
          label TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER,
          revoked_at INTEGER
        )
      `);
      this.ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS tokens_owner ON tokens (owner)');
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS agents (
          n INTEGER PRIMARY KEY AUTOINCREMENT,
          owner TEXT NOT NULL UNIQUE,
          owner_name TEXT NOT NULL,
          label TEXT NOT NULL UNIQUE,
          address TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        )
      `);
    });
  }

  // ---- tokens ----------------------------------------------------------------

  /** Store a new token's hash for `owner`. Fails when the owner already has MAX_TOKENS live tokens. */
  issue(input: { id: string; hash: string; owner: string; ownerName: string; label: string }): TokenInfo | { error: string } {
    const owner = input.owner.toLowerCase();
    const live = this.ctx.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM tokens WHERE owner = ? AND revoked_at IS NULL', owner).one().n;
    if (live >= MAX_TOKENS) return { error: `you have ${live} live tokens; revoke one first` };
    const now = Date.now();
    this.ctx.storage.sql.exec(
      'INSERT INTO tokens (id, hash, owner, owner_name, label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      input.id,
      input.hash,
      owner,
      input.ownerName,
      input.label,
      now,
    );
    return { id: input.id, label: input.label, createdAt: now, lastUsedAt: null, revokedAt: null };
  }

  /** The owner of a live token with this hash, or null. Records the use. */
  lookup(hash: string): TokenOwner | null {
    const r = this.ctx.storage.sql.exec<TokenRow>('SELECT * FROM tokens WHERE hash = ?', hash).toArray()[0];
    if (!r || r.revoked_at !== null) return null;
    const now = Date.now();
    if (r.last_used_at === null || now - r.last_used_at > TOUCH_EVERY) {
      this.ctx.storage.sql.exec('UPDATE tokens SET last_used_at = ? WHERE id = ?', now, r.id);
    }
    return { tokenId: r.id, owner: r.owner, ownerName: r.owner_name };
  }

  list(owner: string): TokenInfo[] {
    return this.ctx.storage.sql
      .exec<TokenRow>('SELECT * FROM tokens WHERE owner = ? ORDER BY created_at DESC', owner.toLowerCase())
      .toArray()
      .map(tokenInfo);
  }

  /** Revoke one of `owner`'s tokens. Null when there is no such token for this owner. */
  revoke(owner: string, id: string): TokenInfo | null {
    const r = this.ctx.storage.sql.exec<TokenRow>('SELECT * FROM tokens WHERE id = ? AND owner = ?', id, owner.toLowerCase()).toArray()[0];
    if (!r) return null;
    if (r.revoked_at === null) this.ctx.storage.sql.exec('UPDATE tokens SET revoked_at = ? WHERE id = ?', Date.now(), id);
    return tokenInfo(this.ctx.storage.sql.exec<TokenRow>('SELECT * FROM tokens WHERE id = ?', id).one());
  }

  // ---- people's agents (live) ------------------------------------------------

  agentOf(owner: string): UserAgentRow | null {
    const r = this.ctx.storage.sql.exec<AgentRow>("SELECT * FROM agents WHERE owner = ? AND address != ''", owner.toLowerCase()).toArray()[0];
    return r ? agentInfo(r) : null;
  }

  agentByLabel(label: string): UserAgentRow | null {
    const r = this.ctx.storage.sql.exec<AgentRow>("SELECT * FROM agents WHERE label = ? AND address != ''", label).toArray()[0];
    return r ? agentInfo(r) : null;
  }

  agents(): UserAgentRow[] {
    return this.ctx.storage.sql.exec<AgentRow>("SELECT * FROM agents WHERE address != '' ORDER BY n").toArray().map(agentInfo);
  }

  /**
   * Give `owner` an agent called `label`: the next counter value and the Privy server wallet
   * `user-agent-<n>`, whose policy lets USDC go back only to the owner. Returns the existing
   * agent if the owner has one.
   */
  async claim(owner: string, ownerName: string, label: string): Promise<{ agent: UserAgentRow; created: boolean } | { error: string }> {
    const o = owner.toLowerCase();
    const mine = this.agentOf(o);
    if (mine) return { agent: mine, created: false };
    if (this.agentByLabel(label)) return { error: `${label} is taken` };
    // A claim in flight (row without an address yet) for this owner or label.
    if (this.ctx.storage.sql.exec('SELECT 1 FROM agents WHERE owner = ? OR label = ?', o, label).toArray().length > 0) return { error: 'a claim is already in progress; try again in a moment' };
    // Never hand out a wallet with history on chain (another deployment, or local dev, used that
    // number): skip to the next number. The counter never goes back.
    for (let tries = 0; tries < 100; tries++) {
      const row = this.ctx.storage.sql
        .exec<AgentRow>('INSERT INTO agents (owner, owner_name, label, created_at) VALUES (?, ?, ?, ?) RETURNING *', o, ownerName, label, Date.now())
        .one();
      let address: Hex;
      try {
        // A wallet with this number already exists (an earlier parent's state, D60): it is bound to another
        // person, so skip the number without touching its policy.
        if (this.env.DATA === 'live' && (await findWallet(this.env, userAgentLabel(row.n)))) {
          this.ctx.storage.sql.exec('DELETE FROM agents WHERE n = ?', row.n);
          continue;
        }
        // A fresh Privy server wallet per number; its policy lets USDC go back only to the owner (D50).
        address = (await ensureWallet(this.env, userAgentLabel(row.n), 'user-agent', { owner: getAddress(o) as Hex })).address;
      } catch (err) {
        this.ctx.storage.sql.exec('DELETE FROM agents WHERE n = ?', row.n);
        return { error: err instanceof Error ? err.message : String(err) };
      }
      if (this.env.DATA === 'live' && (await walletUsed(this.env, address))) {
        this.ctx.storage.sql.exec('DELETE FROM agents WHERE n = ?', row.n);
        continue;
      }
      this.ctx.storage.sql.exec('UPDATE agents SET address = ? WHERE n = ?', address.toLowerCase(), row.n);
      return { agent: agentInfo({ ...row, address: address.toLowerCase() }), created: true };
    }
    return { error: 'no fresh agent wallet available; try again' };
  }

  /** Point agent n at a new wallet address (the D50 migration). Returns the old address. */
  setAgentAddress(n: number, address: Hex): string | null {
    const r = this.ctx.storage.sql.exec<AgentRow>('SELECT * FROM agents WHERE n = ?', n).toArray()[0];
    if (!r) return null;
    this.ctx.storage.sql.exec('UPDATE agents SET address = ? WHERE n = ?', address.toLowerCase(), n);
    return r.address;
  }

  /** Undo a claim whose name could not be reserved (the counter value is not reused). */
  release(n: number): void {
    this.ctx.storage.sql.exec('DELETE FROM agents WHERE n = ?', n);
  }
}
