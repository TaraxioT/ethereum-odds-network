// A money action's button (D58): FILLED, never outlined. It shows the real
// TxProgress of the wallet layer (web/live/progress.tsx, decision D50) on the
// button itself: preparing, gas covered by the network, submitted, mining
// (with an Etherscan link under it), confirmed, or failed with the reason.
// No modals and no wallet pop-ups. The button keeps its outcome aria-label
// and data-action; data-state carries the phase, and a light line along its
// foot draws further at each phase. After `confirmed`, `heldLabel` keeps a
// visible state ("Opening the Arena") until the caller moves on.

import type { CSSProperties, ReactNode } from 'react';
import type { TxPhase, TxProgress } from '../../core/grid';
import { PHASE_WORDS, isRunning } from '../live/progress';

export { useTxProgress } from '../live/progress';
/** One action's progress handle (progress, onProgress, fail, reset, running). */
export type TxHandle = ReturnType<typeof import('../live/progress').useTxProgress>;
export type { OnProgress } from '../live/progress';

const ETHERSCAN = 'https://sepolia.etherscan.io/tx/';

/** How far the foot line has drawn at each phase. */
const PHASE_AT: Record<TxPhase, number> = {
  preparing: 0.14,
  signing: 0.3,
  sponsoring: 0.46,
  submitted: 0.62,
  mining: 0.8,
  confirmed: 1,
  failed: 1,
};

export interface TxButtonProps {
  progress: TxProgress | null;
  action: string;
  /** The outcome sentence: what happens when pressed. */
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  /** primary (filled cyan), hostile (filled orange), back / fade (the two sides), quiet (secondary). */
  tone?: 'primary' | 'hostile' | 'back' | 'fade' | 'quiet' | 'plain';
  children: ReactNode;
  data?: Record<string, string>;
  /** Shown after `confirmed` until the caller navigates away. */
  heldLabel?: string;
  /** Full-width button (the card's one primary action). */
  block?: boolean;
}

export function TxButton({ progress, action, label, onClick, disabled, className, tone = 'primary', children, data, heldLabel, block }: TxButtonProps) {
  const phase = progress?.phase;
  const busy = isRunning(progress) || (phase === 'confirmed' && !!heldLabel);
  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  const words = !progress ? null : phase === 'failed' ? 'Failed' : phase === 'confirmed' && heldLabel ? heldLabel : PHASE_WORDS[progress.phase];
  return (
    <span className="tx-wrap" data-state={phase ?? 'ready'} data-block={block ? 'true' : undefined}>
      <button
        type="button"
        className={`btn tx-button ${className ?? ''}`}
        data-action={action}
        data-state={phase ?? (disabled ? 'blocked' : 'ready')}
        data-tone={tone === 'plain' ? 'primary' : tone}
        aria-label={label}
        aria-busy={busy}
        disabled={disabled || busy}
        onClick={onClick}
        style={{ ['--p' as string]: phase ? PHASE_AT[phase] : 0 } as CSSProperties}
        {...dataAttrs}
      >
        {progress ? (
          <span className="tx-live">
            {progress.total > 1 && (
              <span className="tx-step num">
                {progress.step}/{progress.total}
              </span>
            )}
            <span className="tx-phase">{words}</span>
          </span>
        ) : (
          <span className="tx-idle">{children}</span>
        )}
        <i className="tx-line" aria-hidden="true" />
      </button>
      {(progress?.txHash || (progress?.phase === 'failed' && progress.error)) && (
        <span className="tx-foot">
          {progress?.phase === 'failed' && progress.error && <span className="tx-why">{progress.error}</span>}
          {progress?.txHash && (
            <a className="tx-link num" href={`${ETHERSCAN}${progress.txHash}`} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open transaction ${progress.txHash.slice(0, 10)} on Etherscan`}>
              {progress.phase === 'confirmed' ? 'Confirmed' : 'Mining'} · {progress.txHash.slice(0, 10)}… on Etherscan
            </a>
          )}
        </span>
      )}
    </span>
  );
}
