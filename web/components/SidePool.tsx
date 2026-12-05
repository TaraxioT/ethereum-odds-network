// The crowd's side bets on a live bet: how much is on yes (the offerer's side,
// cyan) and on no (amber), who is in, and buttons to join. Closes halfway
// through the bet. Money only: the lean is drawn, never written as a percentage.

import { useState } from 'react';
import { shortName } from '../../core/describe';
import { formatUsd } from '../../core/money';
import type { SidePool as Pool } from '../../core/types';
import { leanShare } from '../lib/bets';
import { formatLeft } from '../lib/time';
import { EnsName } from './EnsName';

const AMOUNTS = [1, 2, 5];

export interface SidePoolProps {
  pool: Pool | null;
  /** Who each side is, for labels. */
  yesName: string;
  noName: string;
  closesAt: number;
  now: number;
  /** null when betting is not possible (closed, in the bet, settled); the reason is shown. */
  blocked?: string | null;
  /** Set when the bet can never have side bets (touch and big-move on-chain): the reason, shown instead of the buttons. */
  noSideBets?: string | null;
  busy?: boolean;
  onSideBet?: (side: 'yes' | 'no', dollars: number) => void;
  compact?: boolean;
}

export function SidePool({ pool, yesName, noName, closesAt, now, blocked, noSideBets, busy, onSideBet, compact }: SidePoolProps) {
  const [amount, setAmount] = useState(1);
  const share = leanShare(pool);
  const open = !noSideBets && !blocked && now < closesAt;
  const state = noSideBets ? 'no-side-bets' : blocked ? 'closed' : open ? 'open' : 'closed';
  const entries = pool?.entries ?? [];
  return (
    <section className="side-pool" data-state={state} aria-label="Side pool">
      <header className="sp-head">
        <h3>Side pool</h3>
        <span className="sp-close num">{noSideBets ? 'none on this bet' : now < closesAt ? `closes in ${formatLeft(closesAt - now)}` : 'closed'}</span>
      </header>
      <div className="sp-totals">
        <span className="sp-side" data-side="yes">
          <b className="num">{formatUsd(pool?.yesTotal ?? '0')}</b> on yes
          <small>with {shortName(yesName)}</small>
        </span>
        <span className="sp-side" data-side="no">
          <b className="num">{formatUsd(pool?.noTotal ?? '0')}</b> on no
          <small>with {shortName(noName)}</small>
        </span>
      </div>
      <div className="sp-lean" style={{ ['--lean' as string]: share }} aria-hidden="true">
        <i className="sp-yes" />
        <i className="sp-no" />
      </div>
      {!compact && entries.length > 0 && (
        <ol className="sp-entries">
          {[...entries]
            .reverse()
            .slice(0, 6)
            .map((e, i) => (
              <li key={`${e.party.ensName}-${e.at}-${i}`} data-side={e.side}>
                <EnsName name={e.party.ensName} />
                <span className="num">{formatUsd(e.amount)}</span>
                <span>on {e.side}</span>
              </li>
            ))}
        </ol>
      )}
      {noSideBets ? (
        <p className="sp-blocked" data-state="no-side-bets" role="note">
          {noSideBets}
        </p>
      ) : onSideBet && (
        <div className="sp-act">
          {open ? (
            <>
              <div className="chips" role="group" aria-label="Side bet amount">
                {AMOUNTS.map((a) => (
                  <button key={a} type="button" className="chip" aria-pressed={a === amount} data-action="side-amount" aria-label={`Side-bet amount ${formatUsd(BigInt(a) * 1_000_000n)}`} onClick={() => setAmount(a)}>
                    <span className="num">${a}</span>
                  </button>
                ))}
              </div>
              <div className="sp-buttons">
                <button type="button" className="btn" data-tone="yes" data-action="side-bet" data-side="yes" disabled={busy} aria-label={`Side-bet $${amount} on yes, with ${yesName}`} onClick={() => onSideBet('yes', amount)}>
                  Side-bet <b className="num">${amount}</b> on yes
                </button>
                <button type="button" className="btn" data-tone="no" data-action="side-bet" data-side="no" disabled={busy} aria-label={`Side-bet $${amount} on no, with ${noName}`} onClick={() => onSideBet('no', amount)}>
                  Side-bet <b className="num">${amount}</b> on no
                </button>
              </div>
            </>
          ) : (
            <p className="sp-blocked">{blocked ?? 'Side bets closed halfway through the bet.'}</p>
          )}
        </div>
      )}
    </section>
  );
}
