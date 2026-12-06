// A result (data-variant="result"), compact and without a button: the
// winner's disc draws its ring, the loser's derezzes; what was paid; the ENS
// record the settlement wrote ("targets' ENS record: 3 won, 2 lost → 4 won,
// 2 lost", the key small and in mono) with its transaction; and the mark, when a
// callout was settled ("Written on maya's ENS name: beaten by targets", D70).

import { Link } from 'react-router';
import { describeQuestion } from '../../../core/describe';
import { nameText } from '../../lib/names';
import type { Mark } from '../../../core/grid';
import { formatUsd, paidOut, payoutFor } from '../../../core/money';
import type { Bet } from '../../../core/types';
import { circuitColor } from '../../lib/circuit';
import { formatAgo } from '../../lib/time';
import { Card, CardQ, Stamp } from '../Card';
import { EnsName } from '../EnsName';
import { IdentityDisc } from '../IdentityDisc';
import { ETHERSCAN_TX, kindIn, type EnsWrite, type People } from './data';
import { possessive } from '../Wire';
import { EnsLink } from '../EnsLink';

export interface ResultCardProps {
  bet: Bet;
  mark: Mark | null;
  now: number;
  people: People;
  /** The offerer's odds-record after settlement ("12-7"), when no ENS write is known. */
  recordAfter?: string;
  /** The ENS record writes the settlement made (from the event log). */
  ens?: EnsWrite[];
  rez?: boolean;
}

function TxLink({ hash, what }: { hash: string; what: string }) {
  return (
    <a className="tx-link num" href={`${ETHERSCAN_TX}${hash}`} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open the ${what} transaction ${hash.slice(0, 10)} on Etherscan`}>
      tx {hash.slice(0, 8)}…
    </a>
  );
}

export function ResultCard({ bet, mark, now, people, recordAfter, ens, rez }: ResultCardProps) {
  const o = bet.offer;
  const q = describeQuestion(o.params, bet.deadline, now);
  const pot = payoutFor(o.offererStake, o.takerStake);
  const a = o.offerer.ensName;
  const b = bet.taker.ensName;
  const aKind = kindIn(people, a, o.offerer.kind);
  const bKind = kindIn(people, b, bet.taker.kind);

  if (bet.status === 'refunded') {
    return (
      <Card variant="result" id={bet.id} state="refunded" light="var(--line-2)" data={{ offerer: a, taker: b, kind: aKind, rez: rez ? 'in' : undefined }}>
        <header className="result-who">
          <IdentityDisc name={a} kind={aKind} size={32} />
          <p className="result-line">
            <EnsName name={a} kind={aKind} /> <span className="result-and">and</span> <EnsName name={b} kind={bKind} /> were refunded
          </p>
          <Stamp tone="plain">Refunded</Stamp>
        </header>
        <CardQ>
          <Link to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Open bet: ${q}`}>
            {q}
          </Link>
        </CardQ>
        <p className="card-means">No price arrived at the deadline, so both stakes went back.</p>
      </Card>
    );
  }

  const offererWon = bet.outcome === 'offerer';
  const winner = offererWon ? a : b;
  const loser = offererWon ? b : a;
  const wKind = offererWon ? aKind : bKind;
  const lKind = offererWon ? bKind : aKind;
  const writes = ens && ens.length > 0 ? ens : recordAfter ? [{ name: a, key: 'odds-record', after: recordAfter }] : [];

  return (
    <Card variant="result" id={bet.id} state="settled" light={circuitColor(winner, wKind)} data={{ offerer: a, taker: b, kind: aKind, winner, rez: rez ? 'in' : undefined }}>
      <header className="result-who">
        <IdentityDisc name={winner} kind={wKind} record={people[winner]?.record ?? null} size={32} mark="won" />
        <p className="result-line">
          <EnsName name={winner} kind={wKind} /> <span className="result-and">beat</span> <EnsName name={loser} kind={lKind} />
        </p>
        <span className="result-loser" aria-hidden="true">
          <IdentityDisc name={loser} kind={lKind} size={32} mark="lost" />
        </span>
      </header>
      <CardQ>
        <Link to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Open bet: ${q}`}>
          {q}
        </Link>
      </CardQ>
      <p className="result-paid">
        Paid <b className="num money">{formatUsd(paidOut(pot))}</b> to {nameText(winner)} <span className="result-ago">· {formatAgo(bet.deadline, now)}</span>
      </p>
      {writes.map((w) => (
        <p key={`${w.name}:${w.key}`} className="ens-diff" data-ens-key={w.key} data-name={w.name}>
          <span className="ens-diff-name">{possessive(w.name)}</span> ENS {w.key === 'odds-record' ? 'record' : w.key}:{' '}
          {w.before && (
            <>
              <span className="ens-diff-before num">{w.before}</span> <span className="ens-diff-arrow" aria-label="becomes">→</span>{' '}
            </>
          )}
          <span className="ens-diff-after num">{w.after}</span> {w.key === 'odds-record' && <code className="ens-diff-key">{w.key}</code>} <EnsLink name={w.name} />
          {w.txHash && (
            <>
              {' '}
              <TxLink hash={w.txHash} what="record" />
            </>
          )}
        </p>
      ))}
      {mark && (
        <p className="ens-diff" data-ens-key="marked-by" data-name={mark.on}>
          <span className="result-and">Written on</span> <span className="ens-diff-name">{possessive(mark.on)}</span> <span className="result-and">ENS name: beaten by</span> <span className="ens-diff-after">{nameText(mark.by)}</span> <code className="ens-diff-key">marked-by</code> <EnsLink name={mark.on} />
          {mark.txHash && (
            <>
              {' '}
              <TxLink hash={mark.txHash} what="mark" />
            </>
          )}
        </p>
      )}
    </Card>
  );
}
