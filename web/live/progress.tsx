// Progress of one money action as a state, never as a wallet pop-up (D50, Plan 08 C).
// Gas is sponsored and the wallet signs without a modal, so what a person sees is the
// button and this strip moving through the real phases of core/grid.ts TxPhase:
//
//   phase       button               strip
//   preparing   CHECKING             Checking it against the contract
//   signing     SIGNING              Your wallet signs. No pop-up.
//   sponsoring  REQUESTING GAS       Asking the sponsor to pay the gas
//   submitted   SENT · 4s            With the bundler · op 0x3fa2…
//   mining      WAITING FOR A BLOCK  Tx 0xab12… (Etherscan link)
//   confirmed   CONFIRMED            Block 12,278,907 · gas 0.00003 ETH paid by the sponsor
//   failed      FAILED               the reason
//
// Each phase is reported when it really happens: by the Worker's sender (streamed) or
// by the browser wallet. Multi-step actions (swap, approve, act) show "step n of total".
// Every phase is one Wire line that changes in place; the caller's outcome replaces it.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { etherscanTx } from '../../core/explorer';
import type { TxPhase, TxProgress } from '../../core/grid';
import { formatEth } from '../../core/money';
import { announce, type Tone } from '../components/Announcer';

export type { TxPhase, TxProgress };
export type OnProgress = (p: TxProgress) => void;

/** The button's words for each phase (Michroma, upper case on screen). */
export const PHASE_WORDS: Record<TxPhase, string> = {
  preparing: 'Checking',
  signing: 'Signing',
  sponsoring: 'Requesting gas',
  submitted: 'Sent',
  mining: 'Waiting for a block',
  confirmed: 'Confirmed',
  failed: 'Failed',
};

/** "0x3fa2…" */
export const shortHash = (h: string) => `${h.slice(0, 6)}…`;

/** "12,278,907" */
export const blockText = (n: string) => Number(n).toLocaleString('en-US');

/** The strip's plain line for a phase, without links (the Wire and screen readers read this). */
export function phaseLine(p: TxProgress): string {
  switch (p.phase) {
    case 'preparing':
      return 'Checking it against the contract';
    case 'signing':
      return 'Your wallet signs. No pop-up.';
    case 'sponsoring':
      return 'Asking the sponsor to pay the gas';
    case 'submitted':
      return p.userOpHash ? `With the bundler · op ${shortHash(p.userOpHash)}` : 'With the bundler';
    case 'mining':
      return p.txHash ? `Tx ${shortHash(p.txHash)}, waiting for a block` : 'Waiting for a block';
    case 'confirmed':
      return confirmedLine(p) ?? 'Confirmed';
    case 'failed':
      return p.error ? `Failed: ${p.error}` : 'Failed';
  }
}

/** "Block 12,278,907 · gas 0.00003 ETH paid by the sponsor", from what the confirmed phase carried. */
function confirmedLine(p: TxProgress): string | null {
  const parts = [p.blockNumber ? `Block ${blockText(p.blockNumber)}` : null, p.gasPaid && p.gasPaid !== '0' ? `gas ${formatEth(p.gasPaid)} ETH paid by the sponsor` : null].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/** Phases during which the action's button is busy. */
export const isRunning = (p: TxProgress | null): boolean => p !== null && p.phase !== 'confirmed' && p.phase !== 'failed';

/** The QuoteButton / action button state for a progress value. */
export function buttonState(p: TxProgress | null): 'ready' | 'busy' | 'done' | 'failed' {
  if (!p) return 'ready';
  if (p.phase === 'confirmed') return 'done';
  if (p.phase === 'failed') return 'failed';
  return 'busy';
}

/** Seconds since `since`, ticking once a second while `on`. */
export function useSeconds(since: number | undefined, on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [on, since]);
  return since === undefined ? 0 : Math.max(0, Math.floor((now - since) / 1_000));
}

let slots = 0;

/**
 * One action's progress. `onProgress` is handed to the wallet layer; `fail` records a
 * refusal that happened before any transaction (e.g. the Worker said "not enough USDC").
 * `done` writes the outcome as the Wire line the progress was using, with the block and
 * transaction when there were any. Re-running the action starts again from "preparing".
 * `progress.at` is when the current phase began on this device (for "SENT · 4s").
 */
export function useTxProgress() {
  const [progress, setProgress] = useState<TxProgress | null>(null);
  const latest = useRef<TxProgress | null>(null);
  const last = useRef<string>('');
  const slot = useRef(`tx-${++slots}`);
  const onProgress = useCallback((p: TxProgress) => {
    const key = `${p.step}/${p.total}:${p.phase}`;
    const fresh = key !== last.current;
    // A new run (preparing after a finished one) takes a new Wire line.
    if (p.phase === 'preparing' && (latest.current?.phase === 'confirmed' || latest.current?.phase === 'failed')) slot.current = `tx-${++slots}`;
    const next: TxProgress = { ...latest.current, ...p, at: fresh ? Date.now() : (latest.current?.at ?? Date.now()) };
    // A phase never carries the previous one's failure.
    if (p.phase !== 'failed') delete next.error;
    latest.current = next;
    setProgress(next);
    if (!fresh) return;
    last.current = key;
    if (p.phase === 'failed' || p.phase === 'confirmed') return; // the caller writes the outcome
    const step = p.total > 1 ? `Step ${p.step} of ${p.total}, ${p.label}` : p.label;
    announce(`${step}: ${phaseLine(next)}`, 'info', { slot: slot.current, ...(next.txHash ? { txHash: next.txHash } : {}) });
  }, []);
  const fail = useCallback((error: string, label = 'Not sent') => {
    last.current = '';
    setProgress((cur) => {
      const next: TxProgress = { step: cur?.step ?? 1, total: cur?.total ?? 1, label: cur?.label ?? label, ...(cur?.txHash ? { txHash: cur.txHash } : {}), phase: 'failed', error, at: Date.now() };
      latest.current = next;
      return next;
    });
  }, []);
  const reset = useCallback(() => {
    last.current = '';
    latest.current = null;
    setProgress(null);
  }, []);
  /** The outcome on the Wire, in place of the progress line: "You took targets' odds · block 12,278,907", tx linked. */
  const done = useCallback((message: string, tone: Tone = 'ok') => {
    const p = latest.current;
    const block = tone === 'ok' && p?.blockNumber ? ` · block ${blockText(p.blockNumber)}` : '';
    announce(block ? `${message.replace(/\.$/, '')}${block}` : message, tone, { slot: slot.current, ...(p?.txHash ? { txHash: p.txHash } : {}) });
  }, []);
  return { progress, onProgress, fail, reset, done, running: isRunning(progress) };
}

/** The phase detail under a button or in the strip, with Etherscan links for the hashes. */
export function PhaseDetail({ progress }: { progress: TxProgress }): ReactNode {
  const { phase, txHash, userOpHash, error } = progress;
  if (phase === 'failed') return <span className="tx-why">{error ?? 'Failed'}</span>;
  if (phase === 'submitted') return <span className="tx-detail">{userOpHash ? `With the bundler · op ${shortHash(userOpHash)}` : 'With the bundler'}</span>;
  if (phase === 'mining' && txHash) {
    return (
      <a className="tx-link num" href={etherscanTx(txHash)} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open transaction ${txHash.slice(0, 10)} on Etherscan`}>
        Tx {shortHash(txHash)}
      </a>
    );
  }
  if (phase === 'confirmed') {
    const line = confirmedLine(progress);
    return (
      <>
        {line && <span className="tx-detail">{line}</span>}
        {txHash && (
          <a className="tx-link num" href={etherscanTx(txHash)} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open transaction ${txHash.slice(0, 10)} on Etherscan`}>
            Tx {shortHash(txHash)}
          </a>
        )}
      </>
    );
  }
  return <span className="tx-detail">{phaseLine(progress)}</span>;
}

/** The button's words for a phase: "SENT · 4s" counts while the bundler has it. */
export function useButtonWords(progress: TxProgress | null): string | null {
  const secs = useSeconds(progress?.at, progress?.phase === 'submitted');
  if (!progress) return null;
  return progress.phase === 'submitted' ? `${PHASE_WORDS.submitted} · ${secs}s` : PHASE_WORDS[progress.phase];
}

/** The strip under a multi-step form's button: step, phase, the detail and its links, or the failure reason. */
export function TxStrip({ progress, action }: { progress: TxProgress | null; action: string }) {
  const words = useButtonWords(progress);
  if (!progress) return null;
  const { phase, step, total, label } = progress;
  return (
    <div className="tx-strip" data-tx={action} data-state={phase} data-step={step} data-total={total} role="status" aria-label={`${label}: ${phaseLine(progress)}`}>
      <ol className="tx-phases" aria-hidden="true">
        {(['signing', 'sponsoring', 'submitted', 'mining', 'confirmed'] as const).map((ph) => (
          <li key={ph} data-state={phaseState(phase, ph)} />
        ))}
      </ol>
      <span className="tx-words">
        {total > 1 && (
          <span className="tx-step num">
            {step}/{total}
          </span>
        )}
        <span className="tx-label">{label}</span>
        <span className="tx-phase">{words}</span>
        <PhaseDetail progress={progress} />
      </span>
    </div>
  );
}

const ORDER: TxPhase[] = ['preparing', 'signing', 'sponsoring', 'submitted', 'mining', 'confirmed'];
function phaseState(current: TxPhase, ph: TxPhase): 'done' | 'active' | 'todo' | 'failed' {
  if (current === 'failed') return 'failed';
  const a = ORDER.indexOf(current);
  const b = ORDER.indexOf(ph);
  return b < a || current === 'confirmed' ? 'done' : b === a ? 'active' : 'todo';
}
