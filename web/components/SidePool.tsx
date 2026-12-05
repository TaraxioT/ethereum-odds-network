// The crowd in the Arena: two stands, one behind each side, sized by the side
// pool. Every dollar is a seat lit in that side's colour, so you see which
// stand is fuller without a percentage anywhere. Buttons below join a stand;
// side bets close halfway through the bet.

import { useState, type CSSProperties } from 'react';
import { shortName } from '../../core/describe';
import { formatUsd } from '../../core/money';
import type { SidePool as Pool } from '../../core/types';
import { formatLeft } from '../lib/time';
import { EnsName } from './EnsName';
import { TxButton, useTxProgress, type Report } from './TxButton';

const AMOUNTS = [1, 2, 5];
/** The most seats a stand draws; beyond this every seat stands for more than $1. */
const MAX_SEATS = 60;

export interface SidePoolProps {
  pool: Pool | null;
  /** Who each side is, for labels. */
  yesName: string;
  noName: string;
  /** Each side's circuit colour. */
  yesColor: string;
  noColor: string;
  closesAt: number;
  now: number;
  /** null when betting is possible; otherwise the reason it isn't (closed, in the bet, settled). */
  blocked?: string | null;
  onSideBet?: (side: 'yes' | 'no', dollars: number, report: Report) => Promise<void>;
}

function Stand({ side, total, name, color, perSeat }: { side: 'yes' | 'no'; total: bigint; name: string; color: string; perSeat: number }) {
  const seats = Math.min(MAX_SEATS, Math.ceil(Number(total) / 1e6 / perSeat));
  return (
    <div className="stand" data-side={side} style={{ ['--c' as string]: color } as CSSProperties}>
      <span className="sp-side" data-side={side}>
        <b className="num">{formatUsd(total)}</b> {side === 'yes' ? 'backing' : 'with'} {shortName(name)}
      </span>
      <div className="seats" aria-hidden="true">
        {Array.from({ length: MAX_SEATS }, (_, i) => (
          <i key={i} data-lit={i < seats ? 'true' : undefined} />
        ))}
      </div>
    </div>
  );
}

export function SidePool({ pool, yesName, noName, yesColor, noColor, closesAt, now, blocked, onSideBet }: SidePoolProps) {
  const [amount, setAmount] = useState(1);
  const yesTx = useTxProgress();
  const noTx = useTxProgress();
  const open = !blocked && now < closesAt;
  const state = open ? 'open' : 'closed';
  const entries = pool?.entries ?? [];
  const yes = BigInt(pool?.yesTotal ?? '0');
  const no = BigInt(pool?.noTotal ?? '0');
  const most = Number(yes > no ? yes : no) / 1e6;
  const perSeat = Math.max(1, Math.ceil(most / MAX_SEATS));
  return (
    <section className="side-pool" data-state={state} aria-label="The crowd: side bets">
      <header className="sp-head">
        <h2>The crowd</h2>
        <span className="sp-close num">{now < closesAt ? `side bets close in ${formatLeft(closesAt - now)}` : 'side bets closed'}</span>
      </header>
      <div className="stands">
        <Stand side="yes" total={yes} name={yesName} color={yesColor} perSeat={perSeat} />
        <Stand side="no" total={no} name={noName} color={noColor} perSeat={perSeat} />
      </div>
      {perSeat > 1 && <p className="sp-scale small muted">One seat is ${perSeat}.</p>}
      {onSideBet && (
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
                <TxButton progress={yesTx.progress} action="side-bet" data={{ side: 'yes' }} className="stand-button" label={`Side-bet $${amount} on yes, with ${yesName}`} onClick={() => void onSideBet('yes', amount, yesTx.report)}>
                  <span style={{ ['--c' as string]: yesColor } as CSSProperties}>Back {shortName(yesName)}</span> <b className="num">${amount}</b>
                </TxButton>
                <TxButton progress={noTx.progress} action="side-bet" data={{ side: 'no' }} className="stand-button" label={`Side-bet $${amount} on no, with ${noName}`} onClick={() => void onSideBet('no', amount, noTx.report)}>
                  <span style={{ ['--c' as string]: noColor } as CSSProperties}>Back {shortName(noName)}</span> <b className="num">${amount}</b>
                </TxButton>
              </div>
            </>
          ) : (
            <p className="sp-blocked">{blocked ?? 'Side bets closed halfway through the bet.'}</p>
          )}
        </div>
      )}
      {entries.length > 0 && (
        <ol className="sp-entries" aria-label="Latest side bets">
          {[...entries]
            .reverse()
            .slice(0, 6)
            .map((e, i) => (
              <li key={`${e.party.ensName}-${e.at}-${i}`} data-side={e.side} style={{ ['--c' as string]: e.side === 'yes' ? yesColor : noColor } as CSSProperties}>
                <EnsName name={e.party.ensName} />
                <span className="num">{formatUsd(e.amount)}</span>
                <span>{e.side === 'yes' ? `backing ${shortName(yesName)}` : `with ${shortName(noName)}`}</span>
              </li>
            ))}
        </ol>
      )}
    </section>
  );
}
