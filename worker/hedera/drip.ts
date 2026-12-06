// The one-time HBAR a person gets for gas on Hedera testnet (D89). Hedera has no gas sponsorship, so the desk account
// (HEDERA_DESK_KEY) sends 2 HBAR, enough for about five takes. The first HBAR sent to a new address also creates its
// Hedera account. HederaDesk.drip makes sure each person gets it once. Never logs keys.
import { createWalletClient, http, parseEther, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { HEDERA } from '../../core/hedera';
import { hbarBalance, pub, short } from './chain';

export const DRIP_HBAR = 2;
/** A player who already has this much needs no drip. */
export const ENOUGH_HBAR = 1;
/** The desk stops paying new players when it would drop under this (it also pays for the owner's buttons). */
export const DESK_FLOOR_HBAR = 5;
/** Creating a Hedera account on the first transfer costs more gas than a plain transfer; the relay can't always estimate it. */
const NEW_ACCOUNT_GAS = 800_000n;

export type DripResult =
  | { ok: true; sent: boolean; tx: string | null; reason?: 'already' | 'has-hbar' }
  | { ok: false; error: string };

export async function dripTo(deskKey: string, to: Hex): Promise<DripResult> {
  const desk = HEDERA.desk;
  if (!desk) return { ok: false, error: 'the desk account is not set up' };
  try {
    if ((await hbarBalance(to)) >= ENOUGH_HBAR) return { ok: true, sent: false, tx: null, reason: 'has-hbar' };
    const account = privateKeyToAccount((deskKey.startsWith('0x') ? deskKey : `0x${deskKey}`) as Hex);
    if (account.address.toLowerCase() !== desk.address.toLowerCase()) return { ok: false, error: 'HEDERA_DESK_KEY is not the key of the desk account' };
    const left = await hbarBalance(account.address);
    if (left - DRIP_HBAR < DESK_FLOOR_HBAR) return { ok: false, error: `the desk is low on HBAR (${left.toFixed(1)} left), so new players get none for now. Get some at https://portal.hedera.com/faucet` };
    const value = parseEther(String(DRIP_HBAR));
    let gas = NEW_ACCOUNT_GAS;
    try {
      gas = ((await pub.estimateGas({ account: account.address, to, value })) * 115n) / 100n;
    } catch {
      // keep the fixed limit
    }
    const wallet = createWalletClient({ account, chain: hederaTestnet, transport: http(HEDERA.rpc) });
    const hash = await wallet.sendTransaction({ to, value, gas, gasPrice: await pub.getGasPrice(), type: 'legacy' });
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 60_000, pollingInterval: 2_000 });
    if (r.status !== 'success') return { ok: false, error: `the HBAR transfer failed (${hash})` };
    return { ok: true, sent: true, tx: hash };
  } catch (e) {
    return { ok: false, error: short(e) };
  }
}
