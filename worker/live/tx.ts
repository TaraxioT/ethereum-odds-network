// Server-side sender for keys the Worker holds (test users now; S4 agents reuse it).
// `sendAs(env, keyIndex, calls)` runs the calls one after another from the key at
// HD index `keyIndex`, inside a Durable Object named after that key, so sends
// from one key never race each other's nonces. Each call is sized with
// eth_estimateGas (plus 20%), retried on nonce races, and waited for.

import { DurableObject } from 'cloudflare:workers';
import {
  BaseError,
  decodeErrorResult,
  encodeFunctionData,
  maxUint256,
  type Abi,
  type Account,
  type Hex as ViemHex,
} from 'viem';
import { erc20Abi, ensRecordHookAbi, oddsBookAbi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import type { Hex } from '../../core/types';
import { derivedAccount, publicClient, walletClient } from './clients';

export interface Call {
  to: Hex;
  data: Hex;
  /** Wei, as a decimal string. */
  value?: string;
  /** Short name for logs and errors, e.g. "approve" or "take". */
  label?: string;
}

export interface SentTx {
  label: string;
  hash: Hex;
  blockNumber: string;
  gasUsed: string;
}

/** A call the chain refused (estimate or receipt). `reason` is the decoded custom error when known. */
export class TxError extends Error {
  constructor(
    readonly label: string,
    readonly reason: string,
    readonly hash?: Hex,
  ) {
    super(`${label} failed: ${reason}${hash ? ` (tx ${hash})` : ''}`);
  }
}

const KNOWN_ABIS: Abi[] = [oddsBookAbi as Abi, erc20Abi as Abi, ensRecordHookAbi as Abi];

/** Best-effort readable reason from a viem error: a decoded custom error name, else viem's short message. */
export function revertReason(err: unknown): string {
  if (err instanceof BaseError) {
    let data: ViemHex | undefined;
    err.walk((e) => {
      const d = (e as { data?: unknown }).data;
      if (typeof d === 'string' && d.startsWith('0x') && d.length >= 10) data = d as ViemHex;
      else if (d && typeof d === 'object' && typeof (d as { data?: unknown }).data === 'string') data = (d as { data: ViemHex }).data;
      return false;
    });
    if (data) {
      for (const abi of KNOWN_ABIS) {
        try {
          return decodeErrorResult({ abi, data }).errorName;
        } catch {
          /* try the next ABI */
        }
      }
    }
    return err.shortMessage;
  }
  return err instanceof Error ? err.message : String(err);
}

const isNonceRace = (msg: string) => /nonce|replacement|underpriced|already known/i.test(msg);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Send `calls` in order from `account`, waiting for each receipt. Throws TxError on the first failure. */
export async function sendCalls(env: Env, account: Account, calls: Call[]): Promise<SentTx[]> {
  const pc = publicClient(env);
  const wc = walletClient(env, account);
  const out: SentTx[] = [];
  for (const call of calls) {
    const label = call.label ?? 'tx';
    const value = call.value ? BigInt(call.value) : undefined;
    let hash: Hex | undefined;
    for (let attempt = 1; !hash; attempt++) {
      try {
        const gas = await pc.estimateGas({ account, to: call.to, data: call.data, ...(value ? { value } : {}) });
        const nonce = await pc.getTransactionCount({ address: account.address, blockTag: 'pending' });
        hash = await wc.sendTransaction({ account, to: call.to, data: call.data, gas: (gas * 12n) / 10n, nonce, chain: wc.chain, ...(value ? { value } : {}) });
      } catch (err) {
        const reason = revertReason(err);
        if (attempt < 5 && isNonceRace(reason)) {
          await sleep(attempt * 1_500);
          continue;
        }
        throw new TxError(label, reason);
      }
    }
    const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000, pollingInterval: 2_000 });
    if (receipt.status !== 'success') throw new TxError(label, 'reverted', hash);
    out.push({ label, hash, blockNumber: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString() });
  }
  return out;
}

/** Calls to approve OddsBook for USDC (max, once) if `owner`'s allowance is below `amount`. */
export async function approvalCalls(env: Env, owner: Hex, amount: bigint): Promise<Call[]> {
  if (amount <= 0n) return [];
  const allowance = await publicClient(env).readContract({
    address: SEPOLIA.usdc,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [owner, SEPOLIA.oddsBook],
  });
  if (allowance >= amount) return [];
  return [
    {
      to: SEPOLIA.usdc,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [SEPOLIA.oddsBook, maxUint256] }),
      label: 'approve',
    },
  ];
}

/** Serialises sends per key. One instance per key, named `key:<index>`. */
export class TxSender extends DurableObject<Env> {
  private queue: Promise<unknown> = Promise.resolve();

  /** Send from the derived key at `keyIndex`. Calls from one key run strictly one after another. */
  send(keyIndex: number, calls: Call[]): Promise<SentTx[]> {
    const run = this.queue.then(() => sendCalls(this.env, derivedAccount(this.env, keyIndex), calls));
    this.queue = run.catch(() => undefined);
    return run;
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

/** Send `calls` from the Worker-held key at `keyIndex`. Errors come back as TxError-shaped messages. */
export async function sendAs(env: Env, keyIndex: number, calls: Call[]): Promise<SentTx[]> {
  return env.TX_SENDER.getByName(`key:${keyIndex}`).send(keyIndex, calls);
}
