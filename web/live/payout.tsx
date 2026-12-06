// The winnings in the token the winner's ENS name prefers (ENSIP-31
// payment-preference), on a won bet (DATA=live). OddsBook paid USDC at
// settlement; when the name prefers ETH, POST /api/bets/:id/payout swaps the
// payout USDC -> ETH on Uniswap, so the button says what it does: "Convert to
// ETH" (D70). For USDC it only claims anything OddsBook still holds: "Claim
// USDC". Test users: the Worker sends; Privy: the browser sends the steps,
// sponsored and with no pop-up, then reports the hashes.

import { useEffect, useState } from 'react';
import type { PaymentPreferenceResponse, PayoutResponse, SignStep } from '../../core/api';
import { etherscanTx } from '../../core/explorer';
import { CHAIN } from '../../core/chain';
import { formatUsd } from '../../core/money';
import type { Hex } from '../../core/types';
import { announce } from '../components/Announcer';
import { ApiError, getJson, postJson } from '../lib/api';
import { TxStrip, buttonState, isRunning, useTxProgress } from './progress';
import { useWallet } from './wallet';
import { useActions } from './actions';

export function paidWords(r: Pick<PayoutResponse, 'payout' | 'token' | 'ethOut' | 'rateLabel' | 'name'>): string {
  return r.token === 'ETH' && r.ethOut
    ? `Paid ${formatUsd(r.payout)} as ${r.ethOut} ETH, the token ${r.name} prefers (${r.rateLabel ?? 'testnet rate'}).`
    : `Paid ${formatUsd(r.payout)} in USDC, the token ${r.name} prefers.`;
}

/**
 * The winner's payout. `held` is what OddsBook still holds for them (claimable): when it is 0 and the
 * name prefers USDC, the payout already went out at settlement, so there is nothing to claim.
 */
export function ClaimPayout({ betId, name, paid, held }: { betId: string; name: string; paid: bigint; held: bigint | null }) {
  const { api, config } = useWallet();
  const [pref, setPref] = useState<PaymentPreferenceResponse | null>(null);
  const [result, setResult] = useState<PayoutResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const tx = useTxProgress();

  useEffect(() => {
    void getJson<PaymentPreferenceResponse>('/api/me/payment-preference')
      .then(setPref)
      .catch(() => undefined);
  }, []);

  const token = pref?.token === 'ETH' ? 'ETH' : 'USDC';
  // Only ETH really swaps; USDC was paid at settlement and this collects anything still held.
  const verb = token === 'ETH' ? 'Convert to ETH' : 'Claim USDC';

  async function claim() {
    setBusy(true);
    const label = verb;
    try {
      tx.onProgress({ phase: 'preparing', step: 1, total: 1, label });
      let r = await postJson<PayoutResponse>(`/api/bets/${betId}/payout`, {});
      if (r.steps && r.steps.length > 0) {
        if (!api) throw new Error('your wallet is not ready yet');
        const hashes: Hex[] = await api.sendSteps(config?.chainId ?? CHAIN.chainId, r.steps, tx.onProgress);
        r = await postJson<PayoutResponse>(`/api/bets/${betId}/payout`, { hashes, ...(r.ethOut ? { ethOut: r.ethOut } : {}) });
      }
      const last = r.txHashes.at(-1);
      tx.onProgress({ phase: 'confirmed', step: 1, total: 1, label, ...(last ? { txHash: last } : {}) });
      setResult(r);
      announce(paidWords(r));
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, label);
      announce(`Not paid out: ${why}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div className="claim-payout panel" data-state="paid">
        <p>{paidWords(result)}</p>
        {result.txHashes.length > 0 && (
          <p className="small">
            {result.txHashes.map((h, i) => (
              <a key={h} href={etherscanTx(h)} target="_blank" rel="noreferrer" className="num" aria-label={`Open transaction ${i + 1} on Etherscan`}>
                {h.slice(0, 10)}…{' '}
              </a>
            ))}
          </p>
        )}
      </div>
    );
  }

  if (token === 'USDC' && held === 0n && pref) {
    return (
      <div className="claim-payout panel" data-state="paid">
        <p>
          You won. <b className="num money">{formatUsd(paid)}</b> went to <b>{name}</b> in USDC at settlement; nothing left to claim.
        </p>
      </div>
    );
  }

  return (
    <div className="claim-payout panel" data-state={busy ? 'busy' : buttonState(tx.progress) === 'failed' ? 'failed' : 'ready'}>
      <p>
        You won. Your name <b>{name}</b> asks to be paid in <b>{token}</b>
        {pref?.source === 'default' ? ' (the default)' : ''}.
      </p>
      <button
        type="button"
        className="btn"
        data-action="claim-payout"
        data-state={tx.progress?.phase ?? (busy ? 'busy' : 'ready')}
        disabled={busy || isRunning(tx.progress) || !pref}
        aria-busy={busy || isRunning(tx.progress)}
        aria-label={token === 'ETH' ? `Convert your winnings from ${betId} to ETH on Uniswap, the token your name prefers` : `Claim your winnings from ${betId} in USDC, the token your name prefers`}
        onClick={claim}
      >
        {busy ? (token === 'ETH' ? 'Converting…' : 'Claiming…') : verb}
      </button>
      <TxStrip progress={tx.progress} action="claim" />
    </div>
  );
}

/** A side bettor's payout or refund on a settled (or refunded) bet: OddsBook's claimSide, sent like any other write. */
export function ClaimSide({ betId, owed, refund, onClaimed }: { betId: string; owed: bigint; refund: boolean; onClaimed: () => void }) {
  const actions = useActions();
  const tx = useTxProgress();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Hex | null | undefined>(undefined);
  const what = refund ? 'side-bet refund' : 'side-bet winnings';
  const label = `Claim ${formatUsd(owed)}`;

  async function claim() {
    setBusy(true);
    try {
      const r = await actions.post<{ txHash?: Hex }>('/api/claim', { betId }, tx.onProgress, label);
      setDone(r?.txHash ?? null);
      announce(`Claimed ${formatUsd(owed)} ${what} from ${betId}.`);
      onClaimed();
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, label);
      announce(`Not claimed: ${why}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  if (done !== undefined) {
    return (
      <div className="claim-payout panel" data-state="paid" data-action-result="claim-side">
        <p>
          Claimed <b className="num money">{formatUsd(owed)}</b> {what}.{' '}
          {done && (
            <a href={etherscanTx(done)} target="_blank" rel="noreferrer" className="num" aria-label="Open the claim transaction on Etherscan">
              {done.slice(0, 10)}…
            </a>
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="claim-payout panel" data-state={busy ? 'busy' : buttonState(tx.progress) === 'failed' ? 'failed' : 'ready'}>
      <p>
        {refund ? 'Your side bet comes back: ' : 'Your side bet won: '}
        <b className="num money">{formatUsd(owed)}</b> is waiting for you.
      </p>
      <button
        type="button"
        className="btn"
        data-action="claim-side"
        data-state={tx.progress?.phase ?? (busy ? 'busy' : 'ready')}
        disabled={busy || isRunning(tx.progress)}
        aria-busy={busy || isRunning(tx.progress)}
        aria-label={`Claim your ${formatUsd(owed)} ${what} from ${betId} in USDC`}
        onClick={() => void claim()}
      >
        {busy ? 'Claiming…' : label}
      </button>
      <TxStrip progress={tx.progress} action="claim" />
    </div>
  );
}

/** "Paid in": the signed-in person's ENSIP-31 payment-preference on their own name, USDC or ETH on Sepolia. */
export function PaidIn({ name }: { name: string }) {
  const { api, config } = useWallet();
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
      const r = await postJson<PaymentPreferenceResponse & { txHash?: Hex; steps?: SignStep[] }>('/api/me/payment-preference', { token });
      let hash = r.txHash;
      // D63: the network no longer holds record rights on your name; your own wallet writes it (sponsored, no pop-up).
      if (r.steps?.length) {
        if (!api) throw new Error('your wallet is not ready yet');
        hash = (await api.sendSteps(config?.chainId ?? CHAIN.chainId, r.steps)).at(-1);
      }
      setPref({ ...pref, token, ...(r.source ? { source: r.source } : {}), ...(r.raw ? { raw: r.raw } : {}) });
      announce(`${name} now asks to be paid in ${token}: payment-preference written to ENS${hash ? ` (${hash.slice(0, 10)}…)` : ''}. Stakes and winnings follow it.`);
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
        Your ENS name's <code>payment-preference</code> record (ENSIP-31). Your stakes are paid in it when your wallet holds enough, and your winnings are paid out in it.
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
