// The only way odds appear: "Stake $2 to win $7". Numbers in Azeret Mono (D59).

import { formatUsd } from '../../core/money';

export function MoneyQuote({ stake, win, size = 'md' }: { stake: bigint | string; win: bigint | string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className="money-quote" data-size={size}>
      <span className="mq-word">Stake</span> <b className="num">{formatUsd(stake)}</b> <span className="mq-word">to win</span>{' '}
      <b className="num">{formatUsd(win)}</b>
    </span>
  );
}
