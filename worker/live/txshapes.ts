// Shapes shared by every sender (Call, SentTx, TxError) and readable revert reasons.
// No Worker types here, so Node scripts can use it too.

import { BaseError, decodeErrorResult, type Abi, type Hex as ViemHex } from 'viem';
import { erc20Abi, ensRecordHookAbi, oddsBookAbi } from '../../core/abi';
import type { Hex } from '../../core/types';

export interface Call {
  to: Hex;
  data: Hex;
  /** Wei, as a decimal string. */
  value?: string;
  /** Short name for logs and errors, e.g. "approve" or "take". */
  label?: string;
  /**
   * Relayer sends only: the least gas to send with, whatever eth_estimateGas says. For calls whose work sits in a
   * try/catch (the record hook's writes), where a low estimate would let the write fail silently. Decimal string.
   */
  minGas?: string;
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
