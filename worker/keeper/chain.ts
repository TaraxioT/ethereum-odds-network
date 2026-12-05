// Sepolia clients for the keeper and a serialized "simulate, estimate +20%, send, wait" helper.
// Signs with RELAYER_PRIVATE_KEY. Never logs keys or the RPC URL.

import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  http,
  type Hex,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { oddsBookAbi } from '../../core/abi';
import { bookFor } from '../../core/chain';
import { DEFAULT_SEPOLIA_RPC } from '../health';

/** Gas buffer over eth_estimateGas: never send below the estimate (the settle gas floor needs it). */
export const GAS_BUFFER_PCT = 20n;

export type BookWrite =
  | { functionName: 'settle'; args: readonly [bigint, Hex] }
  | { functionName: 'expireOffer'; args: readonly [bigint] };

export interface SendResult {
  txHash: Hex;
  gasUsed: bigint;
  ok: boolean;
}

export function publicClientFor(env: Pick<Env, 'SEPOLIA_RPC_URL'>): PublicClient {
  return createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL || DEFAULT_SEPOLIA_RPC, { timeout: 15_000 }) });
}

/** Short, single-line reason for an error (the custom error name when the contract reverted). */
export function errorReason(err: unknown): string {
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name) return `reverted: ${name}`;
      if (revert.raw) return `reverted: ${revert.raw.slice(0, 10)}`;
      return `reverted: ${revert.reason ?? revert.shortMessage}`;
    }
    return err.shortMessage.split('\n')[0]!.slice(0, 300);
  }
  return String(err instanceof Error ? err.message : err).split('\n')[0]!.slice(0, 300);
}

const isNonceError = (msg: string) => /nonce|replacement|underpriced|already known/i.test(msg);

export class Relayer {
  readonly account: PrivateKeyAccount;
  readonly pub: PublicClient;
  private readonly wallet;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(env: Pick<Env, 'SEPOLIA_RPC_URL' | 'RELAYER_PRIVATE_KEY'>) {
    if (!env.RELAYER_PRIVATE_KEY) throw new Error('RELAYER_PRIVATE_KEY is not set');
    this.account = privateKeyToAccount(env.RELAYER_PRIVATE_KEY as Hex);
    this.pub = publicClientFor(env);
    this.wallet = createWalletClient({
      account: this.account,
      chain: sepolia,
      transport: http(env.SEPOLIA_RPC_URL || DEFAULT_SEPOLIA_RPC, { timeout: 15_000 }),
    });
  }

  /** Run sends one at a time (one sender, one nonce sequence). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Simulate (throws a decoded revert), estimate gas, add GAS_BUFFER_PCT, send and wait for the receipt.
   * Retries nonce races up to 3 times.
   */
  send(call: BookWrite): Promise<SendResult> {
    return this.serial(async () => {
      // Ids from SEPOLIA.firstId up live on OddsBook v2; lower ids on the legacy book (D49).
      const base = { address: bookFor(call.args[0]), abi: oddsBookAbi, account: this.account } as const;
      await this.pub.simulateContract({ ...base, ...call } as Parameters<PublicClient['simulateContract']>[0]);
      const estimate = await this.pub.estimateContractGas({ ...base, ...call } as Parameters<PublicClient['estimateContractGas']>[0]);
      const gas = estimate + (estimate * GAS_BUFFER_PCT) / 100n;
      let lastErr: unknown;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const txHash = await this.wallet.writeContract({ ...base, ...call, gas, chain: sepolia } as Parameters<
            typeof this.wallet.writeContract
          >[0]);
          const receipt = await this.pub.waitForTransactionReceipt({ hash: txHash, timeout: 120_000, pollingInterval: 2_000 });
          return { txHash, gasUsed: receipt.gasUsed, ok: receipt.status === 'success' };
        } catch (err) {
          lastErr = err;
          if (!isNonceError(errorReason(err)) || attempt === 3) throw err;
          await new Promise((r) => setTimeout(r, attempt * 2_000));
        }
      }
      throw lastErr;
    });
  }
}
