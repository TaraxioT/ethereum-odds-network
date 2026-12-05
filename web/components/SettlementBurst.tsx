// The settlement moment: light bursts from the winner's disc, the disc takes
// its tick, and the line under it says who was paid and what record was
// written to the offerer's ENS name. Static (no motion) under reduced motion.

import type { PersonSummary } from '../../core/api';
import { formatUsd } from '../../core/money';
import type { Party } from '../../core/types';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';

export interface SettlementBurstProps {
  state: 'won' | 'lost' | 'refunded';
  winner: Party | null;
  /** Which side won: yes (the offerer) or no (the taker). */
  side: 'yes' | 'no' | null;
  payout: string;
  offerer: string;
  recordAfter?: string | undefined;
  people: Record<string, PersonSummary>;
}

const RAYS = 18;

export function SettlementBurst({ state, winner, side, payout, offerer, recordAfter, people }: SettlementBurstProps) {
  const refunded = state === 'refunded' || !winner;
  return (
    <section className="settlement-burst" data-state={state} data-side={side ?? 'none'} aria-label="Settlement">
      <div className="sb-stage" aria-hidden="true">
        <svg className="sb-rays" viewBox="-100 -100 200 200">
          {Array.from({ length: RAYS }, (_, i) => {
            const a = (i / RAYS) * Math.PI * 2;
            const r1 = 30;
            const r2 = 60 + ((i * 37) % 5) * 8;
            return <line key={i} x1={Math.cos(a) * r1} y1={Math.sin(a) * r1} x2={Math.cos(a) * r2} y2={Math.sin(a) * r2} style={{ ['--k' as string]: i }} />;
          })}
          <circle className="sb-ring" r={34} />
        </svg>
        {winner && (
          <span className="sb-disc">
            <IdentityDisc name={winner.ensName} kind={winner.kind} record={people[winner.ensName]?.record ?? null} side={side ?? undefined} size={64} mark="won" />
          </span>
        )}
      </div>
      <div className="sb-text">
        {refunded ? (
          <p className="sb-head">Refunded. Both stakes went back.</p>
        ) : (
          <p className="sb-head">
            <EnsName name={winner.ensName} side={side ?? undefined} /> won <b className="num">{formatUsd(payout)}</b>
          </p>
        )}
        {recordAfter && (
          <p className="sb-record">
            Record written to <EnsName name={offerer} /> in the same transaction: <code className="num">odds-record = {recordAfter}</code>
          </p>
        )}
      </div>
    </section>
  );
}
