// A money action's button (D59): FILLED, never outlined. It shows the real
// TxProgress of the wallet layer (web/live/progress.tsx, D50, Plan 08 C) on the
// button itself: CHECKING, SIGNING, REQUESTING GAS, SENT · 4s, WAITING FOR A
// BLOCK, CONFIRMED, or FAILED, and under it the phase's detail: the user
// operation, the transaction (an Etherscan link), the block and the gas the
// sponsor paid, or the reason it failed. No modals and no wallet pop-ups. The
// button keeps its outcome aria-label and data-action; data-state carries the
// phase, and a light line along its foot draws further at each phase. After
// `confirmed`, `heldLabel` keeps a visible state ("Opening the Arena") until the
// caller moves on.

import type { CSSProperties, ReactNode } from 'react';
import type { TxPhase, TxProgress } from '../../core/grid';
import { PhaseDetail, isRunning, useButtonWords } from '../live/progress';

export { useTxProgress } from '../live/progress';
/** One action's progress handle (progress, onProgress, fail, reset, running). */
export type TxHandle = ReturnType<typeof import('../live/progress').useTxProgress>;
export type { OnProgress } from '../live/progress';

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
  const phaseWords = useButtonWords(progress);
  const words = !progress ? null : phase === 'confirmed' && heldLabel ? heldLabel : phaseWords;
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
      {progress && (
        <span className="tx-foot" data-state={progress.phase} role="status">
          <PhaseDetail progress={progress} />
        </span>
      )}
    </span>
  );
}
