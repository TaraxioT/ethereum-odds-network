// Time left to a deadline. Amber glow under five minutes (state, not decoration).

import { formatLeft, useNow } from '../lib/time';

export function Countdown({ deadline, big = false, label }: { deadline: number; big?: boolean; label?: string }) {
  const now = useNow();
  const left = deadline - now;
  const state = left <= 0 ? 'settling' : left < 5 * 60_000 ? 'soon' : 'normal';
  return (
    <time
      className={`countdown num${big ? ' big' : ''}`}
      dateTime={new Date(deadline).toISOString()}
      data-state={state}
      aria-label={label ? `${label}: ${left <= 0 ? 'settling now' : formatLeft(left)}` : undefined}
    >
      {formatLeft(left)}
    </time>
  );
}
