// useActions(): every write the board makes (post, take, cancel, side bet, claim).
// Fixtures mode and test-login sessions get their answer straight from the Worker.
// A Privy session in DATA=live gets { sign } back: the embedded wallet signs it
// (approval first if needed), and the hash goes to POST /api/tx, whose answer has
// the same shape as the direct path. Callers never see which path ran.

import { useCallback } from 'react';
import type { LiveTxResponse, SignRequest } from '../../core/api';
import { announce } from '../components/Announcer';
import { postJson } from '../lib/api';
import { useWallet } from './wallet';

type SignAnswer = { ok: true; sign: SignRequest };

const isSign = (v: unknown): v is SignAnswer => typeof v === 'object' && v !== null && 'sign' in v;

export function useActions() {
  const { api } = useWallet();
  const post = useCallback(
    async <T,>(url: string, body: unknown): Promise<T> => {
      const res = await postJson<T | SignAnswer>(url, body);
      if (!isSign(res)) return res;
      if (!api) throw new Error('your wallet is not ready yet');
      announce('Confirm the transaction in your wallet.', 'info');
      const hash = await api.send(res.sign);
      announce(`Sent ${hash.slice(0, 10)}…; waiting for Sepolia.`, 'info');
      return postJson<T & LiveTxResponse>('/api/tx', { action: res.sign.action, hash });
    },
    [api],
  );
  return { post };
}
