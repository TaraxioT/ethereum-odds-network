// Progress of one money action as a state, never as a wallet pop-up (decision D50).
// Gas is sponsored and the embedded wallet signs without a modal, so the only thing
// a person sees is the button and this strip moving through the phases of
// core/grid.ts TxPhase: preparing -> signing -> sponsoring -> submitted (user
// operation sent, no hash yet) -> mining (hash known, Etherscan link) -> confirmed,
// or failed with a readable reason. Multi-step actions (swap, approve, act) show
// "step n of total". Every phase change is announced once through aria-live.

import { useCallback, useRef, useState } from 'react';
import type { TxPhase, TxProgress } from '../../core/grid';
import { announce } from '../components/Announcer';

export type { TxPhase, TxProgress };
export type OnProgress = (p: TxProgress) => void;

const ETHERSCAN = 'https://sepolia.etherscan.io/tx/';

/** Plain words for each phase, as the strip and the announcer say them. */
export const PHASE_WORDS: Record<TxPhase, string> = {
  preparing: 'Preparing',
  signing: 'Signing in your wallet',
  sponsoring: 'Gas covered by the network',
  submitted: 'Sent, waiting for a block',
  mining: 'In a block soon',
  confirmed: 'Confirmed',
  failed: 'Failed',
};

/** Phases during which the action's button is busy. */
export const isRunning = (p: TxProgress | null): boolean => p !== null && p.phase !== 'confirmed' && p.phase !== 'failed';

/** The QuoteButton / action button state for a progress value. */
export function buttonState(p: TxProgress | null): 'ready' | 'busy' | 'done' | 'failed' {
  if (!p) return 'ready';
  if (p.phase === 'confirmed') return 'done';
  if (p.phase === 'failed') return 'failed';
  return 'busy';
}

/**
 * One action's progress. `onProgress` is handed to the wallet layer; `fail` records a
 * refusal that happened before any transaction (e.g. the Worker said "not enough USDC").
 * Re-running the action starts again from "preparing" (that is the retry).
 */
export function useTxProgress() {
  const [progress, setProgress] = useState<TxProgress | null>(null);
  const last = useRef<string>('');
  const onProgress = useCallback((p: TxProgress) => {
    setProgress(p);
    const key = `${p.step}/${p.total}:${p.phase}`;
    if (key === last.current) return;
    last.current = key;
    if (p.phase === 'failed' || p.phase === 'confirmed') return; // the caller announces the outcome
    const step = p.total > 1 ? `Step ${p.step} of ${p.total}, ${p.label}: ` : `${p.label}: `;
    announce(`${step}${PHASE_WORDS[p.phase].toLowerCase()}.`, 'info');
  }, []);
  const fail = useCallback((error: string, label = 'Not sent') => {
    last.current = '';
    setProgress((cur) => ({ step: cur?.step ?? 1, total: cur?.total ?? 1, label: cur?.label ?? label, ...(cur?.txHash ? { txHash: cur.txHash } : {}), phase: 'failed', error }));
  }, []);
  const reset = useCallback(() => {
    last.current = '';
    setProgress(null);
  }, []);
  return { progress, onProgress, fail, reset, running: isRunning(progress) };
}

/** The strip under an action button: step, phase, Etherscan link, or the failure reason. */
export function TxStrip({ progress, action }: { progress: TxProgress | null; action: string }) {
  if (!progress) return null;
  const { phase, step, total, label, txHash, error } = progress;
  return (
    <div className="tx-strip" data-tx={action} data-state={phase} data-step={step} data-total={total} role="status" aria-label={`${label}: ${PHASE_WORDS[phase]}`}>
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
        <span className="tx-phase">{phase === 'failed' && error ? `Failed: ${error}` : PHASE_WORDS[phase]}</span>
        {txHash && (
          <a className="tx-link num" href={`${ETHERSCAN}${txHash}`} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open transaction ${txHash.slice(0, 10)} on Etherscan`}>
            {txHash.slice(0, 10)}…
          </a>
        )}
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
