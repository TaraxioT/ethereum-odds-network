// A money action's button, drawn in the Grid's light. It shows the real
// TxProgress of the wallet layer (web/live/progress.tsx, decision D50) on the
// button itself: preparing, signing, gas covered by the network, sent, in a
// block soon, confirmed or failed, with "step n of total" for multi-step
// actions and an Etherscan link once there is a hash. No modals and no wallet
// pop-ups. The button keeps its outcome aria-label and data-action;
// data-state carries the phase, and a light line along its foot draws further
// at each phase.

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
  signing: 0.34,
  sponsoring: 0.5,
  submitted: 0.64,
  mining: 0.82,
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
  tone?: 'hostile' | 'plain';
  children: ReactNode;
  data?: Record<string, string>;
}

export function TxButton({ progress, action, label, onClick, disabled, className, tone, children, data }: TxButtonProps) {
  const phase = progress?.phase;
  const busy = isRunning(progress);
  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  return (
    <span className="tx-wrap" data-state={phase ?? 'ready'}>
      <button
        type="button"
        className={`tx-button ${className ?? ''}`}
        data-action={action}
        data-state={phase ?? (disabled ? 'blocked' : 'ready')}
        data-tone={tone}
        aria-label={label}
        aria-busy={busy}
        disabled={disabled || busy}
        onClick={onClick}
        style={{ ['--p' as string]: phase ? PHASE_AT[phase] : 0 } as CSSProperties}
        {...dataAttrs}
      >
        <span className="tx-idle">{children}</span>
        {progress && (
          <span className="tx-live" aria-hidden="true">
            {progress.total > 1 && (
              <span className="tx-step num">
                {progress.step}/{progress.total}
              </span>
            )}
            <span className="tx-phase">{progress.phase === 'failed' ? 'Failed' : PHASE_WORDS[progress.phase]}</span>
          </span>
        )}
        <i className="tx-line" aria-hidden="true" />
      </button>
      {progress?.phase === 'failed' && progress.error && <span className="tx-why">{progress.error}</span>}
      {progress?.txHash && (
        <a className="tx-link num" href={`${ETHERSCAN}${progress.txHash}`} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open transaction ${progress.txHash.slice(0, 10)} on Etherscan`}>
          {progress.txHash.slice(0, 10)}…
        </a>
      )}
    </span>
  );
}
