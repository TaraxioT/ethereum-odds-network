// Shapes shared by every sender (Call, SentTx, TxError), readable revert reasons,
// the USDC approval helper, and `sendCalls` for the one plain key the Worker still
// holds: the relayer (names, records, keeper). Every other wallet is a Privy server
// wallet with sponsored gas (worker/wallets, decision D50). `sendCalls` sizes each
// call with eth_estimateGas (plus 20%), retries nonce races, and waits for it.

import { encodeFunctionData, maxUint256, type Account } from 'viem';
import { erc20Abi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import type { Hex } from '../../core/types';
import { publicClient, walletClient } from './clients';

import { revertReason, TxError, type Call, type SentTx } from './txshapes';

export { revertReason, TxError, type Call, type SentTx } from './txshapes';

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
        const floor = call.minGas ? BigInt(call.minGas) : 0n;
        const limit = (gas * 12n) / 10n > floor ? (gas * 12n) / 10n : floor;
        hash = await wc.sendTransaction({ account, to: call.to, data: call.data, gas: limit, nonce, chain: wc.chain, ...(value ? { value } : {}) });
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
