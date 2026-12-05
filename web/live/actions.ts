// useActions(): every write the board makes (post, take, cancel, side bet, claim).
// Fixtures mode and test-login sessions get their answer straight from the Worker
// (for test users the Worker sends from their Privy server wallet, gas sponsored).
// A Privy session in DATA=live gets { sign } back: the embedded wallet sends each
// step sponsored with no pop-up, and the hash goes to POST /api/tx, whose answer has
// the same shape as the direct path. Callers never see which path ran; they see
// TxProgress phases through `onProgress` (decision D50).

import { useCallback } from 'react';
import type { LiveTxResponse, SignRequest } from '../../core/api';
import type { Hex } from '../../core/types';
import { postJson } from '../lib/api';
import type { OnProgress } from './progress';
import { useWallet } from './wallet';

type SignAnswer = { ok: true; sign: SignRequest };

const isSign = (v: unknown): v is SignAnswer => typeof v === 'object' && v !== null && 'sign' in v;

/** The transaction hash an answer carries, if any. */
const hashOf = (v: unknown): Hex | undefined => {
  const h = v && typeof v === 'object' ? (v as { txHash?: unknown }).txHash : undefined;
  return typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h) ? (h as Hex) : undefined;
};

export function useActions() {
  const { api } = useWallet();
  /**
   * POST a live write, reporting progress: "preparing" while the Worker plans it, then
   * each step's phases. `label` names the action in the progress strip ("Take the bet").
   */
  const post = useCallback(
    async <T,>(url: string, body: unknown, onProgress?: OnProgress, label = 'Sending'): Promise<T> => {
      onProgress?.({ phase: 'preparing', step: 1, total: 1, label });
      // While the Worker plans (and, for test users, sends) the action.
      const waiting = setTimeout(() => onProgress?.({ phase: 'sponsoring', step: 1, total: 1, label }), 600);
      let res: T | SignAnswer;
      try {
        res = await postJson<T | SignAnswer>(url, body);
      } finally {
        clearTimeout(waiting);
      }
      if (!isSign(res)) {
        const txHash = hashOf(res);
        onProgress?.({ phase: 'confirmed', step: 1, total: 1, label, ...(txHash ? { txHash } : {}) });
        return res;
      }
      if (!api) throw new Error('your wallet is not ready yet');
      const { sign } = res;
      let last: { step: number; total: number; label: string } = { step: 1, total: 1, label };
      const { hash, stepHashes } = await api.send(sign, (p) => {
        last = p;
        // The final confirmation comes after the Worker has read the transaction.
        onProgress?.(p.phase === 'confirmed' && p.step === p.total ? { ...p, phase: 'mining' } : p);
      });
      const swapHash = sign.swap ? stepHashes[0] : undefined;
      const out = await postJson<T & LiveTxResponse>('/api/tx', { action: sign.action, hash, ...(swapHash ? { swapHash, swap: sign.swap } : {}) });
      onProgress?.({ phase: 'confirmed', step: last.total, total: last.total, label: last.label, txHash: hash });
      return out;
    },
    [api],
  );
  return { post, api };
}
