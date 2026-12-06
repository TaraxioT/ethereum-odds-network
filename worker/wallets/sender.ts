// The per-wallet Durable Object (binding TX_SENDER, class TxSender; one instance per
// wallet, named `wallet:<label>`). It creates the wallet's Privy server wallet and
// policy on first use (send.ts), keeps them in its storage, and runs that wallet's
// sends one after another so two sends never race for the account's user-operation
// nonce. Instances named `payouts:<address>` keep only small notes (worker/live/pay.ts).

import { DurableObject } from 'cloudflare:workers';
import type { Hex } from '../../core/types';
import type { Call, SentTx } from '../live/tx';
import { policyRules, rulesKey, type PolicyKind, type PolicyOptions } from './policies';
import { privy } from './privy';
import { createWallet, credsOf, isLabel, sponsoredSend, type OnProgress, type ServerWallet, type Stored } from './send';

export { privyReason } from './send';
export type { OnProgress, ServerWallet } from './send';

/** One per wallet (and the payout-notes instances). */
export class TxSender extends DurableObject<Env> {
  private queue: Promise<unknown> = Promise.resolve();
  private cached: Stored | null = null;

  private async stored(): Promise<Stored | null> {
    this.cached ??= (await this.ctx.storage.get<Stored>('wallet')) ?? null;
    return this.cached;
  }

  /** Create the wallet on first use; update its policy when the rules change. */
  async ensure(label: string, kind: PolicyKind, opts: PolicyOptions = {}): Promise<ServerWallet> {
    if (!isLabel(label)) throw new Error(`bad wallet label ${label}`);
    const run = this.queue.then(async () => {
      const creds = credsOf(this.env);
      let s = await this.stored();
      const defined = Object.fromEntries(Object.entries(opts).filter(([, v]) => v)) as PolicyOptions;
      if (!s) {
        s = await createWallet(creds, label, kind, defined);
      } else {
        const merged: PolicyOptions = { ...s.opts, ...defined };
        // Children only ever accumulate (a parent keeps paying earlier children it has not retired).
        if (s.opts.children || defined.children) merged.children = [...new Set([...(s.opts.children ?? []), ...(defined.children ?? [])].map((a) => a.toLowerCase() as Hex))];
        // A department's workers' resolvers only ever accumulate too (D74).
        if (s.opts.workerResolvers || defined.workerResolvers)
          merged.workerResolvers = [...new Set([...(s.opts.workerResolvers ?? []), ...(defined.workerResolvers ?? [])].map((a) => a.toLowerCase() as Hex))];
        const rules = policyRules(kind, merged);
        const key = await rulesKey(rules);
        if (key === s.rulesKey && kind === s.kind) return pick(s);
        await privy(creds, { method: 'PATCH', path: `/v1/policies/${s.policyId}`, body: { rules }, signed: true });
        s = { ...s, kind, opts: merged, rulesKey: key };
      }
      await this.ctx.storage.put('wallet', s);
      this.cached = s;
      return pick(s);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The wallet, or null when it was never created. */
  async info(): Promise<ServerWallet | null> {
    const s = await this.stored();
    return s ? pick(s) : null;
  }

  /** Sponsored send; sends from one wallet run strictly one after another. */
  send(calls: Call[], onProgress?: OnProgress): Promise<SentTx[]> {
    const run = this.queue.then(async () => {
      const s = await this.stored();
      if (!s) throw new Error('this wallet has not been created');
      return sponsoredSend(this.env, s, calls, onProgress);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** A signature from the wallet (personal_sign or eth_signTypedData_v4 body). */
  async sign(body: Record<string, unknown>): Promise<Hex> {
    const s = await this.stored();
    if (!s) throw new Error('this wallet has not been created');
    const res = await privy<{ data: { signature: Hex } }>(credsOf(this.env), { method: 'POST', path: `/v1/wallets/${s.walletId}/rpc`, body, signed: true });
    return res.data.signature;
  }

  // Small notes kept with the instance (e.g. which payouts were converted, in `payouts:<address>`).
  async note(key: string): Promise<string | null> {
    return (await this.ctx.storage.get<string>(`note:${key}`)) ?? null;
  }
  async setNote(key: string, value: string): Promise<void> {
    await this.ctx.storage.put(`note:${key}`, value);
  }
  /** Marks `key` pending; false if it already had a note (another request got there first). */
  async claimNote(key: string): Promise<boolean> {
    if ((await this.ctx.storage.get(`note:${key}`)) !== undefined) return false;
    await this.ctx.storage.put(`note:${key}`, 'pending');
    return true;
  }
  async clearNote(key: string): Promise<void> {
    await this.ctx.storage.delete(`note:${key}`);
  }
}

const pick = (s: Stored): ServerWallet => ({ label: s.label, walletId: s.walletId, address: s.address, kind: s.kind });
