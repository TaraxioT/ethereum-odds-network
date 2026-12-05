// The button is the quote: "Stake $2 to win $7", in amber (the other side).
// As a link it opens the offer; as a button it takes it.

import { Link } from 'react-router';
import type { TxPhase } from '../../core/grid';
import { formatUsd } from '../../core/money';

interface Common {
  stake: bigint;
  win: bigint;
  /** The full outcome sentence for assistive tech and automation. */
  label: string;
  size?: 'md' | 'lg';
  state?: 'ready' | 'busy' | 'done' | 'blocked' | 'failed';
  /** The money action's TxPhase once it starts; data-state then shows the phase itself. */
  phase?: TxPhase;
}

type Props = Common & ({ to: string; action?: string; onClick?: never; disabled?: never } | { to?: never; action: string; onClick: () => void; disabled?: boolean });

export function QuoteButton(props: Props) {
  const { stake, win, label, size = 'md', state = 'ready', phase } = props;
  const running = phase !== undefined && phase !== 'confirmed' && phase !== 'failed';
  const inner = (
    <>
      <span className="qb-stake">
        <span className="qb-word">Stake</span> <b className="num">{formatUsd(stake)}</b>
      </span>
      <span className="qb-to">to win</span>
      <b className="num qb-win">{formatUsd(win)}</b>
    </>
  );
  if (props.to !== undefined) {
    return (
      <Link className="quote-button" data-size={size} data-state={state} data-action={props.action ?? 'open-offer'} to={props.to} aria-label={label}>
        {inner}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className="quote-button"
      data-size={size}
      data-state={phase ?? state}
      data-action={props.action}
      aria-label={label}
      disabled={props.disabled || state === 'busy' || running}
      aria-busy={state === 'busy' || running}
      onClick={props.onClick}
    >
      {inner}
    </button>
  );
}
