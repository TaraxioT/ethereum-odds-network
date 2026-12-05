// Money actions show their progress on the button itself: preparing, signing,
// sponsoring, submitted, mining, confirmed or failed (core/grid.ts TxProgress).
// No modals and no wallet pop-ups. The button keeps its outcome aria-label and
// data-action; data-state carries the phase, and a light line along its foot
// draws further at each phase.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { TxPhase, TxProgress } from '../../core/grid';

const PHASE_WORD: Record<TxPhase, string> = {
  preparing: 'Preparing',
  signing: 'Signing',
  sponsoring: 'Sponsoring',
  submitted: 'Sent',
  mining: 'In a block soon',
  confirmed: 'Done',
  failed: 'Failed',
};

const PHASE_AT: Record<TxPhase, number> = {
  preparing: 0.14,
  signing: 0.34,
  sponsoring: 0.5,
  submitted: 0.64,
  mining: 0.82,
  confirmed: 1,
  failed: 1,
};

export type Report = (p: TxProgress) => void;

/** One money action's progress. `report` is handed to useActions().post. */
export function useTxProgress() {
  const [progress, setProgress] = useState<TxProgress | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const report = useCallback<Report>((p) => {
    clearTimeout(timer.current);
    setProgress(p);
    if (p.phase === 'confirmed' || p.phase === 'failed') timer.current = setTimeout(() => setProgress(null), p.phase === 'failed' ? 5_000 : 2_000);
  }, []);
  const fail = useCallback((error: string) => report({ phase: 'failed', step: 1, total: 1, label: 'Not sent', error }), [report]);
  const busy = progress !== null && progress.phase !== 'confirmed' && progress.phase !== 'failed';
  return { progress, report, fail, busy };
}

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
  const busy = phase !== undefined && phase !== 'confirmed' && phase !== 'failed';
  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  return (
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
          <span className="tx-phase">{PHASE_WORD[progress.phase]}</span>
          <span className="tx-label">{progress.phase === 'failed' && progress.error ? progress.error : progress.label}</span>
          {progress.total > 1 && (
            <span className="tx-step num">
              {progress.step}/{progress.total}
            </span>
          )}
        </span>
      )}
      <i className="tx-line" aria-hidden="true" />
    </button>
  );
}
