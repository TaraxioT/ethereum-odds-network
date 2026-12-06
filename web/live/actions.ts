// useActions(): every write the board makes (post, take, cancel, side bet, claim).
// Fixtures mode answers straight away. In DATA=live a test-login session's write is
// sent by the Worker from their Privy server wallet, gas sponsored, and the answer
// is streamed (NDJSON): each real phase of the send as it happens (checking, signing,
// requesting gas, sent with the user-operation hash, waiting for a block with the
// transaction hash, confirmed with the block and the gas the sponsor paid), then the
// result. A Privy session in DATA=live gets { sign } back: the embedded wallet sends
// each step sponsored with no pop-up and reports its own phases, and the hash goes to
// POST /api/tx, whose answer has the same shape as the direct path. Callers never see
// which path ran; they see TxProgress phases through `onProgress` (D50, Plan 08 C).

import { useCallback } from 'react';
import type { LiveTxResponse, SignRequest } from '../../core/api';
import type { Hex } from '../../core/types';
import { postJson } from '../lib/api';
import { postTx } from '../lib/ndjson';
import type { OnProgress, TxProgress } from './progress';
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
   * POST a write, reporting progress: "preparing" at once, then each real phase the Worker
   * or the wallet reports. `label` names the action in the progress strip ("Take the bet").
   */
  const post = useCallback(
    async <T,>(url: string, body: unknown, onProgress?: OnProgress, label = 'Sending'): Promise<T> => {
      onProgress?.({ phase: 'preparing', step: 1, total: 1, label });
      // The Worker's own phases (one user operation, so one step), in our words for the action.
      let last: TxProgress | null = null;
      const res = await postTx<T | SignAnswer>(url, body, (p) => {
        last = { ...p, step: 1, total: 1, label };
        onProgress?.(last);
      });
      if (!isSign(res)) {
        const txHash = hashOf(res) ?? (last as TxProgress | null)?.txHash;
        // Keep what the confirmed phase carried (block, gas paid) and finish.
        onProgress?.({ ...((last as TxProgress | null) ?? {}), phase: 'confirmed', step: 1, total: 1, label, ...(txHash ? { txHash } : {}) });
        return res;
      }
      if (!api) throw new Error('your wallet is not ready yet');
      const { sign } = res;
      let final: TxProgress | null = null;
      const { hash, stepHashes } = await api.send(sign, (p) => {
        if (p.phase === 'confirmed' && p.step === p.total) final = p;
        onProgress?.(p);
      });
      const swapHash = sign.swap ? stepHashes[0] : undefined;
      const out = await postJson<T & LiveTxResponse>('/api/tx', { action: sign.action, hash, ...(swapHash ? { swapHash, swap: sign.swap } : {}) });
      const done = final as TxProgress | null;
      onProgress?.({ ...(done ?? { step: 1, total: 1, label }), phase: 'confirmed', txHash: hash });
      return out;
    },
    [api],
  );
  return { post, api };
}
