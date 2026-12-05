// "Claim" on a won bet (DATA=live): the winnings in the token the winner's ENS
// name prefers (ENSIP-31 payment-preference). OddsBook paid USDC at
// settlement; when the name prefers ETH, POST /api/bets/:id/payout swaps the
// payout USDC -> ETH on Uniswap (test users: the Worker sends; Privy: the
// browser sends the steps, then reports the hashes).

import { useEffect, useState } from 'react';
import type { PaymentPreferenceResponse, PayoutResponse } from '../../core/api';
import { formatUsd } from '../../core/money';
import type { Hex } from '../../core/types';
import { announce } from '../components/Announcer';
import { ApiError, getJson, postJson } from '../lib/api';
import { PaySteps } from './pay';
import { useWallet } from './wallet';

const EXPLORER = 'https://sepolia.etherscan.io/tx/';

export function paidWords(r: Pick<PayoutResponse, 'payout' | 'token' | 'ethOut' | 'rateLabel' | 'name'>): string {
  return r.token === 'ETH' && r.ethOut
    ? `Paid ${formatUsd(r.payout)} as ${r.ethOut} ETH, the token ${r.name} prefers (${r.rateLabel ?? 'testnet rate'}).`
    : `Paid ${formatUsd(r.payout)} in USDC, the token ${r.name} prefers.`;
}

export function ClaimPayout({ betId, name }: { betId: string; name: string }) {
  const { api, config } = useWallet();
  const [pref, setPref] = useState<PaymentPreferenceResponse | null>(null);
  const [result, setResult] = useState<PayoutResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<string[]>([]);
  const [step, setStep] = useState(0);

  useEffect(() => {
    void getJson<PaymentPreferenceResponse>('/api/me/payment-preference')
      .then(setPref)
      .catch(() => undefined);
  }, []);

  const token = pref?.token === 'ETH' ? 'ETH' : 'USDC';

  async function claim() {
    setBusy(true);
    try {
      let r = await postJson<PayoutResponse>(`/api/bets/${betId}/payout`, {});
      if (r.steps && r.steps.length > 0) {
        if (!api) throw new Error('your wallet is not ready yet');
        setSteps(r.steps.map((s) => s.label));
        const hashes: Hex[] = await api.sendSteps(config?.chainId ?? 11155111, r.steps, (n, total, label) => {
          setStep(n);
          announce(`Step ${n} of ${total}: ${label}. Confirm in your wallet.`, 'info');
        });
        r = await postJson<PayoutResponse>(`/api/bets/${betId}/payout`, { hashes, ...(r.ethOut ? { ethOut: r.ethOut } : {}) });
      }
      setResult(r);
      announce(paidWords(r));
    } catch (err) {
      announce(`Not paid out: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
      setStep(0);
    }
  }

  if (result) {
    return (
      <div className="claim-payout panel" data-state="paid" aria-live="polite">
        <p>{paidWords(result)}</p>
        {result.txHashes.length > 0 && (
          <p className="small">
            {result.txHashes.map((h, i) => (
              <a key={h} href={`${EXPLORER}${h}`} target="_blank" rel="noreferrer" className="num" aria-label={`Open transaction ${i + 1} on Etherscan`}>
                {h.slice(0, 10)}…{' '}
              </a>
            ))}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="claim-payout panel" data-state={busy ? 'busy' : 'ready'}>
      <p>
        You won. Your name <b>{name}</b> asks to be paid in <b>{token}</b>
        {pref?.source === 'default' ? ' (the default)' : ''}.
        {token === 'ETH' ? ' Claiming swaps the USDC payout to ETH on Uniswap (testnet rate).' : ''}
      </p>
      {steps.length > 0 && <PaySteps steps={steps} current={step} />}
      <button
        type="button"
        className="btn"
        data-action="claim-payout"
        data-state={busy ? 'busy' : 'ready'}
        disabled={busy || !pref}
        aria-label={`Claim your winnings from ${betId} in ${token}, the token your name prefers`}
        onClick={claim}
      >
        {busy ? 'Claiming…' : `Claim in ${token}`}
      </button>
    </div>
  );
}

/** "Paid in": the signed-in person's ENSIP-31 payment-preference on their own name, USDC or ETH on Sepolia. */
export function PaidIn({ name }: { name: string }) {
  const [pref, setPref] = useState<PaymentPreferenceResponse | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void getJson<PaymentPreferenceResponse>('/api/me/payment-preference')
      .then(setPref)
      .catch(() => undefined);
  }, []);

  async function choose(token: 'USDC' | 'ETH') {
    if (!pref || pref.token === token) return;
    setBusy(true);
    try {
      const r = await postJson<PaymentPreferenceResponse & { txHash: Hex }>('/api/me/payment-preference', { token });
      setPref({ ...pref, token: r.token, source: r.source, raw: r.raw });
      announce(`${name} now asks to be paid in ${r.token}: payment-preference written to ENS (${r.txHash.slice(0, 10)}…). Winnings you claim are swapped on Uniswap.`);
    } catch (err) {
      announce(`Not changed: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="paid-in panel" aria-label="Paid in" data-state={pref ? (pref.canWrite ? 'writable' : 'read-only') : 'loading'}>
      <h3>Paid in</h3>
      <p className="muted small">
        Your ENS name's <code>payment-preference</code> record (ENSIP-31). Bets settle in USDC; when you claim a win, it is swapped to this token on Uniswap.
      </p>
      {pref && (
        <>
          <div className="segmented" role="radiogroup" aria-label="Paid in">
            {(['USDC', 'ETH'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={pref.token === t}
                data-action="paid-in"
                data-token={t}
                disabled={busy || !pref.canWrite}
                aria-label={`Get paid in ${t}${t === 'ETH' ? ' (swapped from USDC on Uniswap)' : ''}`}
                onClick={() => void choose(t)}
              >
                {t}
              </button>
            ))}
          </div>
          {!pref.canWrite && <p className="small muted">Read-only: {pref.why}</p>}
          {pref.source === 'default' && <p className="small muted">Not set yet, so USDC.</p>}
        </>
      )}
    </section>
  );
}
